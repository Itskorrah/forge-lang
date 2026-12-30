import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs, parseIntFlag, parsePositiveIntFlag } from './args.js';
import type { ParsedFlags } from './args.js';
import { formatBenchmarkTable, runBenchmarks } from './bench-runner.js';
import {
  formatSourceWithCore,
  getCoreApi,
  renderDisassembly,
} from './core-bridge.js';
import type { CoreApi, RunOptions, TokenLike } from './core-bridge.js';
import {
  renderDiagnostics,
  renderRuntimeError,
  shouldUseColor,
} from './format-diag.js';
import { collectForgeFiles, loadEntryFile } from './loader.js';
import { discoverSuiteCases, findRepoRoot, runSuite } from './suite.js';

export const FORGE_CLI_VERSION = '0.1.0';

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd?: string;
  color?: boolean;
  core?: CoreApi;
}

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

const HELP_TEXT = `FORGE CLI v${FORGE_CLI_VERSION} — Shape data. Handle effects. See everything.

Usage:
  forge <command> [options] [args...]

Commands:
  run <file.fg>       Compile and execute a FORGE program
                      Options: --max-steps N, --max-heap N, --max-depth N,
                               --seed N, --stdin TEXT, --stdin-file PATH,
                               --no-opt, --stats, --json
  check <file.fg>     Lex, parse, and type-check without executing (--json)
  fmt <paths...>      Format FORGE source files (--check, --write/-w)
  disasm <file.fg>    Compile and print bytecode disassembly (--no-opt, --passes, --json)
  tokens <file.fg>    Print token stream with spans (--trivia, --json)
  ast <file.fg>       Print parsed AST (--json)
  test [paths...]     Run conformance and example suites
                      Options: --conformance, --examples, --filter PAT,
                               --verbose/-v, --fail-fast, --no-opt, --json
  bench [paths...]    Run benchmarks and save JSON results to bench/results/
                      Options: --iterations N, --warmup N, --no-opt,
                               --compare-opt, --filter PAT, --out FILE, --json

Global options:
  -h, --help          Show this help message
  -V, --version       Show CLI version
  --no-color          Disable ANSI colors

Exit codes:
  0  Success
  1  Compile error, runtime error, test failure, or format check mismatch
  2  CLI usage error or host file not found
`;

