// End-to-end FORGE compilation and execution driver (`compile` and `run`).
//
// Pure TypeScript (ES2022, zero DOM/Node APIs) so it runs identically in Node CLI
// and inside browser Web Workers.

import type { Diagnostic } from './diagnostics.js';
import { hasErrors, makeDiagnostic, sortDiagnostics } from './diagnostics.js';
import { DUMMY_SPAN } from './span.js';
import type { Module, Token } from './syntax/index.js';
import { parse, parseTypeExpr } from './syntax/index.js';
import type { CheckResult } from './types/index.js';
import { check } from './types/index.js';
import type { OptPassRecord, Program } from './compiler/index.js';
import { compileModules } from './compiler/index.js';
import type { RuntimeError, Value, VMOptions } from './vm/index.js';
import { showValue, VM } from './vm/index.js';
import { HOST_EFFECTS, NATIVE_SIGNATURES, PRELUDE_FILE, PRELUDE_SOURCE } from './stdlib/index.js';

export interface CompileOptions {
  /** Run bytecode optimization passes (default: true). */
  optimize?: boolean;
  /** Record before/after disassembly for each optimizer pass (default: true). */
  recordPasses?: boolean;
  /** Run name resolution and Hindley-Milner type checking (default: true). */
  typecheck?: boolean;
  /** Include the standard FORGE prelude (default: true). */
  includePrelude?: boolean;
  /** Record type-inference trace steps for the IDE Explorer (default: true). */
  recordTrace?: boolean;
  /** Cap on recorded inference trace steps (default: 10000). */
  maxTraceSteps?: number;
}

export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Entry file tokens (empty if entry file missing). */
  tokens: Token[];
  /** All parsed files' tokens keyed by filename. */
  tokensByFile: Record<string, Token[]>;
  /** Entry file AST (null if entry file missing). */
  ast: Module | null;
  /** All parsed files' ASTs keyed by filename. */
  astByFile: Record<string, Module>;
  /** Type-checker output (per-node types, bindings, hover, inference trace, module summaries). */
  types: CheckResult | null;
  /** Compiled bytecode program (null if compilation failed with errors). */
  program: Program | null;
  /** Optimizer pass records (before/after disassembly per chunk). */
  passes: OptPassRecord[];
  compileMs: number;
}

export interface RunOptions extends CompileOptions, VMOptions {}

export interface RunStats {
  steps: number;
  maxDepth: number;
  heap: number;
  compileMs: number;
  runMs: number;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  value: Value | null;
  /** Canonical `show(value)` text when `ok && value !== null`. */
  valueText: string;
  error?: RuntimeError;
  diagnostics: Diagnostic[];
  stats: RunStats;
  compileResult: CompileResult;
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  if (perf && typeof perf.now === 'function') return perf.now();
  return Date.now();
}

interface CachedPrelude {
  ast: Module;
  tokens: Token[];
  diagnostics: Diagnostic[];
  nextId: number;
}

let cachedPrelude: CachedPrelude | null = null;

function getParsedPrelude(): CachedPrelude {
  if (!cachedPrelude) {
    const res = parse(PRELUDE_SOURCE, PRELUDE_FILE, { idBase: 1 });
    cachedPrelude = {
      ast: res.ast,
      tokens: res.tokens,
      diagnostics: res.diagnostics,
      nextId: res.nextId,
    };
  }
  return cachedPrelude;
}

/**
 * Compile a set of FORGE source files starting at `entry`.
 * Always returns tokens, AST, and diagnostics even when later stages fail so the IDE
 * can still highlight, hover, and display diagnostics.
 */
