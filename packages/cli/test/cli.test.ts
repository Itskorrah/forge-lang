import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeDiagnostic } from '@forge/core';
import { parseArgs } from '../src/args.js';
import { generateLargeCompileSource, runBenchmarks } from '../src/bench-runner.js';
import type { CoreApi } from '../src/core-bridge.js';
import { parseExpectation, verifyExpectation } from '../src/expect.js';
import { renderDiagnostic, renderRuntimeError } from '../src/format-diag.js';
import { runCli } from '../src/index.js';
import { extractUsePaths, loadEntryFile, parseDirectives } from '../src/loader.js';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'forge-cli-test-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeMockCore(overrides: Partial<CoreApi> = {}): CoreApi {
  return {
    compile: () => ({
      ok: true,
      diagnostics: [],
      tokens: [{ kind: 'IDENT', text: 'x', span: { start: 0, end: 1, line: 1, col: 1, endLine: 1, endCol: 2 } }],
      ast: { kind: 'Module', items: [] },
      program: { chunks: [{ name: '<main>', code: ['PUSH 42', 'HALT'] }] },
      passes: [{ name: 'const-fold', changed: false, after: 'PUSH 42\nHALT' }],
    }),
    run: () => ({
      ok: true,
      stdout: 'hello\n',
      value: null,
      stats: { steps: 12, maxDepth: 1, heap: 3, compileMs: 0.5, runMs: 0.2 },
    }),
    format: (src) => src.trim() + '\n',
    disassemble: () => '0000  PUSH 42\n0001  HALT',
    ...overrides,
  };
}

describe('CLI arg parsing', () => {
  it('parses positional args, flags, and --flag=val syntax', () => {
    const res = parseArgs(['main.fg', '--max-steps', '1000', '--seed=7', '--stats']);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.flags.positional).toEqual(['main.fg']);
      expect(res.flags.values['max-steps']).toBe('1000');
      expect(res.flags.values['seed']).toBe('7');
      expect(res.flags.booleans['stats']).toBe(true);
    }
  });

  it('rejects unknown flags and missing flag values', () => {
    expect(parseArgs(['--bogus']).ok).toBe(false);
    expect(parseArgs(['--max-steps']).ok).toBe(false);
  });
});

describe('loader and directives', () => {
  it('parses top-of-file directives cleanly', () => {
    const d = parseDirectives(
      '// @max-steps: 500\n// @max-heap: 100\n// @max-depth: 12\n// @seed: 99\n// @stdin: Alice\\n42\nprint("hi")\n',
    );
    expect(d).toEqual({
      maxSteps: 500,
      maxHeap: 100,
      maxDepth: 12,
      seed: 99,
      stdin: 'Alice\n42',
    });
  });

  it('extracts module use paths ignoring comments', () => {
    const paths = extractUsePaths(
      '// use fake\n/* use also_fake */\nuse geometry\nuse lib.math.{add, sub}\n',
    );
    expect(paths).toEqual([['geometry'], ['lib', 'math']]);
  });

  it('loads entry file and transitive local modules', () => {
    const dir = makeTmpDir();
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'main.fg'), 'use geometry\nprint(geometry.x)\n');
    writeFileSync(join(dir, 'geometry.fg'), 'use lib.math\nlet x = math.one\n');
    writeFileSync(join(dir, 'lib', 'math.fg'), 'let one = 1\n');

    const loaded = loadEntryFile('main.fg', dir);
    expect(loaded.entry).toBe('main.fg');
    expect(Object.keys(loaded.files).sort()).toEqual(['geometry.fg', 'lib/math.fg', 'main.fg']);
  });
});

describe('expectation parser and verifier', () => {
  it('parses stdout, compile-error, and runtime-error expectations', () => {
    const e1 = parseExpectation('hello\nworld\n');
    expect(e1).toEqual({ kind: 'stdout', stdout: 'hello\nworld\n' });

    const e2 = parseExpectation('ERROR: compile\ncode: E03\nline: 4\ncontains: mismatch\n');
    expect(e2).toEqual({
      kind: 'compile-error',
      errors: [{ code: 'E03', line: 4, contains: 'mismatch' }],
    });

    const e3 = parseExpectation('ERROR: runtime\ncode: E0501\nkind: DivisionByZero\nline: 2\nstdout:\nbefore\n');
    expect(e3).toEqual({
      kind: 'runtime-error',
      code: 'E0501',
      errorKind: 'DivisionByZero',
      line: 2,
      stdout: 'before\n',
    });
  });

  it('verifies compile error prefixes and line numbers', () => {
    const exp = parseExpectation('ERROR: compile\ncode: E03\nline: 2\n');
    const diag = makeDiagnostic(
      'error',
      'E0301',
      'expected Int, found String',
      'main.fg',
      { start: 10, end: 13, line: 2, col: 5, endLine: 2, endCol: 8 },
    );
    expect(verifyExpectation(exp, { ok: false, diagnostics: [diag] }).passed).toBe(true);
    expect(
      verifyExpectation(exp, { ok: false, diagnostics: [{ ...diag, code: 'E0101' }] }).passed,
    ).toBe(false);
  });
});