export async function runCli(argv: readonly string[], io?: CliIO): Promise<number> {
  const out: CliIO = io ?? {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    cwd: process.cwd(),
    color: shouldUseColor(process.stderr.isTTY),
  };
  const cwd = out.cwd ?? process.cwd();
  const api = out.core ?? getCoreApi();

  if (argv.length === 0) {
    out.stdout(HELP_TEXT);
    return EXIT_OK;
  }

  const first = argv[0]!;
  if (first === '-h' || first === '--help' || first === 'help') {
    out.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  if (first === '-V' || first === '--version' || first === 'version') {
    out.stdout(`forge ${FORGE_CLI_VERSION}\n`);
    return EXIT_OK;
  }

  const parsed = parseArgs(argv.slice(1));
  if (!parsed.ok) {
    out.stderr(`error: ${parsed.error}\n`);
    return EXIT_USAGE;
  }
  const { flags } = parsed;
  if (flags.booleans['help'] || flags.booleans['h']) {
    out.stdout(HELP_TEXT);
    return EXIT_OK;
  }
  const color = flags.booleans['no-color'] ? false : (out.color ?? false);

  switch (first) {
    case 'run':
      return cmdRun(flags, api, out, cwd, color);
    case 'check':
      return cmdCheck(flags, api, out, cwd, color);
    case 'fmt':
      return cmdFmt(flags, api, out, cwd, color);
    case 'disasm':
      return cmdDisasm(flags, api, out, cwd, color);
    case 'tokens':
      return cmdTokens(flags, api, out, cwd, color);
    case 'ast':
      return cmdAst(flags, api, out, cwd, color);
    case 'test':
      return cmdTest(flags, api, out, cwd, color);
    case 'bench':
      return cmdBench(flags, api, out, cwd);
    default:
      out.stderr(`error: unknown command '${first}'. Run 'forge --help' for usage.\n`);
      return EXIT_USAGE;
  }
}

function cmdRun(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  const target = flags.positional[0];
  if (!target) {
    io.stderr('error: forge run requires a <file.fg> argument\n');
    return EXIT_USAGE;
  }

  const maxSteps = parsePositiveIntFlag(flags.values, 'max-steps');
  if (!maxSteps.ok) { io.stderr(`error: ${maxSteps.error}\n`); return EXIT_USAGE; }
  const maxHeap = parsePositiveIntFlag(flags.values, 'max-heap');
  if (!maxHeap.ok) { io.stderr(`error: ${maxHeap.error}\n`); return EXIT_USAGE; }
  const maxDepth = parsePositiveIntFlag(flags.values, 'max-depth');
  if (!maxDepth.ok) { io.stderr(`error: ${maxDepth.error}\n`); return EXIT_USAGE; }
  const seed = parseIntFlag(flags.values, 'seed');
  if (!seed.ok) { io.stderr(`error: ${seed.error}\n`); return EXIT_USAGE; }

  let loaded;
  try {
    loaded = loadEntryFile(target, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }

  let stdinText = flags.values['stdin'] ?? loaded.directives.stdin;
  if (flags.values['stdin-file']) {
    try {
      stdinText = readFileSync(resolve(cwd, flags.values['stdin-file']), 'utf8');
    } catch (err) {
      io.stderr(`error: cannot read --stdin-file: ${err instanceof Error ? err.message : String(err)}\n`);
      return EXIT_USAGE;
    }
  }

  if (typeof api.run !== 'function') {
    io.stderr('error: @forge/core does not export run() yet.\n');
    return EXIT_FAIL;
  }

  const runOpts: RunOptions = {
    ...(maxSteps.value !== undefined ? { maxSteps: maxSteps.value } : loaded.directives.maxSteps !== undefined ? { maxSteps: loaded.directives.maxSteps } : {}),
    ...(maxHeap.value !== undefined ? { maxHeap: maxHeap.value } : loaded.directives.maxHeap !== undefined ? { maxHeap: loaded.directives.maxHeap } : {}),
    ...(maxDepth.value !== undefined ? { maxDepth: maxDepth.value } : loaded.directives.maxDepth !== undefined ? { maxDepth: loaded.directives.maxDepth } : {}),
    ...(seed.value !== undefined ? { seed: seed.value } : loaded.directives.seed !== undefined ? { seed: loaded.directives.seed } : {}),
    ...(stdinText !== undefined ? { stdin: stdinText } : {}),
    ...(flags.booleans['no-opt'] ? { optimize: false, noOptimize: true } : {}),
  };

  // Run compile first if available so compile errors get full multi-diagnostic rendering
  if (typeof api.compile === 'function') {
    const c = api.compile(loaded.files, loaded.entry, runOpts);
    if (!c.ok || c.diagnostics.some((d) => d.severity === 'error')) {
      if (flags.booleans['json']) {
        io.stdout(JSON.stringify({ ok: false, diagnostics: c.diagnostics }, null, 2) + '\n');
      } else {
        io.stderr(renderDiagnostics(c.diagnostics, loaded.files, { color }) + '\n');
      }
      return EXIT_FAIL;
    }
    const warnings = c.diagnostics.filter((d) => d.severity !== 'error');
    if (warnings.length > 0 && !flags.booleans['json']) {
      io.stderr(renderDiagnostics(warnings, loaded.files, { color }) + '\n');
    }
  }

  const res = api.run(loaded.files, loaded.entry, runOpts);
  if (flags.booleans['json']) {
    io.stdout(JSON.stringify(res, null, 2) + '\n');
    return res.ok ? EXIT_OK : EXIT_FAIL;
  }

  if (res.stdout) {
    io.stdout(res.stdout);
  }
  if (!res.ok) {
    if (res.diagnostics && res.diagnostics.length > 0) {
      io.stderr(renderDiagnostics(res.diagnostics, loaded.files, { color }) + '\n');
    }
    if (res.error) {
      io.stderr(renderRuntimeError(res.error, loaded.files, { color }) + '\n');
    }
    return EXIT_FAIL;
  }

  if (flags.booleans['stats'] && res.stats) {
    const s = res.stats;
    io.stderr(
      `[stats] steps=${s.steps} maxDepth=${s.maxDepth} heap=${s.heap}` +
        (s.compileMs !== undefined ? ` compileMs=${s.compileMs.toFixed(2)}` : '') +
        (s.runMs !== undefined ? ` runMs=${s.runMs.toFixed(2)}` : '') +
        '\n',
    );
  }
  return EXIT_OK;
}

function cmdCheck(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  const target = flags.positional[0];
  if (!target) {
    io.stderr('error: forge check requires a <file.fg> argument\n');
    return EXIT_USAGE;
  }
  let loaded;
  try {
    loaded = loadEntryFile(target, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }

  if (typeof api.compile !== 'function') {
    io.stderr('error: @forge/core does not export compile() yet.\n');
    return EXIT_FAIL;
  }

  const res = api.compile(loaded.files, loaded.entry);
  const hasErr = !res.ok || res.diagnostics.some((d) => d.severity === 'error');
  if (flags.booleans['json']) {
    io.stdout(JSON.stringify({ ok: !hasErr, diagnostics: res.diagnostics }, null, 2) + '\n');
    return hasErr ? EXIT_FAIL : EXIT_OK;
  }

  if (res.diagnostics.length > 0) {
    io.stderr(renderDiagnostics(res.diagnostics, loaded.files, { color }) + '\n');
  }
  if (!hasErr) {
    io.stdout(`ok: ${loaded.entry} (${Object.keys(loaded.files).length} file(s) checked)\n`);
    return EXIT_OK;
  }
  return EXIT_FAIL;
}

function cmdFmt(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  if (flags.positional.length === 0) {
    io.stderr('error: forge fmt requires one or more <file.fg|dir> paths\n');
    return EXIT_USAGE;
  }
  let paths: string[];
  try {
    paths = collectForgeFiles(flags.positional, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }
  if (paths.length === 0) {
    io.stderr('error: no .fg files found\n');
    return EXIT_USAGE;
  }

  const checkMode = Boolean(flags.booleans['check']);
  const writeMode = Boolean(flags.booleans['write'] || flags.booleans['w']);
  let unformattedCount = 0;
  let errorCount = 0;

  for (const abs of paths) {
    const src = readFileSync(abs, 'utf8');
    const name = basename(abs);
    const fmt = formatSourceWithCore(api, src, name);
    if (!fmt.ok) {
      errorCount++;
      if (fmt.diagnostics.length > 0) {
        io.stderr(renderDiagnostics(fmt.diagnostics, { [name]: src }, { color }) + '\n');
      } else {
        io.stderr(`error: ${fmt.message ?? `failed to format ${abs}`}\n`);
      }
      continue;
    }

    if (checkMode) {
      if (fmt.text !== src) {
        unformattedCount++;
        io.stderr(`needs formatting: ${abs}\n`);
      }
    } else if (writeMode || paths.length > 1) {
      if (fmt.text !== src) {
        writeFileSync(abs, fmt.text, 'utf8');
      }
    } else {
      io.stdout(fmt.text);
    }
  }

  if (errorCount > 0 || unformattedCount > 0) {
    if (checkMode && unformattedCount > 0) {
      io.stderr(`${unformattedCount} file(s) need formatting.\n`);
    }
    return EXIT_FAIL;
  }
  if (checkMode) {
    io.stdout(`ok: ${paths.length} file(s) properly formatted\n`);
  }
  return EXIT_OK;
}

function cmdDisasm(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  const target = flags.positional[0];
  if (!target) {
    io.stderr('error: forge disasm requires a <file.fg> argument\n');
    return EXIT_USAGE;
  }
  let loaded;
  try {
    loaded = loadEntryFile(target, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }
  if (typeof api.compile !== 'function') {
    io.stderr('error: @forge/core does not export compile() yet.\n');
    return EXIT_FAIL;
  }

  const res = api.compile(
    loaded.files,
    loaded.entry,
    flags.booleans['no-opt'] ? { optimize: false, noOptimize: true } : {},
  );
  if (!res.ok || res.diagnostics.some((d) => d.severity === 'error')) {
    io.stderr(renderDiagnostics(res.diagnostics, loaded.files, { color }) + '\n');
    return EXIT_FAIL;
  }

  if (flags.booleans['json']) {
    io.stdout(JSON.stringify({ program: res.program, passes: res.passes }, null, 2) + '\n');
    return EXIT_OK;
  }

  if (flags.booleans['passes'] && res.passes) {
    for (const p of res.passes) {
      io.stdout(`=== pass: ${p.name} (changed=${String(p.changed ?? true)}) ===\n`);
      if (p.after !== undefined) {
        io.stdout(typeof p.after === 'string' ? p.after + '\n' : JSON.stringify(p.after, null, 2) + '\n');
      }
    }
  }
  io.stdout(renderDisassembly(api, res.program) + '\n');
  return EXIT_OK;
}

function cmdTokens(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  const target = flags.positional[0];
  if (!target) {
    io.stderr('error: forge tokens requires a <file.fg> argument\n');
    return EXIT_USAGE;
  }
  let loaded;
  try {
    loaded = loadEntryFile(target, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }

  const src = loaded.files[loaded.entry]!;
  let tokens: TokenLike[] | undefined;
  let diagnostics: ReturnType<NonNullable<CoreApi['compile']>>['diagnostics'] = [];

  const tokFn = api.tokenize ?? api.lex;
  if (typeof tokFn === 'function') {
    const out = tokFn(src, loaded.entry);
    if (Array.isArray(out)) {
      tokens = out;
    } else {
      tokens = out.tokens;
      diagnostics = out.diagnostics;
    }
  } else if (typeof api.parse === 'function') {
    const out = api.parse(src, loaded.entry);
    tokens = out.tokens;
    diagnostics = out.diagnostics;
  } else if (typeof api.compile === 'function') {
    const out = api.compile(loaded.files, loaded.entry);
    diagnostics = out.diagnostics;
    if (Array.isArray(out.tokens)) tokens = out.tokens;
    else if (out.tokens && typeof out.tokens === 'object') {
      tokens = (out.tokens as Record<string, TokenLike[]>)[loaded.entry];
    }
  } else {
    io.stderr('error: @forge/core does not export tokenize/parse/compile yet.\n');
    return EXIT_FAIL;
  }

  const list = (tokens ?? []).filter((t) => flags.booleans['trivia'] || !t.trivia);
  if (flags.booleans['json']) {
    io.stdout(JSON.stringify({ tokens: list, diagnostics }, null, 2) + '\n');
  } else {
    for (const tok of list) {
      const pos = tok.span ? `${tok.span.line}:${tok.span.col}` : '?:?';
      const raw = tok.text ?? tok.lexeme ?? (tok.value !== undefined ? String(tok.value) : '');
      io.stdout(`${pos.padEnd(10)} ${tok.kind.padEnd(18)} ${JSON.stringify(raw)}\n`);
    }
    if (diagnostics.length > 0) {
      io.stderr(renderDiagnostics(diagnostics, loaded.files, { color }) + '\n');
    }
  }
  return diagnostics.some((d) => d.severity === 'error') ? EXIT_FAIL : EXIT_OK;
}

function cmdAst(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  color: boolean,
): number {
  const target = flags.positional[0];
  if (!target) {
    io.stderr('error: forge ast requires a <file.fg> argument\n');
    return EXIT_USAGE;
  }
  let loaded;
  try {
    loaded = loadEntryFile(target, cwd);
  } catch (err) {
    io.stderr(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT_USAGE;
  }

  const src = loaded.files[loaded.entry]!;
  let ast: unknown;
  let diagnostics: ReturnType<NonNullable<CoreApi['compile']>>['diagnostics'] = [];

  if (typeof api.parse === 'function') {
    const out = api.parse(src, loaded.entry);
    ast = out.ast;
    diagnostics = out.diagnostics;
  } else if (typeof api.compile === 'function') {
    const out = api.compile(loaded.files, loaded.entry);
    diagnostics = out.diagnostics;
    ast =
      out.ast && typeof out.ast === 'object' && loaded.entry in (out.ast as Record<string, unknown>)
        ? (out.ast as Record<string, unknown>)[loaded.entry]
        : out.ast;
  } else {
    io.stderr('error: @forge/core does not export parse/compile yet.\n');
    return EXIT_FAIL;
  }

  if (flags.booleans['json'] || true) {
    io.stdout(JSON.stringify(ast, null, 2) + '\n');
  }
  if (diagnostics.length > 0) {
    io.stderr(renderDiagnostics(diagnostics, loaded.files, { color }) + '\n');
  }
  return diagnostics.some((d) => d.severity === 'error') ? EXIT_FAIL : EXIT_OK;
}

function cmdTest(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
  _color: boolean,
): number {
  const repoRoot = findRepoRoot(cwd);
  const onlyConformance = Boolean(flags.booleans['conformance']);
  const onlyExamples = Boolean(flags.booleans['examples']);

  const cases = [];
  if (flags.positional.length > 0) {
    for (const p of flags.positional) {
      cases.push(...discoverSuiteCases(resolve(cwd, p), 'custom', repoRoot));
    }
  } else {
    if (!onlyExamples) {
      cases.push(...discoverSuiteCases(join(repoRoot, 'conformance'), 'conformance', repoRoot));
    }
    if (!onlyConformance) {
      cases.push(...discoverSuiteCases(join(repoRoot, 'examples'), 'examples', repoRoot));
    }
  }

  if (cases.length === 0) {
    io.stderr('error: no conformance or example test cases found.\n');
    return EXIT_USAGE;
  }

  const summary = runSuite(cases, api, {
    filter: flags.values['filter'],
    failFast: Boolean(flags.booleans['fail-fast']),
    runOpts: flags.booleans['no-opt'] ? { optimize: false, noOptimize: true } : {},
  });

  if (flags.booleans['json']) {
    io.stdout(JSON.stringify(summary, null, 2) + '\n');
    return summary.failed === 0 ? EXIT_OK : EXIT_FAIL;
  }

  const verbose = Boolean(flags.booleans['verbose'] || flags.booleans['v']);
  for (const r of summary.results) {
    if (r.verification.passed) {
      if (verbose) {
        io.stdout(`PASS ${r.test.id} (${r.durationMs.toFixed(1)}ms)\n`);
      }
    } else {
      io.stdout(`FAIL ${r.test.id}\n`);
      if (r.verification.reason) io.stdout(`  reason: ${r.verification.reason}\n`);
      if (r.verification.expectedSummary !== undefined) {
        io.stdout(`  expected: ${indentBlock(r.verification.expectedSummary)}\n`);
      }
      if (r.verification.actualSummary !== undefined) {
        io.stdout(`  actual:   ${indentBlock(r.verification.actualSummary)}\n`);
      }
    }
  }

  const conf = summary.results.filter((r) => r.test.suite === 'conformance');
  const ex = summary.results.filter((r) => r.test.suite === 'examples');
  io.stdout(
    `\nSummary: ${summary.passed}/${summary.total} passed, ${summary.failed} failed` +
      (conf.length > 0 ? ` (conformance: ${conf.filter((r) => r.verification.passed).length}/${conf.length})` : '') +
      (ex.length > 0 ? ` (examples: ${ex.filter((r) => r.verification.passed).length}/${ex.length})` : '') +
      ` in ${summary.durationMs.toFixed(1)}ms\n`,
  );

  return summary.failed === 0 ? EXIT_OK : EXIT_FAIL;
}

function cmdBench(
  flags: ParsedFlags,
  api: CoreApi,
  io: CliIO,
  cwd: string,
): number {
  const iterations = parsePositiveIntFlag(flags.values, 'iterations');
  if (!iterations.ok) { io.stderr(`error: ${iterations.error}\n`); return EXIT_USAGE; }
  const warmup = parsePositiveIntFlag(flags.values, 'warmup', true);
  if (!warmup.ok) { io.stderr(`error: ${warmup.error}\n`); return EXIT_USAGE; }
  const size = parsePositiveIntFlag(flags.values, 'size');
  if (!size.ok) { io.stderr(`error: ${size.error}\n`); return EXIT_USAGE; }

  const paths = flags.positional.map((p) => resolve(cwd, p));
  const { report, savedPath } = runBenchmarks(api, {
    paths: paths.length > 0 ? paths : undefined,
    iterations: iterations.value,
    warmup: warmup.value,
    optimize: !flags.booleans['no-opt'],
    compareOpt: Boolean(flags.booleans['compare-opt']),
    filter: flags.values['filter'],
    outPath: flags.values['out'] ? resolve(cwd, flags.values['out']) : undefined,
    largeCompileFns: size.value,
  });

  if (flags.booleans['json']) {
    io.stdout(JSON.stringify(report, null, 2) + '\n');
  } else {
    io.stdout(formatBenchmarkTable(report) + '\n');
    if (savedPath) {
      io.stdout(`\nResults saved to ${savedPath}\n`);
    }
  }

  return report.benchmarks.every((b) => b.ok) ? EXIT_OK : EXIT_FAIL;
}

function indentBlock(s: string): string {
  return s.replace(/\n/g, '\n            ');
}
