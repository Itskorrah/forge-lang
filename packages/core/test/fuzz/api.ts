// Dynamic capability adapter and structural invariant checkers for @forge/core.
// Probes public API (src/index.ts) and individual compiler stages as they land,
// so fuzz harnesses run cleanly during Phase 1 and enforce full coverage in Phase 2.

import * as core from '../../src/index.js';
import type { Diagnostic } from '../../src/diagnostics.js';
import type { Span } from '../../src/span.js';
import type { Module, Node } from '../../src/syntax/ast.js';
import { walk } from '../../src/syntax/ast.js';

export interface TokenLike {
  kind: string | number;
  span?: Span;
  text?: string;
}

export interface ParseResultLike {
  ast: Module;
  diagnostics: Diagnostic[];
  tokens?: TokenLike[];
  nextId?: number;
}

export interface ParseTypeResultLike {
  type: unknown;
  diagnostics: Diagnostic[];
}

export interface FormatResultLike {
  ok: boolean;
  output?: string;
  diagnostics?: Diagnostic[];
}

export interface CompileOptionsLike {
  optimize?: boolean;
  [key: string]: unknown;
}

export interface CompileResultLike {
  ok: boolean;
  diagnostics: Diagnostic[];
  tokens?: unknown;
  ast?: Module | Record<string, Module>;
  types?: unknown;
  program?: unknown;
  passes?: unknown[];
}

export interface RunOptionsLike {
  maxSteps?: number;
  maxDepth?: number;
  maxHeap?: number;
  seed?: number;
  stdin?: string | string[];
  optimize?: boolean;
  [key: string]: unknown;
}

export interface RuntimeErrorLike {
  code?: string;
  kind?: string;
  message: string;
  file?: string;
  span?: Span;
  trace?: unknown[];
  stack?: unknown[];
}

export interface RunStatsLike {
  steps: number;
  maxDepth: number;
  heap: number;
  compileMs?: number;
  runMs?: number;
}

export interface RunResultLike {
  ok: boolean;
  stdout: string;
  value?: unknown;
  error?: RuntimeErrorLike | Diagnostic;
  diagnostics?: Diagnostic[];
  stats?: RunStatsLike;
}

export interface VmLike {
  step?: () => unknown;
  stepInto?: () => unknown;
  stepOver?: () => unknown;
  stepOut?: () => unknown;
  continue?: () => unknown;
  run?: () => unknown;
  runToStep?: (n: number) => unknown;
  snapshot?: () => Record<string, unknown>;
  stepCount?: number;
  cancel?: () => void;
  [key: string]: unknown;
}

export interface ForgeCapabilities {
  lex: ((source: string, file?: string) => { tokens: TokenLike[]; diagnostics: Diagnostic[] }) | null;
  parse: ((source: string, file?: string, opts?: { idBase?: number }) => ParseResultLike) | null;
  parseTypeExpr: ((source: string) => ParseTypeResultLike) | null;
  format: ((source: string) => string | FormatResultLike) | null;
  check: ((modules: unknown, ...rest: unknown[]) => unknown) | null;
  compile: ((files: Record<string, string>, entry: string, opts?: CompileOptionsLike) => CompileResultLike) | null;
  run: ((files: Record<string, string>, entry: string, opts?: RunOptionsLike) => RunResultLike) | null;
  createVM: ((program: unknown, opts?: RunOptionsLike) => VmLike) | null;
}

