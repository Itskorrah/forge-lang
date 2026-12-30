// Standalone continuous adversarial stress runner & minimal-repro shrinker for FORGE.
// Usage: npx vite-node tests/adversarial/stress.ts [--iters=1000] [--seed=1234]

import {
  assertHostIntegrityUnchanged,
  assertValidAst,
  assertValidDiagnostic,
  assertValidSpan,
  canonicalValue,
  checkSoundnessViolation,
  extractErrorText,
  invokeFormat,
  loadCapabilities,
  snapshotHostIntegrity,
} from '../../packages/core/test/fuzz/api.js';
import {
  SEED_PROGRAMS,
  generateChaosString,
  generateGrammarProgram,
  generateTokenSoup,
  generateTypeExprSoup,
  generateValidTypeExpr,
  generateWellTypedProgram,
  mutateSource,
} from '../../packages/core/test/fuzz/generators.js';
import { Rng, shrinkSource } from '../../packages/core/test/fuzz/prng.js';

function parseArg(name: string, fallback: number): number {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const n = Number.parseInt(hit.slice(prefix.length), 10);
  return Number.isFinite(n) ? n : fallback;
}

const iters = parseArg('iters', 500);
const seed = parseArg('seed', 0x464f5247);

interface Failure {
  stage: string;
  reason: string;
  repro: string;
}

