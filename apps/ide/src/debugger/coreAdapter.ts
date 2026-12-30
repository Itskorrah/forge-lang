import * as forgeCore from '@forge/core';
import type { Diagnostic, Span } from '@forge/core';
import { buildAstNodeView, countAstNodes } from '../explorer/astLayout';
import type {
  AstNodeView,
  BindingValueView,
  CapturedFrameSummary,
  ChunkDisasmView,
  CompileSnapshot,
  ContinuationView,
  DisasmRowView,
  EffectEventView,
  FrameView,
  HandlerFrameView,
  HeapFieldView,
  HeapObjectView,
  HoverInfoView,
  InferenceStepKind,
  InferenceStepView,
  OpcodeCategory,
  OptimizerPassChunkDiff,
  OptimizerPassView,
  RuntimeErrorView,
  StackTraceEntry,
  TokenCategory,
  TokenView,
  TypeBindingView,
  ValueKind,
  ValueView,
} from './types';

// Narrow structural view over @forge/core so this adapter compiles cleanly
// across incremental core milestones and directly consumes real core outputs.
type CoreModule = Record<string, unknown>;

const core = forgeCore as unknown as CoreModule;

export interface CoreDebugVM {
  step?(): unknown;
  stepInto?(): unknown;
  stepOver?(): unknown;
  stepOut?(): unknown;
  continue?(): unknown;
  run?(): unknown;
  runToStep?(step: number): unknown;
  pause?(): void;
  cancel?(): void;
  setBreakpoints?(file: string, lines: number[]): void;
  clearBreakpoints?(): void;
  snapshot?(): unknown;
  getSnapshot?(): unknown;
  state?(): unknown;
  onEvent?(cb: (event: unknown) => void): (() => void) | void;
  stepCount?: number;
  steps?: number;
  status?: string;
  done?: boolean;
  halted?: boolean;
}

export interface CoreCompileOutput {
  raw: Record<string, unknown>;
  snapshot: CompileSnapshot;
  program: unknown | null;
}