async function tryImport(relPath: string): Promise<Record<string, unknown> | null> {
  try {
    // Dynamic specifier keeps tsc --strict happy before sibling modules exist.
    const url = new URL(relPath, import.meta.url).href;
    const mod = (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
    return mod;
  } catch {
    return null;
  }
}

let cachedCaps: Promise<ForgeCapabilities> | null = null;

export function loadCapabilities(): Promise<ForgeCapabilities> {
  if (cachedCaps) return cachedCaps;
  cachedCaps = (async () => {
    const pub = core as unknown as Record<string, unknown>;
    const lexerMod = await tryImport('../../src/syntax/lexer.js');
    const parserMod = await tryImport('../../src/syntax/parser.js');
    const fmtMod = await tryImport('../../src/syntax/formatter.js');
    const typesMod = await tryImport('../../src/types/index.js');

    const pickFn = <T extends Function>(
      ...candidates: Array<[Record<string, unknown> | null, string]>
    ): T | null => {
      for (const [mod, name] of candidates) {
        if (mod && typeof mod[name] === 'function') {
          return mod[name] as T;
        }
      }
      return null;
    };

    return {
      lex: pickFn(
        [pub, 'lex'],
        [pub, 'tokenize'],
        [lexerMod, 'lex'],
        [lexerMod, 'tokenize'],
      ),
      parse: pickFn([pub, 'parse'], [parserMod, 'parse']),
      parseTypeExpr: pickFn([pub, 'parseTypeExpr'], [parserMod, 'parseTypeExpr']),
      format: pickFn([pub, 'format'], [fmtMod, 'format'], [fmtMod, 'formatSource']),
      check: pickFn([pub, 'check'], [typesMod, 'check'], [typesMod, 'checkProgram']),
      compile: pickFn([pub, 'compile']),
      run: pickFn([pub, 'run']),
      createVM: pickFn([pub, 'createVM']),
    };
  })();
  return cachedCaps;
}

export function requiredStages(): Set<string> {
  const raw = process.env['FORGE_REQUIRE_STAGES'] ?? '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function shouldRequire(stage: 'syntax' | 'formatter' | 'types' | 'runtime'): boolean {
  const req = requiredStages();
  return req.has('all') || req.has(stage);
}

/** Normalize format() return shapes across string-returning and result-object APIs. */
export function invokeFormat(
  formatFn: NonNullable<ForgeCapabilities['format']>,
  source: string,
): { ok: boolean; output: string | null; diagnostics: Diagnostic[] } {
  const raw = formatFn(source);
  if (typeof raw === 'string') {
    return { ok: true, output: raw, diagnostics: [] };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as FormatResultLike;
    return {
      ok: Boolean(obj.ok),
      output: typeof obj.output === 'string' ? obj.output : null,
      diagnostics: Array.isArray(obj.diagnostics) ? obj.diagnostics : [],
    };
  }
  throw new Error(`format() returned unexpected value type: ${typeof raw}`);
}

/** Assert basic Span geometry invariants against a source string. */
export function assertValidSpan(span: Span, source: string, context: string): void {
  if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) {
    throw new Error(`${context}: non-integer span offsets (${span.start}, ${span.end})`);
  }
  if (span.start < 0 || span.end < span.start || span.end > source.length) {
    throw new Error(
      `${context}: invalid span bounds [${span.start}, ${span.end}) for source length ${source.length}`,
    );
  }
  if (!Number.isInteger(span.line) || span.line < 1 || !Number.isInteger(span.col) || span.col < 1) {
    throw new Error(`${context}: invalid start line/col (${span.line}:${span.col})`);
  }
  if (
    !Number.isInteger(span.endLine) ||
    span.endLine < span.line ||
    !Number.isInteger(span.endCol) ||
    span.endCol < 1
  ) {
    throw new Error(
      `${context}: invalid end line/col (${span.endLine}:${span.endCol}) vs start (${span.line}:${span.col})`,
    );
  }
  if (span.endLine === span.line && span.endCol < span.col) {
    throw new Error(
      `${context}: endCol (${span.endCol}) < col (${span.col}) on line ${span.line}`,
    );
  }
}

/** Assert Diagnostic structure and span validity. */
export function assertValidDiagnostic(
  diag: Diagnostic,
  files: Record<string, string>,
  context: string,
): void {
  if (!diag || typeof diag !== 'object') {
    throw new Error(`${context}: diagnostic is not an object`);
  }
  if (diag.severity !== 'error' && diag.severity !== 'warning' && diag.severity !== 'info') {
    throw new Error(`${context}: invalid severity "${String(diag.severity)}"`);
  }
  if (typeof diag.code !== 'string' || diag.code.trim().length === 0) {
    throw new Error(`${context}: empty diagnostic code`);
  }
  if (typeof diag.message !== 'string' || diag.message.trim().length === 0) {
    throw new Error(`${context}: empty diagnostic message`);
  }
  const src = files[diag.file];
  if (src !== undefined && diag.span) {
    assertValidSpan(diag.span, src, `${context} diag(${diag.code})`);
  }
}

/** Assert structural invariants over a parsed Module AST. */
export function assertValidAst(ast: Module, source: string, context: string): void {
  if (!ast || ast.kind !== 'Module') {
    throw new Error(`${context}: expected Module AST node`);
  }
  const seenIds = new Set<number>();
  let count = 0;
  walk(ast, (node: Node) => {
    count++;
    if (count > 500_000) {
      throw new Error(`${context}: AST walk exceeded 500k nodes (possible cycle)`);
    }
    if (!Number.isInteger(node.id)) {
      throw new Error(`${context}: node ${node.kind} has non-integer id ${String(node.id)}`);
    }
    if (seenIds.has(node.id)) {
      throw new Error(`${context}: duplicate AST node id ${node.id} on ${node.kind}`);
    }
    seenIds.add(node.id);
    assertValidSpan(node.span, source, `${context} ${node.kind}#${node.id}`);

    if (node.kind === 'InterpString') {
      if (node.strings.length !== node.exprs.length + 1) {
        throw new Error(
          `${context}: InterpString invariant violated: strings=${node.strings.length}, exprs=${node.exprs.length}`,
        );
      }
    }
    if (
      (node.kind === 'TupleLit' || node.kind === 'TuplePat' || node.kind === 'TupleType') &&
      node.elements.length < 2
    ) {
      throw new Error(`${context}: ${node.kind} has fewer than 2 elements (${node.elements.length})`);
    }
  });
}