async function main(): Promise<void> {
  const caps = await loadCapabilities();
  const avail = Object.fromEntries(Object.entries(caps).map(([k, v]) => [k, Boolean(v)]));
  console.log('[breaker/stress] Loaded capabilities:', JSON.stringify(avail));
  console.log(`[breaker/stress] Running iters=${iters} seed=${seed}`);

  const failures: Failure[] = [];
  const record = (stage: string, src: string, reason: string, predicate?: (s: string) => boolean) => {
    const repro = predicate ? shrinkSource(src, predicate, 300) : src;
    failures.push({ stage, reason, repro });
    console.error(`\n[FAIL][${stage}] ${reason}\n--- minimal repro ---\n${repro}\n---------------------`);
  };

  const rng = new Rng(seed);

  // 1. Lexer & parser torture
  if (caps.lex || caps.parse) {
    let lexCount = 0;
    let parseCount = 0;
    for (let i = 0; i < iters; i++) {
      const mode = i % 4;
      const src =
        mode === 0
          ? generateTokenSoup(rng, 100)
          : mode === 1
            ? generateChaosString(rng, 250)
            : mode === 2
              ? mutateSource(rng, rng.pick(SEED_PROGRAMS))
              : generateGrammarProgram(rng, { maxDepth: 4, injectFault: i % 8 === 3 });

      if (caps.lex) {
        lexCount++;
        const testLex = (s: string): string | null => {
          try {
            const res = caps.lex!(s, 'fuzz.fg');
            for (const t of res.tokens) {
              if (t.span) assertValidSpan(t.span, s, 'lex');
            }
            for (const d of res.diagnostics ?? []) {
              assertValidDiagnostic(d, { 'fuzz.fg': s }, 'lex');
            }
            return null;
          } catch (err) {
            return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
          }
        };
        const err = testLex(src);
        if (err) {
          record('lex', src, err, (c) => testLex(c) !== null);
          if (failures.length >= 10) break;
        }
      }

      if (caps.parse) {
        parseCount++;
        const testParse = (s: string): string | null => {
          try {
            const res = caps.parse!(s, 'fuzz.fg');
            assertValidAst(res.ast, s, 'parse');
            for (const d of res.diagnostics) {
              assertValidDiagnostic(d, { 'fuzz.fg': s }, 'parse');
            }
            return null;
          } catch (err) {
            return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
          }
        };
        const err = testParse(src);
        if (err) {
          record('parse', src, err, (c) => testParse(c) !== null);
          if (failures.length >= 10) break;
        }
      }
    }
    console.log(`[breaker/stress] lex=${lexCount} parse=${parseCount}`);
  }

  // 2. parseTypeExpr torture
  if (caps.parseTypeExpr) {
    let typeCount = 0;
    for (let i = 0; i < iters; i++) {
      typeCount++;
      const src = i % 2 === 0 ? generateValidTypeExpr(rng, 5) : generateTypeExprSoup(rng);
      const testType = (s: string): string | null => {
        try {
          const r = caps.parseTypeExpr!(s);
          if (!r || !Array.isArray(r.diagnostics)) return 'invalid parseTypeExpr return';
          return null;
        } catch (err) {
          return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        }
      };
      const err = testType(src);
      if (err) {
        record('parseTypeExpr', src, err, (c) => testType(c) !== null);
        if (failures.length >= 15) break;
      }
    }
    console.log(`[breaker/stress] parseTypeExpr=${typeCount}`);
  }

  // 3. Formatter idempotence & crash fuzzing
  if (caps.format && caps.parse) {
    let fmtCount = 0;
    for (let i = 0; i < Math.min(iters, 200); i++) {
      const src =
        i < SEED_PROGRAMS.length
          ? SEED_PROGRAMS[i]!
          : generateGrammarProgram(rng, { maxDepth: 3, includeComments: true });
      const parsed = caps.parse(src, 'fmt.fg');
      if (parsed.diagnostics.some((d) => d.severity === 'error')) continue;
      fmtCount++;
      try {
        const f1 = invokeFormat(caps.format, src);
        if (!f1.ok || f1.output === null) {
          record('format', src, `refused valid AST: ${JSON.stringify(f1.diagnostics)}`);
          continue;
        }
        const reparse = caps.parse(f1.output, 'fmt_reparse.fg');
        const errs = reparse.diagnostics.filter((d) => d.severity === 'error');
        if (errs.length > 0) {
          record('format-reparse', src, `formatted output has parse errors: ${JSON.stringify(errs)}`);
          continue;
        }
        const f2 = invokeFormat(caps.format, f1.output);
        if (f2.output !== f1.output) {
          record('format-idempotence', src, `format(format(x)) !== format(x)`);
        }
      } catch (err) {
        record('format-crash', src, err instanceof Error ? `${err.name}: ${err.message}` : String(err));
      }
      if (failures.length >= 20) break;
    }
    console.log(`[breaker/stress] format=${fmtCount}`);
  }

  // 4. Compile + Run soundness + optimizer differential + determinism
  if (caps.compile && caps.run) {
    const hostBefore = snapshotHostIntegrity();
    let runCount = 0;
    for (let i = 0; i < Math.min(iters, 200); i++) {
      const src =
        i < SEED_PROGRAMS.length
          ? SEED_PROGRAMS[i]!
          : i % 3 === 0
            ? generateGrammarProgram(rng, { maxDepth: 3, includeComments: false })
            : generateWellTypedProgram(rng, { maxDepth: 3 });

      const comp = caps.compile({ 'main.fg': src }, 'main.fg');
      for (const d of comp.diagnostics) {
        try {
          assertValidDiagnostic(d, { 'main.fg': src }, 'compile');
        } catch (err) {
          record('compile-diag', src, err instanceof Error ? err.message : String(err));
        }
      }
      if (!comp.ok) continue;

      runCount++;
      const opts = { maxSteps: 60_000, maxHeap: 60_000, maxDepth: 128, seed: 42 + i };
      try {
        const rOpt = caps.run({ 'main.fg': src }, 'main.fg', { ...opts, optimize: true });
        const rNoOpt = caps.run({ 'main.fg': src }, 'main.fg', { ...opts, optimize: false });
        const rDet = caps.run({ 'main.fg': src }, 'main.fg', { ...opts, optimize: true });

        const sv1 = checkSoundnessViolation(rOpt);
        const sv2 = checkSoundnessViolation(rNoOpt);
        if (sv1) record('soundness-opt', src, sv1);
        if (sv2) record('soundness-noopt', src, sv2);

        if (
          rOpt.ok !== rNoOpt.ok ||
          rOpt.stdout !== rNoOpt.stdout ||
          canonicalValue(rOpt.value) !== canonicalValue(rNoOpt.value) ||
          extractErrorText(rOpt).code !== extractErrorText(rNoOpt).code
        ) {
          record(
            'diff-opt',
            src,
            `opt vs noOpt mismatch: opt=${JSON.stringify({ ok: rOpt.ok, stdout: rOpt.stdout, err: extractErrorText(rOpt) })} vs noOpt=${JSON.stringify({ ok: rNoOpt.ok, stdout: rNoOpt.stdout, err: extractErrorText(rNoOpt) })}`,
          );
        }

        if (
          rOpt.ok !== rDet.ok ||
          rOpt.stdout !== rDet.stdout ||
          canonicalValue(rOpt.value) !== canonicalValue(rDet.value) ||
          rOpt.stats?.steps !== rDet.stats?.steps
        ) {
          record('determinism', src, 'repeated run produced different output/stats');
        }
      } catch (err) {
        record('run-crash', src, err instanceof Error ? `${err.name}: ${err.message}` : String(err));
      }

      if (failures.length >= 25) break;
    }
    assertHostIntegrityUnchanged(hostBefore, 'stress run');
    console.log(`[breaker/stress] compile+run=${runCount}`);
  }

  console.log(`[breaker/stress] DONE — total failures: ${failures.length}`);
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

await main();
