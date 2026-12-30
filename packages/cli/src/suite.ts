import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { CoreApi, RunOptions } from './core-bridge.js';
import { parseExpectation, verifyExpectation } from './expect.js';
import type { Expectation, VerificationResult } from './expect.js';
import { loadDirectoryProject, loadEntryFile } from './loader.js';
import type { LoadedProject } from './loader.js';

export interface SuiteTestCase {
  id: string;
  suite: 'conformance' | 'examples' | 'custom';
  category: string;
  entryPath: string;
  expectedPath: string;
  multiFile: boolean;
  dirPath: string;
}

export interface SuiteCaseResult {
  test: SuiteTestCase;
  expectation: Expectation;
  verification: VerificationResult;
  durationMs: number;
  steps?: number;
}

export interface SuiteRunSummary {
  total: number;
  passed: number;
  failed: number;
  results: SuiteCaseResult[];
  durationMs: number;
}

function toPosix(p: string): string {
  return sep === '\\' ? p.replace(/\\/g, '/') : p;
}

/**
 * Find the FORGE monorepo root by walking upward from startDir looking for
 * `conformance/` or `packages/core/package.json`.
 */
export function findRepoRoot(startDir: string = process.cwd()): string {
  let cur = resolve(startDir);
  for (let i = 0; i < 12; i++) {
    if (
      existsSync(join(cur, 'packages', 'core', 'package.json')) &&
      (existsSync(join(cur, 'conformance')) || existsSync(join(cur, 'docs', 'DESIGN_BRIEF.md')))
    ) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolve(startDir);
}

/**
 * Discover `.fg` + `.expected` pairs under `rootDir`.
 *
 * Conventions:
 * - Single-file test: `<dir>/<name>.fg` paired with `<dir>/<name>.expected` (where `<name> !== 'main'`).
 * - Multi-file test: `<dir>/main.fg` paired with `<dir>/main.expected`; all `.fg` files in `<dir>`
 *   (and its subdirectories) are loaded as the module bundle for that test.
 */
export function discoverSuiteCases(
  rootDir: string,
  suite: 'conformance' | 'examples' | 'custom',
  repoRoot: string = rootDir,
): SuiteTestCase[] {
  const absRoot = resolve(rootDir);
  if (!existsSync(absRoot)) return [];
  const cases: SuiteTestCase[] = [];

  function walk(dir: string): void {
    const mainFg = join(dir, 'main.fg');
    const mainExp = join(dir, 'main.expected');
    if (existsSync(mainFg) && existsSync(mainExp)) {
      const rel = toPosix(relative(repoRoot, dir));
      const relInSuite = toPosix(relative(absRoot, dir));
      const category = relInSuite.split('/')[0] || suite;
      cases.push({
        id: rel,
        suite,
        category,
        entryPath: mainFg,
        expectedPath: mainExp,
        multiFile: true,
        dirPath: dir,
      });
      // Do not descend into subdirs of a multi-file test; those are helper modules
      return;
    }

    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'results' || e.name.startsWith('.')) continue;
        walk(full);
      } else if (e.isFile() && e.name.endsWith('.fg')) {
        const expPath = full.slice(0, -3) + '.expected';
        if (existsSync(expPath)) {
          const rel = toPosix(relative(repoRoot, full));
          const relInSuite = toPosix(relative(absRoot, full));
          const parts = relInSuite.split('/');
          const category = parts.length > 1 ? parts[0]! : suite;
          cases.push({
            id: rel,
            suite,
            category,
            entryPath: full,
            expectedPath: expPath,
            multiFile: false,
            dirPath: dir,
          });
        }
      }
    }
  }

  const st = statSync(absRoot);
  if (st.isFile() && absRoot.endsWith('.fg')) {
    const expPath = absRoot.slice(0, -3) + '.expected';
    if (existsSync(expPath)) {
      const isMain = basename(absRoot) === 'main.fg';
      cases.push({
        id: toPosix(relative(repoRoot, absRoot)),
        suite,
        category: suite,
        entryPath: absRoot,
        expectedPath: expPath,
        multiFile: isMain,
        dirPath: dirname(absRoot),
      });
    }
    return cases;
  }

  walk(absRoot);
  return cases;
}