/** Snapshot built-in JS prototypes before running untrusted FORGE code to detect pollution/escape. */
export function snapshotHostIntegrity(): {
  objProtoKeys: string[];
  arrProtoKeys: string[];
  globalKeys: string[];
} {
  return {
    objProtoKeys: Object.getOwnPropertyNames(Object.prototype).sort(),
    arrProtoKeys: Object.getOwnPropertyNames(Array.prototype).sort(),
    globalKeys: Object.getOwnPropertyNames(globalThis).sort(),
  };
}

export function assertHostIntegrityUnchanged(
  before: ReturnType<typeof snapshotHostIntegrity>,
  context: string,
): void {
  const after = snapshotHostIntegrity();
  if (JSON.stringify(before.objProtoKeys) !== JSON.stringify(after.objProtoKeys)) {
    throw new Error(`${context}: Object.prototype keys mutated!`);
  }
  if (JSON.stringify(before.arrProtoKeys) !== JSON.stringify(after.arrProtoKeys)) {
    throw new Error(`${context}: Array.prototype keys mutated!`);
  }
  // Check no suspicious new globals were injected by FORGE execution
  const beforeSet = new Set(before.globalKeys);
  const added = after.globalKeys.filter((k) => !beforeSet.has(k));
  if (added.length > 0) {
    throw new Error(`${context}: globalThis polluted with keys: ${added.join(', ')}`);
  }
}

/**
 * Runtime error kinds that are legitimate semantic / resource-limit errors in FORGE
 * (as opposed to VM type confusion E0511/TypeError or internal compiler/VM crashes).
 */
const ALLOWED_RUNTIME_ERROR_PATTERN =
  /(DivisionByZero|IntOverflow|UnhandledEffect|MatchFailure|StepLimit|DepthLimit|HeapLimit|IndexOutOfBounds|Fail|Cancelled|E050[1-9]|E0510)/i;

const VM_INTERNAL_BUG_PATTERN =
  /(TypeError|E0511|ReferenceError|RangeError|internal|assertion|unreachable|type confusion|expected (int|float|bool|string|closure|record|list|tuple|adt|map|continuation) on stack|invalid opcode|stack underflow|cannot read propert)/i;

export function extractErrorText(res: RunResultLike): { code: string; message: string } {
  if (!res.error) return { code: '', message: '' };
  const err = res.error as RuntimeErrorLike;
  return {
    code: String(err.code ?? err.kind ?? ''),
    message: String(err.message ?? ''),
  };
}

/**
 * Verifies a well-typed program did not suffer VM type confusion or internal crashes.
 * Returns null if sound, or an error description string if a soundness violation is detected.
 */
export function checkSoundnessViolation(res: RunResultLike): string | null {
  if (res.ok) return null;
  const { code, message } = extractErrorText(res);
  const combined = `${code} ${message}`;
  if (VM_INTERNAL_BUG_PATTERN.test(combined)) {
    return `VM internal error / possible type confusion: code="${code}" message="${message}"`;
  }
  if (!ALLOWED_RUNTIME_ERROR_PATTERN.test(combined)) {
    return `Unexpected non-semantic runtime error on well-typed program: code="${code}" message="${message}"`;
  }
  return null;
}

/** Canonical JSON-safe comparison key for values returned by run(). */
export function canonicalValue(val: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(val, (_k, v: unknown) => {
    if (typeof v === 'number') {
      if (Number.isNaN(v)) return '__NaN__';
      if (Object.is(v, -0)) return '__NegZero__';
      if (!Number.isFinite(v)) return v > 0 ? '__PosInf__' : '__NegInf__';
    }
    if (typeof v === 'bigint') return `__BigInt(${v.toString()})__`;
    if (typeof v === 'function') return '__HostFn__';
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '__Cycle__';
      seen.add(v);
      if (v instanceof Map) {
        return {
          __Map__: Array.from(v.entries()).sort(([a], [b]) =>
            String(a).localeCompare(String(b)),
          ),
        };
      }
      if (!Array.isArray(v)) {
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(v as Record<string, unknown>).sort()) {
          sorted[key] = (v as Record<string, unknown>)[key];
        }
        return sorted;
      }
    }
    return v;
  });
}