const ZERO_SPAN: Span = {
  start: 0,
  end: 0,
  line: 1,
  col: 1,
  endLine: 1,
  endCol: 1,
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

function asSpan(v: unknown): Span | undefined {
  const r = asRecord(v);
  if (
    r &&
    typeof r.start === 'number' &&
    typeof r.end === 'number' &&
    typeof r.line === 'number' &&
    typeof r.col === 'number'
  ) {
    return {
      start: r.start,
      end: r.end,
      line: r.line,
      col: r.col,
      endLine: typeof r.endLine === 'number' ? r.endLine : r.line,
      endCol: typeof r.endCol === 'number' ? r.endCol : r.col,
    };
  }
  return undefined;
}

// ---------------------------------------------------------------- Token classification

const EFFECT_KEYWORDS = new Set(['effect', 'perform', 'handle', 'resume', 'try', 'catch']);
const KEYWORDS = new Set([
  'let',
  'var',
  'fn',
  'type',
  'if',
  'else',
  'match',
  'while',
  'for',
  'in',
  'return',
  'with',
  'use',
]);

export function classifyTokenKind(kind: string, text: string): { category: TokenCategory; isTrivia: boolean } {
  const k = kind.toLowerCase();
  if (k.includes('eof')) return { category: 'eof', isTrivia: false };
  if (k.includes('error') || k.includes('invalid') || k.includes('unknown')) {
    return { category: 'error', isTrivia: false };
  }
  if (k.includes('comment')) return { category: 'comment', isTrivia: true };
  if (k.includes('whitespace') || k.includes('space') || k === 'ws' || k === 'trivia') {
    return { category: 'whitespace', isTrivia: true };
  }
  if (k === 'newline' || k === 'nl') {
    return { category: 'whitespace', isTrivia: true };
  }
  if (EFFECT_KEYWORDS.has(text) || k === 'effect' || k === 'perform' || k === 'handle' || k === 'resume') {
    return { category: 'effect', isTrivia: false };
  }
  if (text === 'true' || text === 'false' || k.includes('bool')) {
    return { category: 'bool', isTrivia: false };
  }
  if (k.startsWith('kw') || k.includes('keyword') || KEYWORDS.has(text)) {
    return { category: 'keyword', isTrivia: false };
  }
  if (k.includes('int') || k.includes('float') || k.includes('num')) {
    return { category: 'number', isTrivia: false };
  }
  if (k.includes('str') || k.includes('interp')) {
    return { category: 'string', isTrivia: false };
  }
  if (k.includes('ident') || k === 'name') {
    if (/^[A-Z]/.test(text)) return { category: 'type', isTrivia: false };
    return { category: 'ident', isTrivia: false };
  }
  if (
    k.includes('pipe') ||
    k.includes('arrow') ||
    k.includes('plus') ||
    k.includes('minus') ||
    k.includes('star') ||
    k.includes('slash') ||
    k.includes('percent') ||
    k.includes('eq') ||
    k.includes('bang') ||
    k.includes('lt') ||
    k.includes('gt') ||
    k.includes('and') ||
    k.includes('or') ||
    k.includes('op') ||
    /^[+\-*/%=<>!&|]+$/.test(text)
  ) {
    return { category: 'operator', isTrivia: false };
  }
  return { category: 'punctuation', isTrivia: false };
}

function adaptTokens(rawTokens: unknown, file: string): TokenView[] {
  if (!Array.isArray(rawTokens)) return [];
  const out: TokenView[] = [];
  let idx = 0;

  const pushTok = (raw: unknown, forceTrivia = false) => {
    const r = asRecord(raw);
    if (!r) return;
    // Some lexers attach leadingTrivia[] onto each non-trivia token
    if (Array.isArray(r.leadingTrivia)) {
      for (const t of r.leadingTrivia) pushTok(t, true);
    }
    const kind = String(r.kind ?? r.type ?? 'Token');
    const text =
      typeof r.text === 'string'
        ? r.text
        : typeof r.lexeme === 'string'
          ? r.lexeme
          : typeof r.raw === 'string'
            ? r.raw
            : typeof r.value === 'string'
              ? r.value
              : '';
    const span = asSpan(r.span) ?? ZERO_SPAN;
    const classified = classifyTokenKind(kind, text);
    const isTrivia =
      forceTrivia ||
      Boolean(r.trivia ?? r.isTrivia) ||
      classified.isTrivia;
    out.push({
      index: idx++,
      kind,
      category: classified.category,
      text,
      file: typeof r.file === 'string' ? r.file : file,
      span,
      isTrivia,
    });
    if (Array.isArray(r.trailingTrivia)) {
      for (const t of r.trailingTrivia) pushTok(t, true);
    }
  };

  for (const t of rawTokens) pushTok(t, false);
  return out;
}

// ---------------------------------------------------------------- Types & Trace adaptation

function normalizeStepKind(raw: unknown): InferenceStepKind {
  const s = String(raw ?? 'check').toLowerCase();
  if (s === 'unify' || s === 'unification') return 'unify';
  if (s === 'instantiate' || s === 'inst') return 'instantiate';
  if (s === 'generalize' || s === 'gen') return 'generalize';
  if (s === 'bind' || s === 'let' || s === 'def') return 'bind';
  if (s === 'default' || s === 'defaulting') return 'default';
  if (s === 'constraint' || s === 'num' || s === 'class') return 'constraint';
  if (s === 'error' || s === 'fail') return 'error';
  return 'check';
}

function adaptTypesSection(
  rawTypes: unknown,
  entry: string,
): {
  bindings: TypeBindingView[];
  hoverByNodeId: Record<number, HoverInfoView>;
  trace: InferenceStepView[];
} {
  const bindings: TypeBindingView[] = [];
  const hoverByNodeId: Record<number, HoverInfoView> = {};
  const trace: InferenceStepView[] = [];

  const r = asRecord(rawTypes);
  if (!r) return { bindings, hoverByNodeId, trace };

  // Hover info (Record<nodeId, HoverInfo> or Map or array)
  const rawHover = r.hover ?? r.hovers;
  const ingestHover = (idKey: string | number, entryVal: unknown) => {
    const h = asRecord(entryVal);
    if (!h) return;
    const nodeId = typeof h.nodeId === 'number' ? h.nodeId : Number(idKey);
    if (!Number.isFinite(nodeId)) return;
    hoverByNodeId[nodeId] = {
      nodeId,
      file: typeof h.file === 'string' ? h.file : entry,
      span: asSpan(h.span) ?? ZERO_SPAN,
      title: typeof h.title === 'string' ? h.title : undefined,
      type: String(h.type ?? h.scheme ?? ''),
      name: typeof h.name === 'string' ? h.name : typeof h.title === 'string' ? h.title : undefined,
      detail: typeof h.detail === 'string' ? h.detail : undefined,
      doc: typeof h.doc === 'string' ? h.doc : undefined,
      effects: Array.isArray(h.effects) ? h.effects.map(String) : undefined,
    };
  };

  if (rawHover instanceof Map) {
    for (const [k, v] of rawHover.entries()) ingestHover(k, v);
  } else if (Array.isArray(rawHover)) {
    for (const v of rawHover) ingestHover(0, v);
  } else if (rawHover && typeof rawHover === 'object') {
    for (const [k, v] of Object.entries(rawHover as Record<string, unknown>)) ingestHover(k, v);
  }

  // Also index per-node types map into hoverByNodeId if hover wasn't already populated for a node
  const nodeTypes = r.types ?? r.nodeTypes;
  const ingestNodeType = (idKey: string | number, val: unknown) => {
    const nt = asRecord(val);
    if (!nt) return;
    const nodeId = typeof nt.nodeId === 'number' ? nt.nodeId : Number(idKey);
    if (!Number.isFinite(nodeId) || hoverByNodeId[nodeId]) return;
    hoverByNodeId[nodeId] = {
      nodeId,
      file: typeof nt.file === 'string' ? nt.file : entry,
      span: asSpan(nt.span) ?? ZERO_SPAN,
      type: String(nt.scheme ?? nt.type ?? ''),
      effects: Array.isArray(nt.effects) ? nt.effects.map(String) : undefined,
    };
  };
  if (nodeTypes instanceof Map) {
    for (const [k, v] of nodeTypes.entries()) ingestNodeType(k, v);
  } else if (nodeTypes && typeof nodeTypes === 'object') {
    for (const [k, v] of Object.entries(nodeTypes as Record<string, unknown>)) ingestNodeType(k, v);
  }

  // Bindings
  if (Array.isArray(r.bindings)) {
    for (const item of r.bindings) {
      const b = asRecord(item);
      if (!b) continue;
      const rawKind = String(b.kind ?? 'binding').toLowerCase();
      const kind: TypeBindingView['kind'] =
        rawKind === 'fn' ||
        rawKind === 'let' ||
        rawKind === 'var' ||
        rawKind === 'param' ||
        rawKind === 'type' ||
        rawKind === 'ctor' ||
        rawKind === 'effect' ||
        rawKind === 'op'
          ? rawKind
          : 'binding';
      bindings.push({
        name: String(b.name ?? ''),
        kind,
        nodeId: typeof b.nodeId === 'number' ? b.nodeId : -1,
        file: typeof b.file === 'string' ? b.file : entry,
        span: asSpan(b.span) ?? ZERO_SPAN,
        type: String(b.type ?? b.scheme ?? ''),
        effects: Array.isArray(b.effects) ? b.effects.map(String) : undefined,
      });
    }
  }

  // Inference trace
  if (Array.isArray(r.trace)) {
    for (let i = 0; i < r.trace.length; i++) {
      const s = asRecord(r.trace[i]);
      if (!s) continue;
      let subst: Record<string, string> | undefined;
      if (s.subst && typeof s.subst === 'object') {
        subst = {};
        if (s.subst instanceof Map) {
          for (const [k, v] of s.subst.entries()) subst[String(k)] = String(v);
        } else {
          for (const [k, v] of Object.entries(s.subst as Record<string, unknown>)) {
            subst[k] = String(v);
          }
        }
      }
      trace.push({
        id: typeof s.id === 'number' ? s.id : i,
        kind: normalizeStepKind(s.kind),
        nodeId: typeof s.nodeId === 'number' ? s.nodeId : undefined,
        file: typeof s.file === 'string' ? s.file : entry,
        span: asSpan(s.span),
        left: typeof s.left === 'string' ? s.left : undefined,
        right: typeof s.right === 'string' ? s.right : undefined,
        before: typeof s.before === 'string' ? s.before : undefined,
        after: typeof s.after === 'string' ? s.after : undefined,
        subst,
        note: String(s.note ?? s.message ?? ''),
      });
    }
  }

  return { bindings, hoverByNodeId, trace };
}

// ---------------------------------------------------------------- Bytecode & Passes adaptation

export function classifyOpcode(op: string): OpcodeCategory {
  const u = op.toUpperCase();
  if (
    u.includes('PERFORM') ||
    u.includes('HANDLER') ||
    u.includes('RESUME') ||
    u.includes('EFFECT') ||
    u.includes('CONT')
  ) {
    return 'effect';
  }
  if (u.includes('CALL') || u.includes('TAIL') || u.includes('RET') || u.includes('CLOSURE')) {
    return 'call';
  }
  if (u.includes('JMP') || u.includes('JUMP') || u.includes('BRANCH') || u.includes('LOOP') || u.includes('MATCH')) {
    return 'control';
  }
  if (
    u.includes('LOCAL') ||
    u.includes('UPVAL') ||
    u.includes('GLOBAL') ||
    u.includes('LOAD') ||
    u.includes('STORE') ||
    u.includes('GET_') ||
    u.includes('SET_')
  ) {
    return 'local';
  }
  if (
    u.includes('ADD') ||
    u.includes('SUB') ||
    u.includes('MUL') ||
    u.includes('DIV') ||
    u.includes('MOD') ||
    u.includes('NEG') ||
    u.includes('NOT') ||
    u.includes('EQ') ||
    u.includes('NE') ||
    u.includes('LT') ||
    u.includes('LE') ||
    u.includes('GT') ||
    u.includes('GE') ||
    u.includes('CONCAT')
  ) {
    return 'arith';
  }
  if (
    u.includes('LIST') ||
    u.includes('TUPLE') ||
    u.includes('RECORD') ||
    u.includes('ADT') ||
    u.includes('CTOR') ||
    u.includes('FIELD') ||
    u.includes('MAP') ||
    u.includes('INTERP')
  ) {
    return 'data';
  }
  if (u.includes('CONST') || u.includes('PUSH') || u.includes('POP') || u.includes('DUP') || u.includes('SWAP') || u.includes('UNIT') || u.includes('TRUE') || u.includes('FALSE')) {
    return 'stack';
  }
  return 'other';
}

export function adaptDisasmRows(rawRows: unknown, defaultFile?: string): DisasmRowView[] {
  if (!Array.isArray(rawRows)) return [];
  const out: DisasmRowView[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = asRecord(rawRows[i]);
    if (!r) {
      if (typeof rawRows[i] === 'string') {
        const lineText = (rawRows[i] as string).trim();
        const parts = lineText.split(/\s+/);
        const op = parts[0] ?? 'NOP';
        out.push({
          pc: i,
          op,
          category: classifyOpcode(op),
          operands: parts.slice(1).join(' '),
          text: lineText,
          file: defaultFile,
        });
      }
      continue;
    }
    const op = String(r.op ?? r.opcode ?? r.name ?? 'NOP');
    const operands = Array.isArray(r.operands)
      ? r.operands.map(String).join(', ')
      : typeof r.operands === 'string'
        ? r.operands
        : typeof r.arg === 'number' || typeof r.arg === 'string'
          ? String(r.arg)
          : '';
    const span = asSpan(r.span);
    const line = typeof r.line === 'number' ? r.line : span?.line;
    const text =
      typeof r.text === 'string'
        ? r.text
        : operands
          ? `${op} ${operands}`
          : op;
    out.push({
      pc: typeof r.pc === 'number' ? r.pc : typeof r.offset === 'number' ? r.offset : i,
      op,
      category: classifyOpcode(op),
      operands,
      text,
      file: typeof r.file === 'string' ? r.file : defaultFile,
      line,
      span,
      comment: typeof r.comment === 'string' ? r.comment : undefined,
    });
  }
  return out;
}

function adaptProgramChunks(program: unknown, entry: string): ChunkDisasmView[] {
  const prog = asRecord(program);
  if (!prog) return [];

  const disasmFn =
    typeof core.disasmChunk === 'function'
      ? (core.disasmChunk as (chunk: unknown, program?: unknown) => unknown)
      : typeof core.disasm === 'function'
        ? (core.disasm as (chunk: unknown, program?: unknown) => unknown)
        : null;

  const rawChunks = Array.isArray(prog.chunks)
    ? prog.chunks
    : Array.isArray(prog.functions)
      ? prog.functions
      : [];

  const chunks: ChunkDisasmView[] = [];
  for (let i = 0; i < rawChunks.length; i++) {
    const ch = asRecord(rawChunks[i]);
    if (!ch) continue;
    const name = String(ch.name ?? (i === 0 ? '<main>' : `fn_${i}`));
    const file = typeof ch.file === 'string' ? ch.file : entry;
    let rows: DisasmRowView[] = [];

    if (Array.isArray(ch.disasm)) {
      rows = adaptDisasmRows(ch.disasm, file);
    } else if (Array.isArray(ch.rows)) {
      rows = adaptDisasmRows(ch.rows, file);
    } else if (disasmFn) {
      try {
        const res = disasmFn(ch, program);
        if (Array.isArray(res)) {
          rows = adaptDisasmRows(res, file);
        } else if (typeof res === 'string') {
          rows = adaptDisasmRows(res.split('\n').filter((l) => l.trim().length > 0), file);
        } else {
          const rec = asRecord(res);
          if (rec && Array.isArray(rec.rows)) {
            rows = adaptDisasmRows(rec.rows, file);
          }
        }
      } catch {
        // Fallback to direct instruction array if disasm expects full program
      }
    }

    if (rows.length === 0 && Array.isArray(ch.instructions)) {
      rows = adaptDisasmRows(ch.instructions, file);
    } else if (rows.length === 0 && Array.isArray(ch.code)) {
      // Handle array of structured instruction objects
      if (ch.code.length > 0 && typeof ch.code[0] === 'object') {
        rows = adaptDisasmRows(ch.code, file);
      }
    }

    const constants = Array.isArray(ch.constants)
      ? ch.constants.map((c) => formatUnknownConstant(c))
      : [];

    chunks.push({
      id: typeof ch.id === 'number' ? ch.id : i,
      name,
      file,
      arity: typeof ch.arity === 'number' ? ch.arity : Array.isArray(ch.params) ? ch.params.length : 0,
      localsCount:
        typeof ch.localsCount === 'number'
          ? ch.localsCount
          : Array.isArray(ch.locals)
            ? ch.locals.length
            : 0,
      upvaluesCount:
        typeof ch.upvaluesCount === 'number'
          ? ch.upvaluesCount
          : Array.isArray(ch.upvalues)
            ? ch.upvalues.length
            : 0,
      constants,
      rows,
      span: asSpan(ch.span),
    });
  }

  return chunks;
}

function formatUnknownConstant(c: unknown): string {
  if (c === null || c === undefined) return '()';
  if (typeof c === 'string') return JSON.stringify(c);
  if (typeof c === 'number' || typeof c === 'boolean') return String(c);
  const r = asRecord(c);
  if (r) {
    if (typeof r.text === 'string') return r.text;
    if (typeof r.kind === 'string' && 'value' in r) return `${r.kind}(${String(r.value)})`;
    if (typeof r.name === 'string') return `<${String(r.kind ?? 'obj')} ${r.name}>`;
  }
  try {
    return JSON.stringify(c);
  } catch {
    return String(c);
  }
}

function adaptPasses(rawPasses: unknown, entry: string): OptimizerPassView[] {
  if (!Array.isArray(rawPasses)) return [];
  const out: OptimizerPassView[] = [];
  for (let i = 0; i < rawPasses.length; i++) {
    const p = asRecord(rawPasses[i]);
    if (!p) continue;
    const name = String(p.name ?? `Pass ${i + 1}`);
    const chunkDiffs: OptimizerPassChunkDiff[] = [];

    if (Array.isArray(p.chunks)) {
      for (const c of p.chunks) {
        const cr = asRecord(c);
        if (!cr) continue;
        const before = adaptDisasmRows(cr.before, entry);
        const after = adaptDisasmRows(cr.after, entry);
        const changed =
          typeof cr.changed === 'boolean'
            ? cr.changed
            : before.length !== after.length ||
              before.some((r, idx) => r.text !== after[idx]?.text);
        chunkDiffs.push({
          name: String(cr.name ?? '<main>'),
          changed,
          before,
          after,
        });
      }
    } else if (Array.isArray(p.before) || Array.isArray(p.after)) {
      const before = adaptDisasmRows(p.before, entry);
      const after = adaptDisasmRows(p.after, entry);
      const changed =
        typeof p.changed === 'boolean'
          ? p.changed
          : before.length !== after.length ||
            before.some((r, idx) => r.text !== after[idx]?.text);
      chunkDiffs.push({
        name: String(p.chunk ?? '<main>'),
        changed,
        before,
        after,
      });
    } else if (typeof p.before === 'string' && typeof p.after === 'string') {
      const before = adaptDisasmRows(p.before.split('\n').filter(Boolean), entry);
      const after = adaptDisasmRows(p.after.split('\n').filter(Boolean), entry);
      chunkDiffs.push({
        name: String(p.chunk ?? '<main>'),
        changed: typeof p.changed === 'boolean' ? p.changed : p.before !== p.after,
        before,
        after,
      });
    }

    const beforeCount = chunkDiffs.reduce((sum, c) => sum + c.before.length, 0);
    const afterCount = chunkDiffs.reduce((sum, c) => sum + c.after.length, 0);
    const changed =
      typeof p.changed === 'boolean' ? p.changed : chunkDiffs.some((c) => c.changed);

    out.push({
      name,
      changed,
      beforeCount,
      afterCount,
      chunks: chunkDiffs,
    });
  }
  return out;
}

// ---------------------------------------------------------------- Public compile bridge

export function hasCoreCompiler(): boolean {
  return typeof core.compile === 'function';
}

export function hasCoreRuntime(): boolean {
  return typeof core.createVM === 'function';
}

export function compileWithCore(
  files: Record<string, string>,
  entry: string,
  revision: number,
): CoreCompileOutput {
  const fileNames = Object.keys(files);
  const t0 = performance.now();

  if (typeof core.compile === 'function') {
    const compileFn = core.compile as (
      files: Record<string, string>,
      entry: string,
      opts?: Record<string, unknown>,
    ) => unknown;

    const rawRes = asRecord(compileFn(files, entry, { recordTrace: true, recordPasses: true })) ?? {};
    const totalMs = Math.round((performance.now() - t0) * 10) / 10;

    const diagnostics: Diagnostic[] = Array.isArray(rawRes.diagnostics)
      ? (rawRes.diagnostics as Diagnostic[])
      : [];

    const { bindings, hoverByNodeId, trace } = adaptTypesSection(rawRes.types, entry);

    // Tokens: either Record<file, Token[]> or Token[] (for entry)
    const tokensByFile: Record<string, TokenView[]> = {};
    if (Array.isArray(rawRes.tokens)) {
      tokensByFile[entry] = adaptTokens(rawRes.tokens, entry);
    } else if (rawRes.tokens && typeof rawRes.tokens === 'object') {
      for (const [f, list] of Object.entries(rawRes.tokens as Record<string, unknown>)) {
        tokensByFile[f] = adaptTokens(list, f);
      }
    }

    // AST: either Record<file, Module> or Module (for entry)
    const astByFile: Record<string, AstNodeView | null> = {};
    if (rawRes.ast && typeof rawRes.ast === 'object') {
      const astRec = rawRes.ast as Record<string, unknown>;
      if (typeof astRec.kind === 'string') {
        astByFile[entry] = buildAstNodeView(astRec, entry, hoverByNodeId);
      } else {
        for (const [f, mod] of Object.entries(astRec)) {
          astByFile[f] = buildAstNodeView(mod, f, hoverByNodeId);
        }
      }
    }

    const chunks = adaptProgramChunks(rawRes.program, entry);
    const passes = adaptPasses(rawRes.passes, entry);

    const tokenCount = Object.values(tokensByFile).reduce((s, list) => s + list.length, 0);
    const astCount = Object.values(astByFile).reduce((s, root) => s + countAstNodes(root), 0);
    const instrCount = chunks.reduce((s, c) => s + c.rows.length, 0);
    const hasLexErr = diagnostics.some((d) => d.severity === 'error' && d.code.startsWith('E00'));
    const hasParseErr = diagnostics.some((d) => d.severity === 'error' && d.code.startsWith('E01'));
    const hasTypeErr = diagnostics.some(
      (d) => d.severity === 'error' && (d.code.startsWith('E02') || d.code.startsWith('E03')),
    );
    const hasCompileErr = diagnostics.some((d) => d.severity === 'error' && d.code.startsWith('E04'));

    const snapshot: CompileSnapshot = {
      revision,
      ok: Boolean(rawRes.ok),
      entry,
      files: fileNames,
      diagnostics,
      tokensByFile,
      astByFile,
      bindings,
      hoverByNodeId,
      trace,
      chunks,
      passes,
      stages: {
        source: { available: true, ok: true, count: fileNames.length, ms: totalMs },
        tokens: { available: tokenCount > 0 || fileNames.length > 0, ok: !hasLexErr, count: tokenCount },
        ast: { available: astCount > 0, ok: !hasParseErr, count: astCount },
        types: {
          available: bindings.length > 0 || trace.length > 0 || Object.keys(hoverByNodeId).length > 0,
          ok: !hasTypeErr,
          count: bindings.length || Object.keys(hoverByNodeId).length,
        },
        bytecode: { available: chunks.length > 0, ok: !hasCompileErr && Boolean(rawRes.program), count: instrCount },
      },
      hasCompiler: true,
      hasRuntime: hasCoreRuntime(),
    };

    return {
      raw: rawRes,
      snapshot,
      program: rawRes.program ?? null,
    };
  }

  // Fallback during early bootstrap if only `parse` is exported so far
  if (typeof core.parse === 'function') {
    const parseFn = core.parse as (src: string, file: string) => Record<string, unknown>;
    const diagnostics: Diagnostic[] = [];
    const tokensByFile: Record<string, TokenView[]> = {};
    const astByFile: Record<string, AstNodeView | null> = {};
    for (const [f, src] of Object.entries(files)) {
      const res = parseFn(src, f);
      if (Array.isArray(res.diagnostics)) diagnostics.push(...(res.diagnostics as Diagnostic[]));
      tokensByFile[f] = adaptTokens(res.tokens, f);
      astByFile[f] = buildAstNodeView(res.ast, f);
    }
    const tokenCount = Object.values(tokensByFile).reduce((s, list) => s + list.length, 0);
    const astCount = Object.values(astByFile).reduce((s, root) => s + countAstNodes(root), 0);
    const ok = !diagnostics.some((d) => d.severity === 'error');
    const snapshot: CompileSnapshot = {
      revision,
      ok,
      entry,
      files: fileNames,
      diagnostics,
      tokensByFile,
      astByFile,
      bindings: [],
      hoverByNodeId: {},
      trace: [],
      chunks: [],
      passes: [],
      stages: {
        source: { available: true, ok: true, count: fileNames.length },
        tokens: { available: true, ok, count: tokenCount },
        ast: { available: astCount > 0, ok, count: astCount },
        types: { available: false, ok: true, count: 0, note: 'Awaiting checker integration' },
        bytecode: { available: false, ok: true, count: 0, note: 'Awaiting compiler integration' },
      },
      hasCompiler: false,
      hasRuntime: false,
    };
    return { raw: {}, snapshot, program: null };
  }

  const snapshot: CompileSnapshot = {
    revision,
    ok: false,
    entry,
    files: fileNames,
    diagnostics: [],
    tokensByFile: {},
    astByFile: {},
    bindings: [],
    hoverByNodeId: {},
    trace: [],
    chunks: [],
    passes: [],
    stages: {
      source: { available: true, ok: true, count: fileNames.length },
      tokens: { available: false, ok: false, count: 0, note: 'Awaiting @forge/core compile()' },
      ast: { available: false, ok: false, count: 0, note: 'Awaiting @forge/core compile()' },
      types: { available: false, ok: false, count: 0, note: 'Awaiting @forge/core compile()' },
      bytecode: { available: false, ok: false, count: 0, note: 'Awaiting @forge/core compile()' },
    },
    hasCompiler: false,
    hasRuntime: false,
  };
  return { raw: {}, snapshot, program: null };
}

// ---------------------------------------------------------------- VM adaptation

export function createCoreVM(
  program: unknown,
  opts: {
    maxSteps: number;
    maxHeap: number;
    seed: number;
    stdin: string;
    onEvent?: (event: unknown) => void;
  },
): CoreDebugVM | null {
  if (!program || typeof core.createVM !== 'function') return null;
  const factory = core.createVM as (program: unknown, opts: Record<string, unknown>) => unknown;
  const vm = factory(program, {
    maxSteps: opts.maxSteps,
    maxHeap: opts.maxHeap,
    seed: opts.seed,
    stdin: opts.stdin,
    onEvent: opts.onEvent,
    trace: true,
    debug: true,
  });
  return (vm as CoreDebugVM) ?? null;
}

export function adaptValue(raw: unknown): ValueView {
  if (raw === null || raw === undefined) {
    return { kind: 'unit', text: '()' };
  }
  if (typeof raw === 'number') {
    return { kind: Number.isInteger(raw) ? 'int' : 'float', text: String(raw) };
  }
  if (typeof raw === 'boolean') {
    return { kind: 'bool', text: String(raw) };
  }
  if (typeof raw === 'string') {
    return { kind: 'string', text: JSON.stringify(raw) };
  }
  const r = asRecord(raw);
  if (!r) return { kind: 'unknown', text: String(raw) };

  const rawKind = String(r.kind ?? r.type ?? r.tag ?? 'unknown').toLowerCase();
  const kindMap = new Map<string, ValueKind>([
    ['int', 'int'],
    ['float', 'float'],
    ['bool', 'bool'],
    ['string', 'string'],
    ['unit', 'unit'],
    ['list', 'list'],
    ['tuple', 'tuple'],
    ['record', 'record'],
    ['adt', 'adt'],
    ['variant', 'adt'],
    ['map', 'map'],
    ['fn', 'fn'],
    ['closure', 'fn'],
    ['function', 'fn'],
    ['native', 'native'],
    ['ctor', 'ctor'],
    ['constructor', 'ctor'],
    ['continuation', 'continuation'],
    ['cont', 'continuation'],
    ['cell', 'cell'],
    ['upvalue', 'cell'],
  ]);
  const kind: ValueKind = kindMap.get(rawKind) ?? 'unknown';
  const ref =
    typeof r.ref === 'number'
      ? r.ref
      : typeof r.heapId === 'number'
        ? r.heapId
        : typeof r.id === 'number' && (kind === 'list' || kind === 'record' || kind === 'adt' || kind === 'map' || kind === 'fn' || kind === 'continuation' || kind === 'tuple')
          ? r.id
          : undefined;
  const text =
    typeof r.text === 'string'
      ? r.text
      : typeof r.preview === 'string'
        ? r.preview
        : typeof r.display === 'string'
          ? r.display
          : typeof r.value === 'string' || typeof r.value === 'number' || typeof r.value === 'boolean'
            ? String(r.value)
            : kind === 'unit'
              ? '()'
              : `<${kind}>`;
  const tag = typeof r.tag === 'string' ? r.tag : typeof r.typeName === 'string' ? r.typeName : undefined;
  return { kind, text, ref, tag };
}

function adaptBindingsList(raw: unknown, isUpvalue: boolean): BindingValueView[] {
  if (!Array.isArray(raw)) return [];
  const out: BindingValueView[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = asRecord(raw[i]);
    if (!b) continue;
    out.push({
      name: String(b.name ?? (isUpvalue ? `up_${i}` : `slot_${i}`)),
      value: adaptValue(b.value),
      slot: typeof b.slot === 'number' ? b.slot : i,
      mutable: typeof b.mutable === 'boolean' ? b.mutable : undefined,
      isUpvalue,
    });
  }
  return out;
}

export interface AdaptedRawVmState {
  step: number;
  pc: number;
  fn: string;
  file: string;
  line?: number;
  span?: Span;
  frames: FrameView[];
  stack: ValueView[];
  handlers: HandlerFrameView[];
  continuations: ContinuationView[];
  heap: HeapObjectView[];
  heapUsed: number;
  stdout: string;
  statusHint?: 'running' | 'paused' | 'halted' | 'error';
  value?: ValueView;
  error?: RuntimeErrorView;
}

export function adaptVmSnapshot(raw: unknown, entry: string): AdaptedRawVmState {
  const r = asRecord(raw) ?? {};

  const frames: FrameView[] = Array.isArray(r.frames)
    ? r.frames.map((item, idx) => {
        const f = asRecord(item) ?? {};
        const span = asSpan(f.span);
        return {
          index: typeof f.index === 'number' ? f.index : idx,
          fn: String(f.fn ?? f.name ?? '<main>'),
          file: typeof f.file === 'string' ? f.file : entry,
          pc: typeof f.pc === 'number' ? f.pc : 0,
          line: typeof f.line === 'number' ? f.line : span?.line,
          span,
          stackBase: typeof f.stackBase === 'number' ? f.stackBase : 0,
          locals: adaptBindingsList(f.locals, false),
          upvalues: adaptBindingsList(f.upvalues, true),
        };
      })
    : [];

  const stack: ValueView[] = Array.isArray(r.stack)
    ? r.stack.map(adaptValue)
    : Array.isArray(r.operandStack)
      ? r.operandStack.map(adaptValue)
      : [];

  const handlers: HandlerFrameView[] = Array.isArray(r.handlers)
    ? r.handlers.map((item, idx) => {
        const h = asRecord(item) ?? {};
        const span = asSpan(h.span);
        const ops = Array.isArray(h.ops)
          ? h.ops.map(String)
          : Array.isArray(h.clauses)
            ? h.clauses.map((c) => {
                const cr = asRecord(c);
                return cr ? `${String(cr.effect ?? '')}.${String(cr.op ?? '')}`.replace(/^\./, '') : String(c);
              })
            : [];
        return {
          id: typeof h.id === 'number' ? h.id : idx + 1,
          effect: String(h.effect ?? (ops[0]?.split('.')[0] || 'Effect')),
          ops,
          frameIndex: typeof h.frameIndex === 'number' ? h.frameIndex : 0,
          stackDepth: typeof h.stackDepth === 'number' ? h.stackDepth : 0,
          hasReturnClause: Boolean(h.hasReturnClause ?? h.hasReturn),
          file: typeof h.file === 'string' ? h.file : entry,
          line: typeof h.line === 'number' ? h.line : span?.line,
          span,
          status: 'active',
        };
      })
    : [];

  const continuations: ContinuationView[] = Array.isArray(r.continuations)
    ? r.continuations.map((item, idx) => {
        const c = asRecord(item) ?? {};
        const capturedFrames: CapturedFrameSummary[] = Array.isArray(c.capturedFrames ?? c.frames)
          ? ((c.capturedFrames ?? c.frames) as unknown[]).map((cf) => {
              const f = asRecord(cf) ?? {};
              return {
                fn: String(f.fn ?? f.name ?? '<fn>'),
                file: typeof f.file === 'string' ? f.file : undefined,
                pc: typeof f.pc === 'number' ? f.pc : 0,
                line: typeof f.line === 'number' ? f.line : asSpan(f.span)?.line,
                localsCount:
                  typeof f.localsCount === 'number'
                    ? f.localsCount
                    : Array.isArray(f.locals)
                      ? f.locals.length
                      : 0,
              };
            })
          : [];
        return {
          id: typeof c.id === 'number' ? c.id : idx + 1,
          effect: String(c.effect ?? 'Effect'),
          op: String(c.op ?? 'op'),
          handlerId: typeof c.handlerId === 'number' ? c.handlerId : null,
          capturedFrames,
          capturedStackCount:
            typeof c.capturedStackCount === 'number'
              ? c.capturedStackCount
              : Array.isArray(c.stack)
                ? c.stack.length
                : 0,
          resumeCount: typeof c.resumeCount === 'number' ? c.resumeCount : 0,
          reinstalled: Boolean(c.reinstalled),
          createdAtStep: typeof c.createdAtStep === 'number' ? c.createdAtStep : 0,
        };
      })
    : [];

  const heap: HeapObjectView[] = Array.isArray(r.heap)
    ? r.heap.map((item, idx) => {
        const o = asRecord(item) ?? {};
        let fields: HeapFieldView[] | undefined;
        if (Array.isArray(o.fields)) {
          fields = o.fields.map((f, fIdx) => {
            const fr = asRecord(f);
            return {
              key: fr ? String(fr.key ?? fr.name ?? fIdx) : String(fIdx),
              value: adaptValue(fr ? fr.value : f),
            };
          });
        } else if (o.fields && typeof o.fields === 'object') {
          fields = Object.entries(o.fields as Record<string, unknown>).map(([k, v]) => ({
            key: k,
            value: adaptValue(v),
          }));
        }
        return {
          id: typeof o.id === 'number' ? o.id : idx + 1,
          kind: String(o.kind ?? 'object'),
          size: typeof o.size === 'number' ? o.size : 1,
          preview: String(o.preview ?? o.text ?? `<${String(o.kind ?? 'object')}>`),
          fields,
        };
      })
    : [];

  const heapUsed =
    typeof r.heapUsed === 'number'
      ? r.heapUsed
      : typeof r.heapSize === 'number'
        ? r.heapSize
        : heap.reduce((s, o) => s + o.size, 0);

  const topFrame = frames[frames.length - 1];
  const span = asSpan(r.span) ?? topFrame?.span;
  const line = typeof r.line === 'number' ? r.line : span?.line ?? topFrame?.line;
  const file = typeof r.file === 'string' ? r.file : topFrame?.file ?? entry;
  const fn = typeof r.fn === 'string' ? r.fn : topFrame?.fn ?? '<main>';
  const pc = typeof r.pc === 'number' ? r.pc : topFrame?.pc ?? 0;

  let error: RuntimeErrorView | undefined;
  const rawErr = asRecord(r.error);
  if (rawErr) {
    const errSpan = asSpan(rawErr.span) ?? span;
    const trace: StackTraceEntry[] = Array.isArray(rawErr.trace)
      ? rawErr.trace.map((t) => {
          const tr = asRecord(t) ?? {};
          const ts = asSpan(tr.span);
          return {
            fn: String(tr.fn ?? '<main>'),
            file: typeof tr.file === 'string' ? tr.file : entry,
            pc: typeof tr.pc === 'number' ? tr.pc : 0,
            line: typeof tr.line === 'number' ? tr.line : ts?.line,
            span: ts,
          };
        })
      : frames
          .slice()
          .reverse()
          .map((f) => ({ fn: f.fn, file: f.file, pc: f.pc, line: f.line, span: f.span }));

    const kind = String(rawErr.kind ?? 'RuntimeError');
    let unhandledEffect: { effect: string; op: string } | undefined;
    if (kind === 'UnhandledEffect') {
      const m = /([A-Z][A-Za-z0-9_]*)\.([a-zA-Z_][A-Za-z0-9_]*)/.exec(String(rawErr.message ?? ''));
      if (m) unhandledEffect = { effect: m[1]!, op: m[2]! };
    }

    error = {
      kind,
      code: String(rawErr.code ?? 'E0500'),
      message: String(rawErr.message ?? 'Runtime error'),
      file: typeof rawErr.file === 'string' ? rawErr.file : file,
      line: typeof rawErr.line === 'number' ? rawErr.line : errSpan?.line,
      span: errSpan,
      trace,
      unhandledEffect,
    };

    if (frames.length > 0) {
      frames[frames.length - 1]!.isFaulting = true;
    }
  }

  let statusHint: AdaptedRawVmState['statusHint'];
  const s = typeof r.status === 'string' ? r.status.toLowerCase() : '';
  if (error || s === 'error') statusHint = 'error';
  else if (s === 'halted' || s === 'done' || s === 'finished' || r.halted === true || r.done === true) {
    statusHint = 'halted';
  } else if (s === 'paused' || s === 'stopped') {
    statusHint = 'paused';
  }

  return {
    step: typeof r.step === 'number' ? r.step : typeof r.stepCount === 'number' ? r.stepCount : 0,
    pc,
    fn,
    file,
    line,
    span,
    frames,
    stack,
    handlers,
    continuations,
    heap,
    heapUsed,
    stdout: typeof r.stdout === 'string' ? r.stdout : '',
    statusHint,
    value: 'value' in r && r.value !== undefined ? adaptValue(r.value) : undefined,
    error,
  };
}

export function adaptEffectEvent(
  raw: unknown,
  eventId: number,
  currentStep: number,
): EffectEventView | null {
  const r = asRecord(raw);
  if (!r) return null;
  const rawKind = String(r.kind ?? r.type ?? '').toLowerCase();
  let kind: EffectEventView['kind'] | null = null;
  if (rawKind === 'perform' || rawKind === 'effect_perform') kind = 'perform';
  else if (rawKind === 'resume' || rawKind === 'effect_resume' || rawKind === 'continuation_resume') kind = 'resume';
  else if (rawKind === 'handler_push' || rawKind === 'push_handler' || rawKind === 'install_handler') kind = 'handler_push';
  else if (rawKind === 'handler_pop' || rawKind === 'pop_handler' || rawKind === 'uninstall_handler') kind = 'handler_pop';
  else if (rawKind === 'unhandled' || rawKind === 'unhandled_effect') kind = 'unhandled';
  if (!kind) return null;

  const searched = Array.isArray(r.searched)
    ? r.searched.filter((x): x is number => typeof x === 'number')
    : Array.isArray(r.searchedHandlerIds)
      ? r.searchedHandlerIds.filter((x): x is number => typeof x === 'number')
      : [];

  let matchedHandler: number | 'host' | null = null;
  const rawFound = r.found ?? r.matchedHandler ?? r.handlerId;
  if (rawFound === 'host') matchedHandler = 'host';
  else if (typeof rawFound === 'number') matchedHandler = rawFound;

  const captured = asRecord(r.captured);
  const rawFrames = Array.isArray(captured?.frames)
    ? captured.frames
    : Array.isArray(r.capturedFrames)
      ? r.capturedFrames
      : Array.isArray(r.reinstalledFrames)
        ? r.reinstalledFrames
        : undefined;

  const capturedFrames: CapturedFrameSummary[] | undefined = rawFrames
    ? rawFrames.map((f) => {
        const fr = asRecord(f) ?? {};
        return {
          fn: String(fr.fn ?? fr.name ?? '<fn>'),
          file: typeof fr.file === 'string' ? fr.file : undefined,
          pc: typeof fr.pc === 'number' ? fr.pc : 0,
          line: typeof fr.line === 'number' ? fr.line : asSpan(fr.span)?.line,
          localsCount:
            typeof fr.localsCount === 'number'
              ? fr.localsCount
              : Array.isArray(fr.locals)
                ? fr.locals.length
                : 0,
        };
      })
    : undefined;

  const capturedStackCount =
    typeof captured?.stackSlots === 'number'
      ? captured.stackSlots
      : Array.isArray(captured?.stackSlots)
        ? captured.stackSlots.length
        : typeof r.capturedStackCount === 'number'
          ? r.capturedStackCount
          : undefined;

  const span = asSpan(r.span);

  return {
    id: eventId,
    step: typeof r.step === 'number' ? r.step : currentStep,
    kind,
    effect: String(r.effect ?? 'Effect'),
    op: typeof r.op === 'string' ? r.op : undefined,
    args: Array.isArray(r.args) ? r.args.map(adaptValue) : undefined,
    resumeValue: 'value' in r && r.value !== undefined ? adaptValue(r.value) : undefined,
    searchedHandlerIds: searched,
    matchedHandler,
    continuationId: typeof r.continuationId === 'number' ? r.continuationId : undefined,
    capturedFrames,
    capturedStackCount,
    resumeCount: typeof r.resumeCount === 'number' ? r.resumeCount : undefined,
    file: typeof r.file === 'string' ? r.file : undefined,
    line: typeof r.line === 'number' ? r.line : span?.line,
    span,
  };
}
