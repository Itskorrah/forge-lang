// Runs the full adversarial .fg corpus in tests/adversarial/cases/** against @forge/core.
// Each .fg file declares expectations via leading `// @key: value` metadata headers.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assertHostIntegrityUnchanged,
  assertValidAst,
  assertValidDiagnostic,
  checkSoundnessViolation,
  extractErrorText,
  loadCapabilities,
  shouldRequire,
  snapshotHostIntegrity,
} from './api.js';

interface CaseMeta {
  filePath: string;
  relPath: string;
  source: string;
  category: string;
  expect: Set<string>;
  errorCode: RegExp | null;
  expectStdout: string | null;
  expectSpanLine: number | null;
  maxSteps: number;
  maxHeap: number;
  maxDepth: number;
  maxMs: number;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS_ROOT = resolve(HERE, '../../../../tests/adversarial/cases');

function collectFgFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectFgFiles(full));
    } else if (entry.endsWith('.fg')) {
      out.push(full);
    }
  }
  return out;
}

function parseMeta(filePath: string): CaseMeta {
  const source = readFileSync(filePath, 'utf8');
  const headers = new Map<string, string>();
  for (const line of source.split(/\r?\n/)) {
    const m = /^\/\/\s*@([a-z0-9-]+):\s*(.+?)\s*$/i.exec(line);
    if (m) {
      headers.set(m[1]!.toLowerCase(), m[2]!);
    } else if (line.trim() !== '' && !line.startsWith('//')) {
      break;
    }
  }
  const expectRaw = headers.get('expect') ?? 'no-crash';
  const errPattern = headers.get('error-code');
  const spanLineRaw = headers.get('expect-span-line');

  return {
    filePath,
    relPath: relative(CORPUS_ROOT, filePath),
    source,
    category: headers.get('category') ?? 'misc',
    expect: new Set(expectRaw.split('|').map((s) => s.trim())),
    errorCode: errPattern ? new RegExp(errPattern, 'i') : null,
    expectStdout: headers.get('expect-stdout') ?? null,
    expectSpanLine: spanLineRaw ? Number.parseInt(spanLineRaw, 10) : null,
    maxSteps: Number.parseInt(headers.get('max-steps') ?? '50000', 10),
    maxHeap: Number.parseInt(headers.get('max-heap') ?? '50000', 10),
    maxDepth: Number.parseInt(headers.get('max-depth') ?? '128', 10),
    maxMs: Number.parseInt(headers.get('max-ms') ?? '2000', 10),
  };
}

const CASES = collectFgFiles(CORPUS_ROOT).map(parseMeta);

describe('adversarial corpus (tests/adversarial/cases)', () => {
  it('loads all adversarial test cases with valid metadata', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(20);
    for (const c of CASES) {
      expect(c.source.trim().length, `${c.relPath} is empty`).toBeGreaterThan(0);
      expect(c.expect.size, `${c.relPath} missing @expect`).toBeGreaterThan(0);
    }
  });

  for (const tc of CASES) {
    it(`[${tc.category}] ${tc.relPath}`, async () => {
      const caps = await loadCapabilities();
      const files = { [tc.relPath]: tc.source };

      // Stage 1: syntax check (as soon as parser exists)
      if (caps.parse) {
        const t0 = performance.now();
        const parsed = caps.parse(tc.source, tc.relPath);
        const parseMs = performance.now() - t0;
        expect(parseMs, `${tc.relPath}: parse took ${parseMs.toFixed(1)}ms`).toBeLessThan(tc.maxMs);
        assertValidAst(parsed.ast, tc.source, `adv-parse(${tc.relPath})`);
        for (const d of parsed.diagnostics) {
          assertValidDiagnostic(d, files, `adv-parse(${tc.relPath})`);
        }
      }

      // Stage 2 + 3: compile + run (once runtime [e2e] lands)
      if (!caps.compile || !caps.run) {
        if (shouldRequire('runtime')) {
          throw new Error('compile/run missing while FORGE_REQUIRE_STAGES includes runtime');
        }
        return;
      }

      const hostBefore = snapshotHostIntegrity();
      const tCompile = performance.now();
      const comp = caps.compile(files, tc.relPath);
      const compileMs = performance.now() - tCompile;
      expect(compileMs, `${tc.relPath}: compile took ${compileMs.toFixed(1)}ms`).toBeLessThan(
        tc.maxMs,
      );
      for (const d of comp.diagnostics) {
        assertValidDiagnostic(d, files, `adv-compile(${tc.relPath})`);
      }

      if (!comp.ok) {
        if (tc.expect.has('compile-error') || tc.expect.has('no-crash')) {
          if (tc.expectSpanLine !== null) {
            const hasLine = comp.diagnostics.some(
              (d) => d.severity === 'error' && d.span.line === tc.expectSpanLine,
            );
            expect(
              hasLine,
              `${tc.relPath}: expected compile error on line ${tc.expectSpanLine}, got: ${JSON.stringify(comp.diagnostics)}`,
            ).toBe(true);
          }
          assertHostIntegrityUnchanged(hostBefore, tc.relPath);
          return;
        }
        throw new Error(
          `${tc.relPath}: unexpected compile error (expected ${Array.from(tc.expect).join('|')}): ${JSON.stringify(comp.diagnostics)}`,
        );
      }

      // Compiled cleanly
      if (tc.expect.size === 1 && tc.expect.has('compile-error')) {
        throw new Error(`${tc.relPath}: expected compile-error but program compiled cleanly!`);
      }

      const tRun = performance.now();
      const res = caps.run(files, tc.relPath, {
        maxSteps: tc.maxSteps,
        maxHeap: tc.maxHeap,
        maxDepth: tc.maxDepth,
        seed: 42,
      });
      const runMs = performance.now() - tRun;
      expect(runMs, `${tc.relPath}: run took ${runMs.toFixed(1)}ms (limit ${tc.maxMs}ms)`).toBeLessThan(
        tc.maxMs,
      );

      assertHostIntegrityUnchanged(hostBefore, tc.relPath);

      const violation = checkSoundnessViolation(res);
      expect(violation, `${tc.relPath}: ${violation ?? ''}`).toBeNull();

      if (tc.expect.has('ok') && res.ok) {
        if (tc.expectStdout !== null) {
          expect(res.stdout, `${tc.relPath}: stdout mismatch`).toContain(tc.expectStdout);
        }
        return;
      }

      if (tc.expect.has('runtime-error') && !res.ok) {
        const { code, message } = extractErrorText(res);
        if (tc.errorCode) {
          expect(
            tc.errorCode.test(`${code} ${message}`),
            `${tc.relPath}: expected error matching ${tc.errorCode}, got code="${code}" message="${message}"`,
          ).toBe(true);
        }
        if (tc.expectSpanLine !== null && res.error && 'span' in res.error && res.error.span) {
          expect(
            res.error.span.line,
            `${tc.relPath}: expected runtime error on line ${tc.expectSpanLine}, got line ${res.error.span.line}`,
          ).toBe(tc.expectSpanLine);
        }
        return;
      }

      if (tc.expect.has('no-crash')) {
        return;
      }

      throw new Error(
        `${tc.relPath}: expected ${Array.from(tc.expect).join('|')} but got ok=${res.ok} stdout=${JSON.stringify(res.stdout)} error=${JSON.stringify(res.error)}`,
      );
    });
  }
});
