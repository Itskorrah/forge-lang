import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getCoreApi, isCoreRunnable } from '../src/core-bridge.js';
import { parseExpectation } from '../src/expect.js';
import { loadSuiteCaseProject, discoverSuiteCases, findRepoRoot, runSuiteCase } from '../src/suite.js';

const repoRoot = findRepoRoot(import.meta.dirname);
const conformanceCases = discoverSuiteCases(join(repoRoot, 'conformance'), 'conformance', repoRoot);
const exampleCases = discoverSuiteCases(join(repoRoot, 'examples'), 'examples', repoRoot);
const core = getCoreApi();
const runnable = isCoreRunnable(core);

describe('FORGE conformance & examples structure', () => {
  it('parses all discovered .expected files and loads all .fg projects cleanly', () => {
    for (const tc of [...conformanceCases, ...exampleCases]) {
      const expRaw = readFileSync(tc.expectedPath, 'utf8');
      const parsed = parseExpectation(expRaw);
      expect(parsed.kind).toMatch(/^(stdout|compile-error|runtime-error)$/);
      const proj = loadSuiteCaseProject(tc);
      expect(proj.files[proj.entry]).toBeTruthy();
    }
  });
});

if (runnable && conformanceCases.length > 0) {
  describe(`FORGE conformance suite (${conformanceCases.length} cases)`, () => {
    for (const tc of conformanceCases) {
      it(tc.id, () => {
        const res = runSuiteCase(tc, core);
        if (!res.verification.passed) {
          throw new Error(
            [
              res.verification.reason ?? 'Conformance test failed',
              res.verification.expectedSummary !== undefined
                ? `Expected:\n${res.verification.expectedSummary}`
                : '',
              res.verification.actualSummary !== undefined
                ? `Actual:\n${res.verification.actualSummary}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          );
        }
      });
    }
  });
}

if (runnable && exampleCases.length > 0) {
  describe(`FORGE examples & tutorials (${exampleCases.length} cases)`, () => {
    for (const tc of exampleCases) {
      it(tc.id, () => {
        const res = runSuiteCase(tc, core);
        if (!res.verification.passed) {
          throw new Error(
            [
              res.verification.reason ?? 'Example failed',
              res.verification.expectedSummary !== undefined
                ? `Expected:\n${res.verification.expectedSummary}`
                : '',
              res.verification.actualSummary !== undefined
                ? `Actual:\n${res.verification.actualSummary}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          );
        }
      });
    }
  });
}