export function compile(
  files: Record<string, string>,
  entry: string,
  opts: CompileOptions = {},
): CompileResult {
  const t0 = nowMs();
  const includePrelude = opts.includePrelude ?? true;
  const runTypecheck = opts.typecheck ?? true;

  const allDiagnostics: Diagnostic[] = [];
  const tokensByFile: Record<string, Token[]> = Object.create(null) as Record<string, Token[]>;
  const astByFile: Record<string, Module> = Object.create(null) as Record<string, Module>;
  const modules: Module[] = [];

  let nextId = 1;
  const userProvidesPrelude = Object.prototype.hasOwnProperty.call(files, PRELUDE_FILE);

  if (includePrelude && !userProvidesPrelude) {
    const prel = getParsedPrelude();
    modules.push(prel.ast);
    astByFile[PRELUDE_FILE] = prel.ast;
    tokensByFile[PRELUDE_FILE] = prel.tokens;
    for (const d of prel.diagnostics) allDiagnostics.push(d);
    nextId = prel.nextId;
  }

  // Parse user files in deterministic sorted key order with globally unique AST node IDs
  const sortedNames = Object.keys(files).sort();
  for (const filename of sortedNames) {
    const source = files[filename]!;
    const parsed = parse(source, filename, { idBase: nextId });
    nextId = parsed.nextId;
    tokensByFile[filename] = parsed.tokens;
    astByFile[filename] = parsed.ast;
    modules.push(parsed.ast);
    for (const d of parsed.diagnostics) allDiagnostics.push(d);
  }

  const entryAst = astByFile[entry] ?? null;
  const entryTokens = tokensByFile[entry] ?? [];

  if (!entryAst) {
    allDiagnostics.push(
      makeDiagnostic('error', 'E0402', `entry file '${entry}' not found`, entry, DUMMY_SPAN),
    );
    return {
      ok: false,
      diagnostics: sortDiagnostics(allDiagnostics),
      tokens: [],
      tokensByFile,
      ast: null,
      astByFile,
      types: null,
      program: null,
      passes: [],
      compileMs: nowMs() - t0,
    };
  }

  // Type check even when there are syntax recovery errors so IDE hover/types stay useful
  let types: CheckResult | null = null;
  if (runTypecheck) {
    types = check(modules, {
      natives: NATIVE_SIGNATURES,
      parseTypeExpr: (src) => parseTypeExpr(src),
      preludeFile: PRELUDE_FILE,
      hostEffects: HOST_EFFECTS,
      recordTrace: opts.recordTrace ?? true,
      maxTraceSteps: opts.maxTraceSteps,
    });
    for (const d of types.diagnostics) allDiagnostics.push(d);
  }

  const syntaxOrTypeErrors = hasErrors(allDiagnostics);
  let program: Program | null = null;
  let passes: OptPassRecord[] = [];

  if (!syntaxOrTypeErrors) {
    const compiled = compileModules(modules, entry, {
      optimize: opts.optimize ?? true,
      recordPasses: opts.recordPasses ?? true,
      preludeFile: PRELUDE_FILE,
    });
    for (const d of compiled.diagnostics) allDiagnostics.push(d);
    program = compiled.program;
    passes = compiled.passes;
  }

  const sorted = sortDiagnostics(allDiagnostics);
  const ok = !hasErrors(sorted) && program !== null;

  return {
    ok,
    diagnostics: sorted,
    tokens: entryTokens,
    tokensByFile,
    ast: entryAst,
    astByFile,
    types,
    program: ok ? program : null,
    passes,
    compileMs: nowMs() - t0,
  };
}

/**
 * Compile and execute a FORGE program end-to-end inside the sandboxed VM.
 */
export function run(
  files: Record<string, string>,
  entry: string,
  opts: RunOptions = {},
): RunResult {
  const compileResult = compile(files, entry, {
    optimize: opts.optimize,
    recordPasses: opts.recordPasses ?? false,
    typecheck: opts.typecheck,
    includePrelude: opts.includePrelude,
    recordTrace: opts.recordTrace ?? false,
    maxTraceSteps: opts.maxTraceSteps,
  });

  if (!compileResult.ok || !compileResult.program) {
    return {
      ok: false,
      stdout: '',
      value: null,
      valueText: '',
      diagnostics: compileResult.diagnostics,
      stats: {
        steps: 0,
        maxDepth: 0,
        heap: 0,
        compileMs: compileResult.compileMs,
        runMs: 0,
      },
      compileResult,
    };
  }

  const t0 = nowMs();
  const vm = new VM(compileResult.program, {
    maxSteps: opts.maxSteps,
    maxDepth: opts.maxDepth,
    maxHeap: opts.maxHeap,
    seed: opts.seed,
    stdin: opts.stdin,
    clockStart: opts.clockStart,
    clockStep: opts.clockStep,
    checkpointInterval: opts.checkpointInterval ?? 0,
    recordEffectEvents: opts.recordEffectEvents ?? false,
    trace: opts.trace,
  });
  const res = vm.run();
  const runMs = nowMs() - t0;

  let valueText = '';
  if (res.ok && res.value !== null) {
    try {
      valueText = showValue(res.value, false);
    } catch {
      valueText = `<${res.value.kind}>`;
    }
  }

  return {
    ok: res.ok,
    stdout: res.stdout,
    value: res.value,
    valueText,
    ...(res.error ? { error: res.error } : {}),
    diagnostics: compileResult.diagnostics,
    stats: {
      steps: res.stats.steps,
      maxDepth: res.stats.maxDepth,
      heap: res.stats.heap,
      compileMs: compileResult.compileMs,
      runMs,
    },
    compileResult,
  };
}