export function loadSuiteCaseProject(tc: SuiteTestCase): LoadedProject {
  if (tc.multiFile) {
    return loadDirectoryProject(tc.dirPath, 'main.fg');
  }
  return loadEntryFile(tc.entryPath, tc.dirPath);
}

export function runSuiteCase(
  tc: SuiteTestCase,
  api: CoreApi,
  extraOpts: Partial<RunOptions> = {},
): SuiteCaseResult {
  const t0 = performance.now();
  const expectedRaw = readFileSync(tc.expectedPath, 'utf8');
  const expectation = parseExpectation(expectedRaw);

  if (typeof api.compile !== 'function' || typeof api.run !== 'function') {
    return {
      test: tc,
      expectation,
      verification: {
        passed: false,
        reason: '@forge/core does not export compile() and run() yet.',
      },
      durationMs: performance.now() - t0,
    };
  }

  const loaded = loadSuiteCaseProject(tc);
  const runOpts: RunOptions = {
    ...(loaded.directives.maxSteps !== undefined ? { maxSteps: loaded.directives.maxSteps } : {}),
    ...(loaded.directives.maxHeap !== undefined ? { maxHeap: loaded.directives.maxHeap } : {}),
    ...(loaded.directives.maxDepth !== undefined ? { maxDepth: loaded.directives.maxDepth } : {}),
    ...(loaded.directives.seed !== undefined ? { seed: loaded.directives.seed } : {}),
    ...(loaded.directives.stdin !== undefined ? { stdin: loaded.directives.stdin } : {}),
    ...extraOpts,
  };

  let compileRes;
  try {
    compileRes = api.compile(loaded.files, loaded.entry, runOpts);
  } catch (err) {
    return {
      test: tc,
      expectation,
      verification: {
        passed: false,
        reason: `Compiler threw uncaught exception: ${err instanceof Error ? err.message : String(err)}`,
      },
      durationMs: performance.now() - t0,
    };
  }

  if (expectation.kind === 'compile-error') {
    const verification = verifyExpectation(expectation, compileRes);
    return {
      test: tc,
      expectation,
      verification,
      durationMs: performance.now() - t0,
    };
  }

  if (!compileRes.ok || compileRes.diagnostics.some((d) => d.severity === 'error')) {
    const verification = verifyExpectation(expectation, compileRes);
    return {
      test: tc,
      expectation,
      verification,
      durationMs: performance.now() - t0,
    };
  }

  let runRes;
  try {
    runRes = api.run(loaded.files, loaded.entry, runOpts);
  } catch (err) {
    return {
      test: tc,
      expectation,
      verification: {
        passed: false,
        reason: `VM threw uncaught exception: ${err instanceof Error ? err.message : String(err)}`,
      },
      durationMs: performance.now() - t0,
    };
  }

  const verification = verifyExpectation(expectation, compileRes, runRes);
  return {
    test: tc,
    expectation,
    verification,
    durationMs: performance.now() - t0,
    steps: runRes.stats?.steps,
  };
}

export function runSuite(
  cases: readonly SuiteTestCase[],
  api: CoreApi,
  opts: { filter?: string; failFast?: boolean; runOpts?: Partial<RunOptions> } = {},
): SuiteRunSummary {
  const t0 = performance.now();
  const filtered = opts.filter
    ? cases.filter((c) => c.id.toLowerCase().includes(opts.filter!.toLowerCase()))
    : [...cases];

  const results: SuiteCaseResult[] = [];
  let passed = 0;
  let failed = 0;

  for (const tc of filtered) {
    const res = runSuiteCase(tc, api, opts.runOpts);
    results.push(res);
    if (res.verification.passed) passed++;
    else {
      failed++;
      if (opts.failFast) break;
    }
  }

  return {
    total: results.length,
    passed,
    failed,
    results,
    durationMs: performance.now() - t0,
  };
}
