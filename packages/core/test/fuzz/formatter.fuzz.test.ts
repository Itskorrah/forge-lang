// Formatter property tests: idempotence, comment preservation, parse-roundtrip,
// refusal on invalid syntax, and semantic preservation under run().

import { describe, expect, it } from 'vitest';
import {
  canonicalValue,
  invokeFormat,
  loadCapabilities,
  shouldRequire,
} from './api.js';
import {
  SEED_PROGRAMS,
  generateGrammarProgram,
  generateWellTypedProgram,
} from './generators.js';
import { Rng, getFuzzIters, getFuzzSeed } from './prng.js';

const SEED = getFuzzSeed();
const ITERS = Math.min(getFuzzIters(60), 100);

describe('formatter properties', () => {
  it('is idempotent and parse-clean on all seed and grammar-generated programs', async () => {
    const caps = await loadCapabilities();
    if (!caps.format || !caps.parse) {
      if (shouldRequire('formatter')) throw new Error('format/parse missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x6001);
    const samples: Array<{ name: string; src: string }> = SEED_PROGRAMS.map((src, i) => ({
      name: `seed_${i}`,
      src,
    }));
    for (let i = 0; i < ITERS; i++) {
      samples.push({
        name: `gram_${i}`,
        src: generateGrammarProgram(rng, { maxDepth: 3, includeComments: true }),
      });
    }

    for (const { name, src } of samples) {
      const parsed = caps.parse(src, `${name}.fg`);
      const hasParseErr = parsed.diagnostics.some((d) => d.severity === 'error');
      if (hasParseErr) continue;

      const once = invokeFormat(caps.format, src);
      expect(once.ok, `${name}: format failed on valid AST`).toBe(true);
      expect(once.output).toBeTypeOf('string');

      const reparsed = caps.parse(once.output!, `${name}_fmt.fg`);
      const reparseErrs = reparsed.diagnostics.filter((d) => d.severity === 'error');
      expect(reparseErrs, `${name}: formatted output has parse errors`).toHaveLength(0);

      const twice = invokeFormat(caps.format, once.output!);
      expect(twice.ok, `${name}: second format failed`).toBe(true);
      expect(twice.output, `${name}: formatter not idempotent`).toBe(once.output);
    }
  });

  it('preserves line, block, and nested block comments', async () => {
    const caps = await loadCapabilities();
    if (!caps.format) {
      if (shouldRequire('formatter')) throw new Error('format missing');
      return;
    }

    const src = `// top comment ALPHA
/* block comment BETA */
/* outer /* nested GAMMA */ comment */
fn f(x: Int) -> Int {
  // inside fn DELTA
  let y = x + 1 // trailing EPSILON
  y
}
`;
    const res = invokeFormat(caps.format, src);
    expect(res.ok).toBe(true);
    const out = res.output ?? '';
    for (const marker of ['ALPHA', 'BETA', 'GAMMA', 'DELTA', 'EPSILON']) {
      expect(out, `comment marker ${marker} lost by formatter`).toContain(marker);
    }
    const second = invokeFormat(caps.format, out);
    expect(second.output).toBe(out);
  });

  it('refuses unparsable input cleanly without silently corrupting or crashing', async () => {
    const caps = await loadCapabilities();
    if (!caps.format) {
      if (shouldRequire('formatter')) throw new Error('format missing');
      return;
    }

    const badInputs = [
      'fn broken( {',
      'let = 123',
      'match x { => }',
      '"unterminated string',
      '/* unclosed block comment',
      'if true { 1 else 2',
    ];

    for (const bad of badInputs) {
      let threw = false;
      let res: ReturnType<typeof invokeFormat> | null = null;
      try {
        res = invokeFormat(caps.format, bad);
      } catch {
        threw = true;
      }
      // Formatter must either return { ok: false, diagnostics } or refuse via error;
      // it must NOT silently return a mutated/truncated string claiming success.
      if (!threw && res) {
        if (res.ok) {
          // If the public API returns string directly on error, check it didn't drop source silently
          expect(res.diagnostics.length > 0 || res.output === bad).toBe(true);
        } else {
          expect(res.diagnostics.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('preserves runtime semantics across format(src) round-trip', async () => {
    const caps = await loadCapabilities();
    if (!caps.format || !caps.run) {
      if (shouldRequire('runtime')) throw new Error('format/run missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x6002);
    const programs: Array<{ name: string; src: string }> = SEED_PROGRAMS.map((src, i) => ({
      name: `seed_${i}`,
      src,
    }));
    for (let i = 0; i < Math.min(ITERS, 40); i++) {
      programs.push({
        name: `typed_${i}`,
        src: generateWellTypedProgram(rng, { maxDepth: 3 }),
      });
    }

    const opts = { maxSteps: 50_000, maxHeap: 50_000, maxDepth: 128, seed: 42 };
    for (const { name, src } of programs) {
      const formatted = invokeFormat(caps.format, src);
      if (!formatted.ok || formatted.output === null) {
        throw new Error(`${name}: format refused valid program`);
      }

      const r1 = caps.run({ 'main.fg': src }, 'main.fg', opts);
      const r2 = caps.run({ 'main.fg': formatted.output }, 'main.fg', opts);

      expect(r2.ok, `${name}: ok mismatch after format`).toBe(r1.ok);
      expect(r2.stdout, `${name}: stdout mismatch after format`).toBe(r1.stdout);
      expect(canonicalValue(r2.value), `${name}: value mismatch after format`).toBe(
        canonicalValue(r1.value),
      );
      if (!r1.ok && !r2.ok) {
        expect((r2.error as { code?: string } | undefined)?.code).toBe(
          (r1.error as { code?: string } | undefined)?.code,
        );
      }
    }
  });
});