describe('pretty diagnostic and runtime error rendering', () => {
  it('renders source snippet with carets and notes', () => {
    const src = 'let x = 1\nlet y: Int = "oops"\n';
    const d = makeDiagnostic(
      'error',
      'E0301',
      'expected Int but found String',
      'main.fg',
      { start: 23, end: 29, line: 2, col: 14, endLine: 2, endCol: 20 },
      { hint: 'change type annotation to String' },
    );
    const text = renderDiagnostic(d, { 'main.fg': src }, { color: false });
    expect(text).toContain('error[E0301]: expected Int but found String');
    expect(text).toContain('--> main.fg:2:14');
    expect(text).toContain('^^^^^^');
    expect(text).toContain('= hint: change type annotation to String');
  });

  it('renders runtime errors with stack trace', () => {
    const src = 'fn div(a, b) = a / b\ndiv(1, 0)\n';
    const text = renderRuntimeError(
      {
        kind: 'DivisionByZero',
        code: 'E0501',
        message: 'integer division by zero',
        file: 'main.fg',
        span: { start: 15, end: 20, line: 1, col: 16, endLine: 1, endCol: 21 },
        trace: [
          { fn: 'div', file: 'main.fg', span: { start: 15, end: 20, line: 1, col: 16, endLine: 1, endCol: 21 } },
          { fn: '<main>', file: 'main.fg', span: { start: 21, end: 30, line: 2, col: 1, endLine: 2, endCol: 10 } },
        ],
      },
      { 'main.fg': src },
      { color: false },
    );
    expect(text).toContain('runtime error[E0501] (DivisionByZero)');
    expect(text).toContain('at div (main.fg:1:16)');
    expect(text).toContain('at <main> (main.fg:2:1)');
  });
});

describe('CLI commands', () => {
  it('runs run/check/fmt/disasm/tokens/ast cleanly against CoreApi', async () => {
    const dir = makeTmpDir();
    writeFileSync(join(dir, 'hello.fg'), 'print("hello")   ');
    const mock = makeMockCore();

    const invoke = async (argv: string[]) => {
      let stdout = '';
      let stderr = '';
      const code = await runCli(argv, {
        stdout: (s) => { stdout += s; },
        stderr: (s) => { stderr += s; },
        cwd: dir,
        color: false,
        core: mock,
      });
      return { code, stdout, stderr };
    };

    const r1 = await invoke(['run', 'hello.fg', '--max-steps', '500', '--seed', '42', '--stats']);
    expect(r1.code).toBe(0);
    expect(r1.stdout).toBe('hello\n');
    expect(r1.stderr).toContain('[stats] steps=12');

    const r2 = await invoke(['check', 'hello.fg']);
    expect(r2.code).toBe(0);
    expect(r2.stdout).toContain('ok: hello.fg');

    const r3 = await invoke(['fmt', 'hello.fg', '--check']);
    expect(r3.code).toBe(1);
    expect(r3.stderr).toContain('needs formatting');

    const r4 = await invoke(['disasm', 'hello.fg', '--passes']);
    expect(r4.code).toBe(0);
    expect(r4.stdout).toContain('PUSH 42');
    expect(r4.stdout).toContain('pass: const-fold');

    const r5 = await invoke(['tokens', 'hello.fg']);
    expect(r5.code).toBe(0);
    expect(r5.stdout).toContain('IDENT');

    const r6 = await invoke(['ast', 'hello.fg']);
    expect(r6.code).toBe(0);
    expect(r6.stdout).toContain('"kind": "Module"');

    const r7 = await invoke(['run', 'does-not-exist.fg']);
    expect(r7.code).toBe(2);
  });

  it('generates large compile benchmark source and runs bench harness', () => {
    const dir = makeTmpDir();
    writeFileSync(join(dir, 'mini.fg'), 'print(1)\n');
    const outPath = join(dir, 'out.json');
    const gen = generateLargeCompileSource(20);
    expect(gen).toContain('fn f_19(x: Int) -> Int');

    const { report, savedPath } = runBenchmarks(makeMockCore(), {
      paths: [join(dir, 'mini.fg')],
      iterations: 2,
      warmup: 1,
      compareOpt: true,
      outPath,
      includeLargeCompile: false,
    });
    expect(savedPath).toBe(outPath);
    expect(report.benchmarks).toHaveLength(2);
    expect(report.benchmarks.every((b) => b.ok)).toBe(true);
  });

  it('executes real bin/forge.mjs subprocess for --version and --help', () => {
    const binPath = resolve(import.meta.dirname, '..', 'bin', 'forge.mjs');
    const ver = execFileSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' });
    expect(ver.trim()).toMatch(/^forge \d+\.\d+\.\d+$/);
    const help = execFileSync(process.execPath, [binPath, '--help'], { encoding: 'utf8' });
    expect(help).toContain('forge <command>');
  });
});
