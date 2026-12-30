// FORGE AST -> Bytecode Compiler.
//
// Compiles a set of parsed FORGE modules (plus the implicit prelude) into a `Program`:
// - Topological module ordering with cycle & missing-module diagnostics (E0401 / E0402)
// - Lexical scope resolution + upfront scope-aware capture analysis (cells only for captured
//   `var`s and recursive local `fn`s, preserving value-copy semantics for uncaptured locals
//   under multi-shot continuations)
// - Pattern matching compilation (literals, wildcards, bindings, ADTs, tuples, lists+rest, records, guards)
// - Tail-call emission (`TAIL_CALL`) in tail positions
// - Algebraic effect `perform`, `handle` (clauses + return clause), and `try/catch` lowering
// - Exact per-instruction source spans for disassembly, error stack traces, and debugger stepping

import type { Diagnostic } from '../diagnostics.js';
import { makeDiagnostic } from '../diagnostics.js';
import type { Span } from '../span.js';
import { DUMMY_SPAN } from '../span.js';
import type {
  AssignStmt,
  Binary,
  Block,
  Call,
  EffectDecl,
  Expr,
  Field,
  FnDecl,
  For,
  Handle,
  Ident,
  If,
  InterpString,
  Item,
  Lambda,
  LetStmt,
  ListLit,
  Match,
  Module,
  Node,
  Param,
  Pattern,
  Perform,
  Pipe,
  RecordLit,
  RecordUpdate,
  Stmt,
  Try,
  TupleLit,
  TypeDecl,
  Unary,
  UseDecl,
  While,
} from '../syntax/ast.js';
import { NATIVE_SIGNATURES } from '../stdlib/signatures.js';
import { PRELUDE_FILE } from '../stdlib/prelude.js';
import type {
  Chunk,
  Constant,
  GlobalSlotInfo,
  Instruction,
  Program,
  UpvalueDesc,
} from './bytecode.js';
import { Op } from './bytecode.js';
import type { OptPassRecord } from './optimizer.js';
import { optimizeProgram } from './optimizer.js';

export interface CompileModulesOptions {
  /** Run bytecode optimization passes (default: true). */
  optimize?: boolean;
  /** Record before/after disassembly per optimizer pass (default: true). */
  recordPasses?: boolean;
  /** File name of the implicit prelude module (default: 'prelude.fg'). */
  preludeFile?: string;
}

export interface CompileModulesResult {
  program: Program | null;
  diagnostics: Diagnostic[];
  passes: OptPassRecord[];
}

interface CtorMeta {
  typeName: string;
  tag: string;
  arity: number;
  globalIdx: number;
}

interface RecordMeta {
  typeName: string;
  fields: string[];
}

interface ExportBinding {
  name: string;
  kind: 'fn' | 'let' | 'ctor' | 'module';
  globalIdx: number;
  mutable: boolean;
}

interface ModuleEnv {
  file: string;
  moduleName: string;
  ast: Module;
  moduleGlobalIdx: number;
  initChunkId: number;
  /** Values declared in or imported into this module (current active binding for shadowing). */
  values: Map<string, ExportBinding>;
  /** Top-level items exported by this module (excluding private imports). */
  exports: Map<string, ExportBinding>;
  /** Qualified module aliases (`use geometry` -> geometry's ModuleEnv). */
  qualifiedModules: Map<string, ModuleEnv>;
  /** Constructors visible unqualified in this module. */
  ctors: Map<string, CtorMeta>;
  /** Constructors declared in this module (exported). */
  ownCtors: Map<string, CtorMeta>;
  /** Record types visible unqualified in this module. */
  records: Map<string, RecordMeta>;
  /** Record types declared in this module (exported). */
  ownRecords: Map<string, RecordMeta>;
  /** Effect names declared in this module. */
  ownEffects: Set<string>;
  /** All type names declared in this module. */
  ownTypes: Set<string>;
  /** Pre-allocated global slots for top-level FnDecls (keyed by AST node id). */
  fnGlobals: Map<number, number>;
  /** Pre-allocated global slots for top-level TypeDecl variants (keyed by Variant node id). */
  variantGlobals: Map<number, CtorMeta>;
  /** Pre-allocated first-occurrence slots for top-level LetStmts (used as forward-ref fallback). */
  forwardLets: Map<string, ExportBinding>;
  /** Names whose first top-level LetStmt slot has been initialized. */
  initializedLets: Set<string>;
}

interface LocalVar {
  name: string;
  slot: number;
  depth: number;
  mutable: boolean;
  isCell: boolean;
}

interface ResolvedUpvalue {
  index: number;
  isCell: boolean;
  mutable: boolean;
}

/** Resolve `use a.b` against the set of available file paths. */
export function resolveModulePath(
  fromFile: string,
  segments: readonly string[],
  availableFiles: ReadonlySet<string>,
): string | null {
  const rel = `${segments.join('/')}.fg`;
  const slash = fromFile.lastIndexOf('/');
  if (slash >= 0) {
    const dir = fromFile.slice(0, slash);
    const localCandidate = `${dir}/${rel}`;
    if (availableFiles.has(localCandidate)) return localCandidate;
  }
  if (availableFiles.has(rel)) return rel;
  const dotted = `${segments.join('.')}.fg`;
  if (availableFiles.has(dotted)) return dotted;
  return null;
}

function moduleBaseName(file: string): string {
  const slash = file.lastIndexOf('/');
  const base = slash >= 0 ? file.slice(slash + 1) : file;
  return base.endsWith('.fg') ? base.slice(0, -3) : base;
}

/** Extract all bound variable names from a pattern. */
function collectPatternNames(pat: Pattern, out: Set<string>): void {
  switch (pat.kind) {
    case 'BindPat':
      if (pat.name !== '_') out.add(pat.name);
      return;
    case 'TuplePat':
      for (const el of pat.elements) collectPatternNames(el, out);
      return;
    case 'CtorPat':
      for (const arg of pat.args) collectPatternNames(arg, out);
      return;
    case 'ListPat':
      for (const el of pat.elements) collectPatternNames(el, out);
      if (pat.rest && pat.rest.kind === 'BindPat' && pat.rest.name !== '_') {
        out.add(pat.rest.name);
      }
      return;
    case 'RecordPat':
      for (const f of pat.fields) collectPatternNames(f.pattern, out);
      return;
    default:
      return;
  }
}

/**
 * Scope-aware capture analysis for a function body.
 * Returns the exact set of variable names referenced free inside any nested closure
 * (`Lambda`, nested `FnDecl`, `Handle` body/clauses/returnClause, `Try` body/handler).
 */
function findCapturedNames(bodyNodes: readonly Node[], extraSeedNames?: readonly string[]): Set<string> {
  const captured = new Set<string>(extraSeedNames ?? []);

  function scanFreeInClosure(node: Node, bound: Set<string>): void {
    switch (node.kind) {
      case 'Ident':
        if (!bound.has(node.name)) captured.add(node.name);
        return;
      case 'AssignStmt':
        if (!bound.has(node.target.name)) captured.add(node.target.name);
        scanFreeInClosure(node.value, bound);
        return;
      case 'Block': {
        const inner = new Set(bound);
        // Local fn names are visible throughout the block
        for (const st of node.stmts) {
          if (st.kind === 'FnDecl') inner.add(st.name.name);
        }
        for (const st of node.stmts) {
          if (st.kind === 'LetStmt') {
            scanFreeInClosure(st.value, inner);
            collectPatternNames(st.pattern, inner);
          } else {
            scanFreeInClosure(st, inner);
          }
        }
        if (node.tail) scanFreeInClosure(node.tail, inner);
        return;
      }
      case 'LetStmt':
        scanFreeInClosure(node.value, bound);
        return;
      case 'ExprStmt':
        scanFreeInClosure(node.expr, bound);
        return;
      case 'FnDecl': {
        const inner = new Set(bound);
        inner.add(node.name.name);
        for (const p of node.params) if (p.name.name !== '_') inner.add(p.name.name);
        scanFreeInClosure(node.body, inner);
        return;
      }
      case 'Lambda': {
        const inner = new Set(bound);
        for (const p of node.params) if (p.name.name !== '_') inner.add(p.name.name);
        scanFreeInClosure(node.body, inner);
        return;
      }
      case 'Handle': {
        scanFreeInClosure(node.body, bound);
        for (const cl of node.clauses) {
          const inner = new Set(bound);
          inner.add('resume');
          for (const p of cl.params) if (p.name.name !== '_') inner.add(p.name.name);
          scanFreeInClosure(cl.body, inner);
        }
        if (node.returnClause) {
          const inner = new Set(bound);
          if (node.returnClause.param.name.name !== '_') inner.add(node.returnClause.param.name.name);
          scanFreeInClosure(node.returnClause.body, inner);
        }
        return;
      }
      case 'Try': {
        scanFreeInClosure(node.body, bound);
        const inner = new Set(bound);
        if (node.catchName.name !== '_') inner.add(node.catchName.name);
        scanFreeInClosure(node.handler, inner);
        return;
      }
      case 'Match': {
        scanFreeInClosure(node.scrutinee, bound);
        for (const arm of node.arms) {
          const inner = new Set(bound);
          collectPatternNames(arm.pattern, inner);
          if (arm.guard) scanFreeInClosure(arm.guard, inner);
          scanFreeInClosure(arm.body, inner);
        }
        return;
      }
      case 'For': {
        scanFreeInClosure(node.iterable, bound);
        const inner = new Set(bound);
        collectPatternNames(node.pattern, inner);
        scanFreeInClosure(node.body, inner);
        return;
      }
      case 'While':
        scanFreeInClosure(node.cond, bound);
        scanFreeInClosure(node.body, bound);
        return;
      case 'If':
        scanFreeInClosure(node.cond, bound);
        scanFreeInClosure(node.then, bound);
        if (node.elseBranch) scanFreeInClosure(node.elseBranch, bound);
        return;
      case 'Binary':
        scanFreeInClosure(node.left, bound);
        scanFreeInClosure(node.right, bound);
        return;
      case 'Unary':
        scanFreeInClosure(node.operand, bound);
        return;
      case 'Call':
        scanFreeInClosure(node.callee, bound);
        for (const a of node.args) scanFreeInClosure(a, bound);
        return;
      case 'Pipe':
        scanFreeInClosure(node.value, bound);
        scanFreeInClosure(node.target, bound);
        return;
      case 'Field':
        scanFreeInClosure(node.target, bound);
        return;
      case 'ListLit':
      case 'TupleLit':
        for (const e of node.elements) scanFreeInClosure(e, bound);
        return;
      case 'RecordLit':
        for (const f of node.fields) scanFreeInClosure(f.value, bound);
        return;
      case 'RecordUpdate':
        scanFreeInClosure(node.base, bound);
        for (const f of node.fields) scanFreeInClosure(f.value, bound);
        return;
      case 'InterpString':
        for (const e of node.exprs) scanFreeInClosure(e, bound);
        return;
      case 'Perform':
        for (const a of node.args) scanFreeInClosure(a, bound);
        return;
      default:
        return;
    }
  }

  function walkOuter(node: Node): void {
    switch (node.kind) {
      case 'Lambda': {
        const bound = new Set<string>();
        for (const p of node.params) if (p.name.name !== '_') bound.add(p.name.name);
        scanFreeInClosure(node.body, bound);
        return;
      }
      case 'FnDecl': {
        // Local fn is itself a nested closure; if it references its own name, capture it so it gets a cell!
        const bound = new Set<string>();
        for (const p of node.params) if (p.name.name !== '_') bound.add(p.name.name);
        scanFreeInClosure(node.body, bound);
        return;
      }
      case 'Handle': {
        scanFreeInClosure(node.body, new Set());
        for (const cl of node.clauses) {
          const bound = new Set<string>(['resume']);
          for (const p of cl.params) if (p.name.name !== '_') bound.add(p.name.name);
          scanFreeInClosure(cl.body, bound);
        }
        if (node.returnClause) {
          const bound = new Set<string>();
          if (node.returnClause.param.name.name !== '_') bound.add(node.returnClause.param.name.name);
          scanFreeInClosure(node.returnClause.body, bound);
        }
        return;
      }
      case 'Try': {
        scanFreeInClosure(node.body, new Set());
        const bound = new Set<string>();
        if (node.catchName.name !== '_') bound.add(node.catchName.name);
        scanFreeInClosure(node.handler, bound);
        return;
      }
      case 'Block':
        for (const st of node.stmts) walkOuter(st);
        if (node.tail) walkOuter(node.tail);
        return;
      case 'LetStmt':
        walkOuter(node.value);
        return;
      case 'AssignStmt':
        walkOuter(node.value);
        return;
      case 'ExprStmt':
        walkOuter(node.expr);
        return;
      case 'If':
        walkOuter(node.cond);
        walkOuter(node.then);
        if (node.elseBranch) walkOuter(node.elseBranch);
        return;
      case 'Match':
        walkOuter(node.scrutinee);
        for (const arm of node.arms) {
          if (arm.guard) walkOuter(arm.guard);
          walkOuter(arm.body);
        }
        return;
      case 'While':
        walkOuter(node.cond);
        walkOuter(node.body);
        return;
      case 'For':
        walkOuter(node.iterable);
        walkOuter(node.body);
        return;
      case 'Binary':
        walkOuter(node.left);
        walkOuter(node.right);
        return;
      case 'Unary':
        walkOuter(node.operand);
        return;
      case 'Call':
        walkOuter(node.callee);
        for (const a of node.args) walkOuter(a);
        return;
      case 'Pipe':
        walkOuter(node.value);
        walkOuter(node.target);
        return;
      case 'Field':
        walkOuter(node.target);
        return;
      case 'ListLit':
      case 'TupleLit':
        for (const e of node.elements) walkOuter(e);
        return;
      case 'RecordLit':
        for (const f of node.fields) walkOuter(f.value);
        return;
      case 'RecordUpdate':
        walkOuter(node.base);
        for (const f of node.fields) walkOuter(f.value);
        return;
      case 'InterpString':
        for (const e of node.exprs) walkOuter(e);
        return;
      case 'Perform':
        for (const a of node.args) walkOuter(a);
        return;
      default:
        return;
    }
  }

  for (const n of bodyNodes) walkOuter(n);
  return captured;
}

class ProgramCompiler {
  readonly diagnostics: Diagnostic[] = [];
  readonly chunks: Chunk[] = [];
  readonly globals: GlobalSlotInfo[] = [];
  readonly nativeGlobals = new Map<string, number>();
  readonly moduleEnvs = new Map<string, ModuleEnv>();
  preludeEnv: ModuleEnv | null = null;

  constructor() {
    for (const sig of NATIVE_SIGNATURES) {
      const idx = this.allocGlobal(sig.name, '<native>', 'native');
      this.nativeGlobals.set(sig.name, idx);
    }
  }

  allocGlobal(name: string, module: string, kind: GlobalSlotInfo['kind']): number {
    const index = this.globals.length;
    this.globals.push({ index, name, module, kind });
    return index;
  }

  addChunk(name: string, file: string, span: Span, arity: number): Chunk {
    const id = this.chunks.length;
    const chunk: Chunk = {
      id,
      name,
      file,
      span,
      arity,
      localCount: 0,
      localNames: [],
      upvalues: [],
      code: [],
      constants: [],
      spans: [],
      lines: [],
    };
    this.chunks.push(chunk);
    return chunk;
  }

  error(code: string, message: string, file: string, span: Span, hint?: string): void {
    this.diagnostics.push(
      makeDiagnostic('error', code, message, file, span, hint ? { hint } : {}),
    );
  }
}

class FnCompiler {
  readonly chunk: Chunk;
  readonly locals: LocalVar[] = [];
  scopeDepth = 0;
  private tempCounter = 0;
  private readonly capturedNames: ReadonlySet<string>;

  constructor(
    readonly prog: ProgramCompiler,
    readonly mod: ModuleEnv,
    readonly parent: FnCompiler | null,
    name: string,
    file: string,
    span: Span,
    arity: number,
    capturedNames: ReadonlySet<string>,
  ) {
    this.chunk = prog.addChunk(name, file, span, arity);
    this.capturedNames = capturedNames;
  }

  // ---- Constant pool ----

  addConst(c: Constant): number {
    const cs = this.chunk.constants;
    for (let i = 0; i < cs.length; i++) {
      const e = cs[i]!;
      if (e.kind !== c.kind) continue;
      if (
        (e.kind === 'int' && c.kind === 'int' && e.value === c.value) ||
        (e.kind === 'float' && c.kind === 'float' && Object.is(e.value, c.value)) ||
        (e.kind === 'string' && c.kind === 'string' && e.value === c.value) ||
        (e.kind === 'effectOp' &&
          c.kind === 'effectOp' &&
          e.effect === c.effect &&
          e.op === c.op)
      ) {
        return i;
      }
    }
    cs.push(c);
    return cs.length - 1;
  }

  // ---- Emission & jump patching ----

  emit(op: Op, a: number, b: number, span: Span): number {
    const pc = this.chunk.code.length;
    this.chunk.code.push({ op, a, b });
    this.chunk.spans.push(span);
    this.chunk.lines.push(span.line);
    return pc;
  }

  emitJump(op: Op.JUMP | Op.JUMP_IF_FALSE | Op.JUMP_IF_TRUE, span: Span): number {
    return this.emit(op, -1, 0, span);
  }

  patchJump(jumpPc: number, targetPc = this.chunk.code.length): void {
    this.chunk.code[jumpPc]!.a = targetPc;
  }

  currentPc(): number {
    return this.chunk.code.length;
  }

  // ---- Locals & Upvalues ----

  allocSlot(name: string): number {
    const slot = this.chunk.localCount++;
    this.chunk.localNames.push(name);
    return slot;
  }

  allocTemp(prefix = '$tmp'): number {
    return this.allocSlot(`${prefix}${this.tempCounter++}`);
  }

  declareLocal(name: string, mutable: boolean, forceCell = false): LocalVar {
    const slot = this.allocSlot(name);
    const isCell = forceCell || (mutable && this.capturedNames.has(name));
    const v: LocalVar = { name, slot, depth: this.scopeDepth, mutable, isCell };
    if (name !== '_') {
      this.locals.push(v);
    }
    return v;
  }

  declareParam(name: string): LocalVar {
    return this.declareLocal(name, false, false);
  }

  beginScope(): void {
    this.scopeDepth++;
  }

  endScope(): void {
    const d = this.scopeDepth--;
    while (this.locals.length > 0 && this.locals[this.locals.length - 1]!.depth >= d) {
      this.locals.pop();
    }
  }

  resolveLocal(name: string): LocalVar | null {
    for (let i = this.locals.length - 1; i >= 0; i--) {
      if (this.locals[i]!.name === name) return this.locals[i]!;
    }
    return null;
  }

  resolveUpvalue(name: string): ResolvedUpvalue | null {
    if (!this.parent) return null;

    const parentLocal = this.parent.resolveLocal(name);
    if (parentLocal) {
      const idx = this.addUpvalue({
        isLocal: true,
        index: parentLocal.slot,
        isCell: parentLocal.isCell,
        name,
      });
      return { index: idx, isCell: parentLocal.isCell, mutable: parentLocal.mutable };
    }

    const parentUp = this.parent.resolveUpvalue(name);
    if (parentUp) {
      const idx = this.addUpvalue({
        isLocal: false,
        index: parentUp.index,
        isCell: parentUp.isCell,
        name,
      });
      return { index: idx, isCell: parentUp.isCell, mutable: parentUp.mutable };
    }

    return null;
  }

  private addUpvalue(desc: UpvalueDesc): number {
    const ups = this.chunk.upvalues;
    for (let i = 0; i < ups.length; i++) {
      const u = ups[i]!;
      if (u.isLocal === desc.isLocal && u.index === desc.index) return i;
    }
    ups.push(desc);
    return ups.length - 1;
  }

  resolveGlobal(name: string): ExportBinding | null {
    const localModVal = this.mod.values.get(name);
    if (localModVal) return localModVal;
    if (this.prog.preludeEnv && this.prog.preludeEnv !== this.mod) {
      const prel = this.prog.preludeEnv.exports.get(name);
      if (prel) return prel;
    }
    const nativeIdx = this.prog.nativeGlobals.get(name);
    if (nativeIdx !== undefined) {
      return { name, kind: 'fn', globalIdx: nativeIdx, mutable: false };
    }
    const fwd = this.mod.forwardLets.get(name);
    if (fwd) return fwd;
    return null;
  }

  resolveCtor(qualifier: string | null, name: string): CtorMeta | null {
    if (qualifier !== null) {
      const targetMod = this.mod.qualifiedModules.get(qualifier);
      if (targetMod) return targetMod.ownCtors.get(name) ?? null;
      return null;
    }
    const local = this.mod.ctors.get(name);
    if (local) return local;
    if (this.prog.preludeEnv && this.prog.preludeEnv !== this.mod) {
      return this.prog.preludeEnv.ownCtors.get(name) ?? null;
    }
    return null;
  }

  resolveRecord(qualifier: string | null, typeName: string): RecordMeta | null {
    if (qualifier !== null) {
      const targetMod = this.mod.qualifiedModules.get(qualifier);
      if (targetMod) return targetMod.ownRecords.get(typeName) ?? null;
      return null;
    }
    const local = this.mod.records.get(typeName);
    if (local) return local;
    if (this.prog.preludeEnv && this.prog.preludeEnv !== this.mod) {
      return this.prog.preludeEnv.ownRecords.get(typeName) ?? null;
    }
    return null;
  }

  // ---- Statements ----

  compileStmt(stmt: Stmt, localFnSlots?: Map<number, LocalVar>): void {
    switch (stmt.kind) {
      case 'Error':
        return;
      case 'ExprStmt':
        this.compileExpr(stmt.expr, false);
        this.emit(Op.POP, 0, 0, stmt.span);
        return;
      case 'LetStmt':
        this.compileLetStmt(stmt);
        return;
      case 'AssignStmt':
        this.compileAssignStmt(stmt);
        return;
      case 'FnDecl': {
        const hoisted = localFnSlots?.get(stmt.id);
        this.compileLocalFn(stmt, hoisted);
        return;
      }
    }
  }

  private compileLetStmt(stmt: LetStmt): void {
    // Evaluate RHS before introducing new bindings (allows shadowing like `let x = x + 1`)
    this.compileExpr(stmt.value, false);

    if (stmt.mutable) {
      const name = stmt.pattern.kind === 'BindPat' ? stmt.pattern.name : '_';
      const v = this.declareLocal(name, true);
      if (v.isCell) {
        this.emit(Op.MAKE_CELL, v.slot, 0, stmt.span);
      } else {
        this.emit(Op.SET_LOCAL, v.slot, 0, stmt.span);
      }
      return;
    }

    if (stmt.pattern.kind === 'WildcardPat') {
      this.emit(Op.POP, 0, 0, stmt.span);
      return;
    }
    if (stmt.pattern.kind === 'BindPat') {
      if (stmt.pattern.name === '_') {
        this.emit(Op.POP, 0, 0, stmt.span);
      } else {
        const v = this.declareLocal(stmt.pattern.name, false);
        this.emit(Op.SET_LOCAL, v.slot, 0, stmt.span);
      }
      return;
    }

    // Destructuring pattern
    const tmpSlot = this.allocTemp('$let');
    this.emit(Op.SET_LOCAL, tmpSlot, 0, stmt.span);
    const failJumps: number[] = [];
    this.compilePattern(stmt.pattern, tmpSlot, failJumps, stmt.span);
    if (failJumps.length > 0) {
      const okJump = this.emitJump(Op.JUMP, stmt.span);
      const failPc = this.currentPc();
      for (const j of failJumps) this.patchJump(j, failPc);
      this.emit(Op.MATCH_FAIL, 0, 0, stmt.pattern.span);
      this.patchJump(okJump, this.currentPc());
    }
  }

  private compileAssignStmt(stmt: AssignStmt): void {
    const name = stmt.target.name;
    this.compileExpr(stmt.value, false);

    const local = this.resolveLocal(name);
    if (local) {
      if (local.isCell) {
        this.emit(Op.SET_CELL, local.slot, 0, stmt.span);
      } else {
        this.emit(Op.SET_LOCAL, local.slot, 0, stmt.span);
      }
      return;
    }

    const up = this.resolveUpvalue(name);
    if (up) {
      if (!up.isCell) {
        this.prog.error(
          'E0405',
          `cannot assign to immutable captured variable '${name}'`,
          this.mod.file,
          stmt.target.span,
        );
        this.emit(Op.POP, 0, 0, stmt.span);
        return;
      }
      this.emit(Op.SET_UPVALUE_CELL, up.index, 0, stmt.span);
      return;
    }

    const glob = this.resolveGlobal(name);
    if (glob) {
      this.emit(Op.SET_GLOBAL, glob.globalIdx, 0, stmt.span);
      return;
    }

    this.prog.error('E0406', `undefined variable '${name}' in assignment`, this.mod.file, stmt.target.span);
    this.emit(Op.POP, 0, 0, stmt.span);
  }

  private compileLocalFn(decl: FnDecl, hoisted?: LocalVar): void {
    const fnName = decl.name.name;
    const targetVar = hoisted ?? this.declareLocal(fnName, false, this.capturedNames.has(fnName));
    if (!hoisted && targetVar.isCell) {
      this.emit(Op.UNIT, 0, 0, decl.span);
      this.emit(Op.MAKE_CELL, targetVar.slot, 0, decl.span);
    }

    const childChunkId = this.compileFunctionBody(fnName, decl.params, decl.body, decl.span);
    this.emit(Op.MAKE_CLOSURE, childChunkId, 0, decl.span);
    if (targetVar.isCell) {
      this.emit(Op.SET_CELL, targetVar.slot, 0, decl.span);
    } else {
      this.emit(Op.SET_LOCAL, targetVar.slot, 0, decl.span);
    }
  }

  compileFunctionBody(
    name: string,
    params: readonly Param[],
    body: Expr,
    span: Span,
    extraParamName?: string,
    inTailBody = true,
  ): number {
    const captured = findCapturedNames([body]);
    const arity = params.length + (extraParamName ? 1 : 0);
    const child = new FnCompiler(
      this.prog,
      this.mod,
      this,
      name,
      this.mod.file,
      span,
      arity,
      captured,
    );

    // Reserve parameter slots in exact call argument order
    if (extraParamName) {
      // Reserve params first, then implicit `resume` as last positional arg,
      // but allow a user param to shadow `resume` if named identically.
      const paramSlots: { name: string; slot: number }[] = [];
      for (const p of params) {
        paramSlots.push({ name: p.name.name, slot: child.allocSlot(p.name.name) });
      }
      const resumeSlot = child.allocSlot(extraParamName);
      child.locals.push({
        name: extraParamName,
        slot: resumeSlot,
        depth: 0,
        mutable: false,
        isCell: false,
      });
      for (const ps of paramSlots) {
        if (ps.name !== '_') {
          child.locals.push({
            name: ps.name,
            slot: ps.slot,
            depth: 0,
            mutable: false,
            isCell: false,
          });
        }
      }
    } else {
      for (const p of params) {
        child.declareParam(p.name.name);
      }
    }

    child.compileExpr(body, inTailBody);
    child.emit(Op.RETURN, 0, 0, body.span);
    return child.chunk.id;
  }

  // ---- Expressions ----

  compileExpr(expr: Expr, inTail: boolean): void {
    switch (expr.kind) {
      case 'Error':
        this.emit(Op.UNIT, 0, 0, expr.span);
        return;

      case 'IntLit': {
        if (!Number.isSafeInteger(expr.value)) {
          this.prog.error(
            'E0403',
            `integer literal '${expr.raw}' exceeds safe Int range ±(2^53 - 1)`,
            this.mod.file,
            expr.span,
          );
          this.emit(Op.CONST, this.addConst({ kind: 'int', value: 0 }), 0, expr.span);
          return;
        }
        const idx = this.addConst({ kind: 'int', value: expr.value === 0 ? 0 : expr.value });
        this.emit(Op.CONST, idx, 0, expr.span);
        return;
      }

      case 'FloatLit': {
        const idx = this.addConst({ kind: 'float', value: expr.value });
        this.emit(Op.CONST, idx, 0, expr.span);
        return;
      }

      case 'StringLit': {
        const idx = this.addConst({ kind: 'string', value: expr.value });
        this.emit(Op.CONST, idx, 0, expr.span);
        return;
      }

      case 'BoolLit':
        this.emit(expr.value ? Op.TRUE : Op.FALSE, 0, 0, expr.span);
        return;

      case 'UnitLit':
        this.emit(Op.UNIT, 0, 0, expr.span);
        return;

      case 'InterpString':
        this.compileInterpString(expr);
        return;

      case 'Ident':
        this.compileIdent(expr);
        return;

      case 'ListLit':
        this.compileListLit(expr);
        return;

      case 'TupleLit':
        this.compileTupleLit(expr);
        return;

      case 'RecordLit':
        this.compileRecordLit(expr);
        return;

      case 'RecordUpdate':
        this.compileRecordUpdate(expr);
        return;

      case 'Field':
        this.compileField(expr);
        return;

      case 'Call':
        this.compileCall(expr, inTail);
        return;

      case 'Pipe':
        this.compilePipe(expr, inTail);
        return;

      case 'Unary':
        this.compileUnary(expr);
        return;

      case 'Binary':
        this.compileBinary(expr);
        return;

      case 'If':
        this.compileIf(expr, inTail);
        return;

      case 'Match':
        this.compileMatch(expr, inTail);
        return;

      case 'Block':
        this.compileBlock(expr, inTail);
        return;

      case 'Lambda':
        this.compileLambda(expr);
        return;

      case 'Perform':
        this.compilePerform(expr);
        return;

      case 'Handle':
        this.compileHandle(expr);
        return;

      case 'Try':
        this.compileTry(expr);
        return;

      case 'While':
        this.compileWhile(expr);
        return;

      case 'For':
        this.compileFor(expr);
        return;

      default: {
        const never: never = expr;
        void never;
      }
    }
  }

  private compileInterpString(expr: InterpString): void {
    let parts = 0;
    for (let i = 0; i < expr.exprs.length; i++) {
      const lit = expr.strings[i]!;
      if (lit.length > 0) {
        this.emit(Op.CONST, this.addConst({ kind: 'string', value: lit }), 0, expr.span);
        parts++;
      }
      this.compileExpr(expr.exprs[i]!, false);
      this.emit(Op.TO_STRING, 0, 0, expr.exprs[i]!.span);
      parts++;
    }
    const tail = expr.strings[expr.strings.length - 1]!;
    if (tail.length > 0 || parts === 0) {
      this.emit(Op.CONST, this.addConst({ kind: 'string', value: tail }), 0, expr.span);
      parts++;
    }
    if (parts > 1) {
      this.emit(Op.STR_CONCAT, parts, 0, expr.span);
    }
  }

  private compileIdent(expr: Ident): void {
    const name = expr.name;
    const local = this.resolveLocal(name);
    if (local) {
      this.emit(local.isCell ? Op.GET_CELL : Op.GET_LOCAL, local.slot, 0, expr.span);
      return;
    }

    const up = this.resolveUpvalue(name);
    if (up) {
      this.emit(up.isCell ? Op.GET_UPVALUE_CELL : Op.GET_UPVALUE, up.index, 0, expr.span);
      return;
    }

    const glob = this.resolveGlobal(name);
    if (glob) {
      this.emit(Op.GET_GLOBAL, glob.globalIdx, 0, expr.span);
      return;
    }

    this.prog.error('E0406', `undefined identifier '${name}'`, this.mod.file, expr.span);
    this.emit(Op.UNIT, 0, 0, expr.span);
  }

  private compileListLit(expr: ListLit): void {
    for (const el of expr.elements) this.compileExpr(el, false);
    this.emit(Op.MAKE_LIST, expr.elements.length, 0, expr.span);
  }

  private compileTupleLit(expr: TupleLit): void {
    for (const el of expr.elements) this.compileExpr(el, false);
    this.emit(Op.MAKE_TUPLE, expr.elements.length, 0, expr.span);
  }

  private compileRecordLit(expr: RecordLit): void {
    const qualifier = expr.qualifier ? expr.qualifier.name : null;
    const meta = this.resolveRecord(qualifier, expr.typeName.name);
    const typeName = meta ? meta.typeName : expr.typeName.name;
    const targetOrder = meta ? meta.fields : expr.fields.map((f) => f.name.name);

    const sameOrder =
      expr.fields.length === targetOrder.length &&
      expr.fields.every((f, i) => f.name.name === targetOrder[i]);

    if (sameOrder) {
      for (const f of expr.fields) this.compileExpr(f.value, false);
    } else {
      // Evaluate in exact source order into temps, then push in canonical field order
      const byName = new Map<string, number>();
      for (const f of expr.fields) {
        this.compileExpr(f.value, false);
        const slot = this.allocTemp('$fld');
        this.emit(Op.SET_LOCAL, slot, 0, f.span);
        byName.set(f.name.name, slot);
      }
      for (const fname of targetOrder) {
        const slot = byName.get(fname);
        if (slot !== undefined) {
          this.emit(Op.GET_LOCAL, slot, 0, expr.span);
        } else {
          this.emit(Op.UNIT, 0, 0, expr.span);
        }
      }
    }

    const descIdx = this.addConst({ kind: 'recordDesc', typeName, fields: [...targetOrder] });
    this.emit(Op.MAKE_RECORD, descIdx, 0, expr.span);
  }

  private compileRecordUpdate(expr: RecordUpdate): void {
    this.compileExpr(expr.base, false);
    const fieldNames: string[] = [];
    for (const f of expr.fields) {
      this.compileExpr(f.value, false);
      fieldNames.push(f.name.name);
    }
    const idx = this.addConst({ kind: 'fields', fields: fieldNames });
    this.emit(Op.UPDATE_RECORD, idx, 0, expr.span);
  }

  private compileField(expr: Field): void {
    this.compileExpr(expr.target, false);
    const idx = this.addConst({ kind: 'string', value: expr.name.name });
    this.emit(Op.GET_FIELD, idx, 0, expr.span);
  }

  private compileCall(expr: Call, inTail: boolean): void {
    // Direct constructor fast path when calling an unshadowed ADT constructor with exact arity
    if (
      expr.callee.kind === 'Ident' &&
      !this.resolveLocal(expr.callee.name) &&
      !this.resolveUpvalue(expr.callee.name)
    ) {
      const ctor = this.resolveCtor(null, expr.callee.name);
      if (ctor && ctor.arity === expr.args.length) {
        for (const a of expr.args) this.compileExpr(a, false);
        const idx = this.addConst({ kind: 'adtDesc', typeName: ctor.typeName, tag: ctor.tag });
        this.emit(Op.MAKE_ADT, idx, ctor.arity, expr.span);
        return;
      }
    }

    this.compileExpr(expr.callee, false);
    for (const a of expr.args) this.compileExpr(a, false);
    this.emit(inTail ? Op.TAIL_CALL : Op.CALL, expr.args.length, 0, expr.span);
  }

  private compilePipe(expr: Pipe, inTail: boolean): void {
    // Evaluate LHS `value` first (left-to-right pipeline evaluation order)
    this.compileExpr(expr.value, false);
    const valSlot = this.allocTemp('$pipe');
    this.emit(Op.SET_LOCAL, valSlot, 0, expr.value.span);

    if (expr.target.kind === 'Call') {
      this.compileExpr(expr.target.callee, false);
      this.emit(Op.GET_LOCAL, valSlot, 0, expr.value.span);
      for (const a of expr.target.args) this.compileExpr(a, false);
      this.emit(inTail ? Op.TAIL_CALL : Op.CALL, expr.target.args.length + 1, 0, expr.span);
    } else {
      this.compileExpr(expr.target, false);
      this.emit(Op.GET_LOCAL, valSlot, 0, expr.value.span);
      this.emit(inTail ? Op.TAIL_CALL : Op.CALL, 1, 0, expr.span);
    }
  }

  private compileUnary(expr: Unary): void {
    this.compileExpr(expr.operand, false);
    this.emit(expr.op === '-' ? Op.NEG : Op.NOT, 0, 0, expr.span);
  }

  private compileBinary(expr: Binary): void {
    if (expr.op === '&&') {
      this.compileExpr(expr.left, false);
      this.emit(Op.DUP, 0, 0, expr.span);
      const shortJump = this.emitJump(Op.JUMP_IF_FALSE, expr.span);
      this.emit(Op.POP, 0, 0, expr.span);
      this.compileExpr(expr.right, false);
      this.patchJump(shortJump);
      return;
    }
    if (expr.op === '||') {
      this.compileExpr(expr.left, false);
      this.emit(Op.DUP, 0, 0, expr.span);
      const shortJump = this.emitJump(Op.JUMP_IF_TRUE, expr.span);
      this.emit(Op.POP, 0, 0, expr.span);
      this.compileExpr(expr.right, false);
      this.patchJump(shortJump);
      return;
    }

    this.compileExpr(expr.left, false);
    this.compileExpr(expr.right, false);
    switch (expr.op) {
      case '+':
        this.emit(Op.ADD, 0, 0, expr.span);
        return;
      case '-':
        this.emit(Op.SUB, 0, 0, expr.span);
        return;
      case '*':
        this.emit(Op.MUL, 0, 0, expr.span);
        return;
      case '/':
        this.emit(Op.DIV, 0, 0, expr.span);
        return;
      case '%':
        this.emit(Op.MOD, 0, 0, expr.span);
        return;
      case '++':
        this.emit(Op.CONCAT, 0, 0, expr.span);
        return;
      case '==':
        this.emit(Op.EQ, 0, 0, expr.span);
        return;
      case '!=':
        this.emit(Op.NEQ, 0, 0, expr.span);
        return;
      case '<':
        this.emit(Op.LT, 0, 0, expr.span);
        return;
      case '<=':
        this.emit(Op.LE, 0, 0, expr.span);
        return;
      case '>':
        this.emit(Op.GT, 0, 0, expr.span);
        return;
      case '>=':
        this.emit(Op.GE, 0, 0, expr.span);
        return;
    }
  }

  private compileIf(expr: If, inTail: boolean): void {
    this.compileExpr(expr.cond, false);
    const elseJump = this.emitJump(Op.JUMP_IF_FALSE, expr.span);
    this.compileBlock(expr.then, inTail);
    const endJump = this.emitJump(Op.JUMP, expr.span);
    this.patchJump(elseJump);
    if (expr.elseBranch) {
      if (expr.elseBranch.kind === 'If') {
        this.compileIf(expr.elseBranch, inTail);
      } else {
        this.compileBlock(expr.elseBranch, inTail);
      }
    } else {
      this.emit(Op.UNIT, 0, 0, expr.span);
    }
    this.patchJump(endJump);
  }

  private compileBlock(block: Block, inTail: boolean): void {
    this.beginScope();

    // Hoist local FnDecl cells so local recursive & mutually recursive functions resolve cleanly
    const hoistedFns = new Map<number, LocalVar>();
    for (const st of block.stmts) {
      if (st.kind === 'FnDecl') {
        const fname = st.name.name;
        const isCell = this.capturedNames.has(fname);
        if (isCell) {
          const lv = this.declareLocal(fname, false, true);
          this.emit(Op.UNIT, 0, 0, st.span);
          this.emit(Op.MAKE_CELL, lv.slot, 0, st.span);
          hoistedFns.set(st.id, lv);
        }
      }
    }

    for (const st of block.stmts) {
      this.compileStmt(st, hoistedFns);
    }

    if (block.tail) {
      this.compileExpr(block.tail, inTail);
    } else {
      this.emit(Op.UNIT, 0, 0, block.span);
    }
    this.endScope();
  }

  private compileLambda(expr: Lambda): void {
    const name = `<lambda@${expr.span.line}:${expr.span.col}>`;
    const chunkId = this.compileFunctionBody(name, expr.params, expr.body, expr.span);
    this.emit(Op.MAKE_CLOSURE, chunkId, 0, expr.span);
  }

  private compilePerform(expr: Perform): void {
    for (const a of expr.args) this.compileExpr(a, false);
    const idx = this.addConst({
      kind: 'effectOp',
      effect: expr.effect.name,
      op: expr.op.name,
    });
    this.emit(Op.PERFORM, idx, expr.args.length, expr.span);
  }

  private compileHandle(expr: Handle): void {
    // 1. Body thunk (0-arg closure)
    const bodyChunkId = this.compileFunctionBody(
      `<handle@${expr.span.line}:${expr.span.col}>`,
      [],
      expr.body,
      expr.body.span,
      undefined,
      false,
    );
    this.emit(Op.MAKE_CLOSURE, bodyChunkId, 0, expr.span);

    // 2. Handler clause closures (params + implicit `resume`)
    const ops: { effect: string; op: string }[] = [];
    for (const cl of expr.clauses) {
      ops.push({ effect: cl.effect.name, op: cl.op.name });
      const clChunkId = this.compileFunctionBody(
        `<handler:${cl.effect.name}.${cl.op.name}@${cl.span.line}:${cl.span.col}>`,
        cl.params,
        cl.body,
        cl.span,
        'resume',
        true,
      );
      this.emit(Op.MAKE_CLOSURE, clChunkId, 0, cl.span);
    }

    // 3. Optional return clause closure (1 arg)
    const hasReturn = expr.returnClause !== null;
    if (expr.returnClause) {
      const rc = expr.returnClause;
      const rcChunkId = this.compileFunctionBody(
        `<return@${rc.span.line}:${rc.span.col}>`,
        [rc.param],
        rc.body,
        rc.span,
        undefined,
        true,
      );
      this.emit(Op.MAKE_CLOSURE, rcChunkId, 0, rc.span);
    } else {
      this.emit(Op.UNIT, 0, 0, expr.span);
    }

    const descIdx = this.addConst({ kind: 'handlerDesc', ops, hasReturn });
    this.emit(Op.PUSH_HANDLER, descIdx, 0, expr.span);
  }

  private compileTry(expr: Try): void {
    // Lower `try { body } catch msg => handler` to `handle body { Fail.fail(msg) => handler }`
    const bodyChunkId = this.compileFunctionBody(
      `<try@${expr.span.line}:${expr.span.col}>`,
      [],
      expr.body,
      expr.body.span,
      undefined,
      false,
    );
    this.emit(Op.MAKE_CLOSURE, bodyChunkId, 0, expr.span);

    const catchParam: Param = {
      kind: 'Param',
      id: -1,
      span: expr.catchName.span,
      name: expr.catchName,
      type: null,
    };
    const handlerChunkId = this.compileFunctionBody(
      `<catch@${expr.span.line}:${expr.span.col}>`,
      [catchParam],
      expr.handler,
      expr.handler.span,
      '$resume',
      true,
    );
    this.emit(Op.MAKE_CLOSURE, handlerChunkId, 0, expr.handler.span);

    this.emit(Op.UNIT, 0, 0, expr.span);
    const descIdx = this.addConst({
      kind: 'handlerDesc',
      ops: [{ effect: 'Fail', op: 'fail' }],
      hasReturn: false,
    });
    this.emit(Op.PUSH_HANDLER, descIdx, 0, expr.span);
  }

  private compileWhile(expr: While): void {
    const loopStart = this.currentPc();
    this.compileExpr(expr.cond, false);
    const exitJump = this.emitJump(Op.JUMP_IF_FALSE, expr.span);
    this.compileBlock(expr.body, false);
    this.emit(Op.POP, 0, 0, expr.body.span);
    this.emit(Op.JUMP, loopStart, 0, expr.span);
    this.patchJump(exitJump);
    this.emit(Op.UNIT, 0, 0, expr.span);
  }

  private compileFor(expr: For): void {
    this.beginScope();
    this.compileExpr(expr.iterable, false);
    const listSlot = this.allocTemp('$for_list');
    this.emit(Op.SET_LOCAL, listSlot, 0, expr.iterable.span);

    const idxSlot = this.allocTemp('$for_idx');
    this.emit(Op.CONST, this.addConst({ kind: 'int', value: 0 }), 0, expr.span);
    this.emit(Op.SET_LOCAL, idxSlot, 0, expr.span);

    const lenSlot = this.allocTemp('$for_len');
    this.emit(Op.GET_LOCAL, listSlot, 0, expr.span);
    this.emit(Op.LIST_LEN, 0, 0, expr.span);
    this.emit(Op.SET_LOCAL, lenSlot, 0, expr.span);

    const elemSlot = this.allocTemp('$for_elem');
    const loopStart = this.currentPc();
    this.emit(Op.GET_LOCAL, idxSlot, 0, expr.span);
    this.emit(Op.GET_LOCAL, lenSlot, 0, expr.span);
    this.emit(Op.LT, 0, 0, expr.span);
    const exitJump = this.emitJump(Op.JUMP_IF_FALSE, expr.span);

    this.emit(Op.GET_LOCAL, listSlot, 0, expr.span);
    this.emit(Op.GET_LOCAL, idxSlot, 0, expr.span);
    this.emit(Op.LIST_GET, 0, 0, expr.span);
    this.emit(Op.SET_LOCAL, elemSlot, 0, expr.span);

    this.beginScope();
    const failJumps: number[] = [];
    this.compilePattern(expr.pattern, elemSlot, failJumps, expr.pattern.span);
    if (failJumps.length > 0) {
      const okJump = this.emitJump(Op.JUMP, expr.pattern.span);
      const failPc = this.currentPc();
      for (const j of failJumps) this.patchJump(j, failPc);
      this.emit(Op.MATCH_FAIL, 0, 0, expr.pattern.span);
      this.patchJump(okJump);
    }

    this.compileBlock(expr.body, false);
    this.emit(Op.POP, 0, 0, expr.body.span);
    this.endScope();

    this.emit(Op.GET_LOCAL, idxSlot, 0, expr.span);
    this.emit(Op.CONST, this.addConst({ kind: 'int', value: 1 }), 0, expr.span);
    this.emit(Op.ADD, 0, 0, expr.span);
    this.emit(Op.SET_LOCAL, idxSlot, 0, expr.span);
    this.emit(Op.JUMP, loopStart, 0, expr.span);

    this.patchJump(exitJump);
    this.endScope();
    this.emit(Op.UNIT, 0, 0, expr.span);
  }

  // ---- Pattern Matching ----

  private compileMatch(expr: Match, inTail: boolean): void {
    this.compileExpr(expr.scrutinee, false);
    const scrutSlot = this.allocTemp('$match');
    this.emit(Op.SET_LOCAL, scrutSlot, 0, expr.scrutinee.span);

    const endJumps: number[] = [];
    let guaranteedExhaustive = false;

    for (const arm of expr.arms) {
      this.beginScope();
      const failJumps: number[] = [];
      this.compilePattern(arm.pattern, scrutSlot, failJumps, arm.pattern.span);

      if (arm.guard) {
        this.compileExpr(arm.guard, false);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, arm.guard.span));
      }

      this.compileExpr(arm.body, inTail);
      endJumps.push(this.emitJump(Op.JUMP, arm.body.span));

      this.endScope();

      const nextArmPc = this.currentPc();
      for (const j of failJumps) this.patchJump(j, nextArmPc);

      if (failJumps.length === 0) {
        guaranteedExhaustive = true;
        break;
      }
    }

    if (!guaranteedExhaustive) {
      this.emit(Op.MATCH_FAIL, 0, 0, expr.span);
    }

    const endPc = this.currentPc();
    for (const j of endJumps) this.patchJump(j, endPc);
  }

  /**
   * Compile pattern tests and bindings against value stored in `valSlot`.
   * Stack invariant: net stack effect is ALWAYS 0 on both success and failure branches!
   */
  private compilePattern(pat: Pattern, valSlot: number, failJumps: number[], span: Span): void {
    switch (pat.kind) {
      case 'Error':
      case 'WildcardPat':
        return;

      case 'BindPat': {
        if (pat.name === '_') return;
        const lv = this.declareLocal(pat.name, false);
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.emit(Op.SET_LOCAL, lv.slot, 0, pat.span);
        return;
      }

      case 'LitPat': {
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.compileExpr(pat.value, false);
        this.emit(Op.EQ, 0, 0, pat.span);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, pat.span));
        return;
      }

      case 'CtorPat': {
        const qualifier = pat.qualifier ? pat.qualifier.name : null;
        const meta = this.resolveCtor(qualifier, pat.name.name);
        const patConst = this.addConst({
          kind: 'adtPattern',
          typeName: meta ? meta.typeName : null,
          tag: pat.name.name,
        });
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.emit(Op.IS_ADT, patConst, pat.args.length, pat.span);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, pat.span));

        for (let i = 0; i < pat.args.length; i++) {
          const argPat = pat.args[i]!;
          if (argPat.kind === 'WildcardPat') continue;
          const subSlot = this.allocTemp('$adt');
          this.emit(Op.GET_LOCAL, valSlot, 0, argPat.span);
          this.emit(Op.ADT_GET, i, 0, argPat.span);
          this.emit(Op.SET_LOCAL, subSlot, 0, argPat.span);
          this.compilePattern(argPat, subSlot, failJumps, argPat.span);
        }
        return;
      }

      case 'TuplePat': {
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.emit(Op.IS_TUPLE, pat.elements.length, 0, pat.span);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, pat.span));

        for (let i = 0; i < pat.elements.length; i++) {
          const elPat = pat.elements[i]!;
          if (elPat.kind === 'WildcardPat') continue;
          const subSlot = this.allocTemp('$tup');
          this.emit(Op.GET_LOCAL, valSlot, 0, elPat.span);
          this.emit(Op.TUPLE_GET, i, 0, elPat.span);
          this.emit(Op.SET_LOCAL, subSlot, 0, elPat.span);
          this.compilePattern(elPat, subSlot, failJumps, elPat.span);
        }
        return;
      }

      case 'ListPat': {
        const exact = pat.rest === null ? 1 : 0;
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.emit(Op.IS_LIST_LEN, pat.elements.length, exact, pat.span);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, pat.span));

        for (let i = 0; i < pat.elements.length; i++) {
          const elPat = pat.elements[i]!;
          if (elPat.kind === 'WildcardPat') continue;
          const subSlot = this.allocTemp('$lst');
          this.emit(Op.GET_LOCAL, valSlot, 0, elPat.span);
          this.emit(Op.CONST, this.addConst({ kind: 'int', value: i }), 0, elPat.span);
          this.emit(Op.LIST_GET, 0, 0, elPat.span);
          this.emit(Op.SET_LOCAL, subSlot, 0, elPat.span);
          this.compilePattern(elPat, subSlot, failJumps, elPat.span);
        }

        if (pat.rest && pat.rest.kind === 'BindPat' && pat.rest.name !== '_') {
          const restVar = this.declareLocal(pat.rest.name, false);
          this.emit(Op.GET_LOCAL, valSlot, 0, pat.rest.span);
          this.emit(
            Op.CONST,
            this.addConst({ kind: 'int', value: pat.elements.length }),
            0,
            pat.rest.span,
          );
          this.emit(Op.LIST_SLICE, 0, 0, pat.rest.span);
          this.emit(Op.SET_LOCAL, restVar.slot, 0, pat.rest.span);
        }
        return;
      }

      case 'RecordPat': {
        const qualifier = pat.qualifier ? pat.qualifier.name : null;
        const meta = this.resolveRecord(qualifier, pat.typeName.name);
        const typeName = meta ? meta.typeName : pat.typeName.name;
        const nameConst = this.addConst({ kind: 'string', value: typeName });
        this.emit(Op.GET_LOCAL, valSlot, 0, pat.span);
        this.emit(Op.IS_RECORD, nameConst, 0, pat.span);
        failJumps.push(this.emitJump(Op.JUMP_IF_FALSE, pat.span));

        for (const fp of pat.fields) {
          if (fp.pattern.kind === 'WildcardPat') continue;
          const subSlot = this.allocTemp('$rec');
          const fConst = this.addConst({ kind: 'string', value: fp.name.name });
          this.emit(Op.GET_LOCAL, valSlot, 0, fp.span);
          this.emit(Op.GET_FIELD, fConst, 0, fp.span);
          this.emit(Op.SET_LOCAL, subSlot, 0, fp.span);
          this.compilePattern(fp.pattern, subSlot, failJumps, fp.span);
        }
        return;
      }

      default: {
        const never: never = pat;
        void never;
        void span;
      }
    }
  }

  compileDestructureFromSlot(pat: Pattern, valSlot: number, span: Span): void {
    const failJumps: number[] = [];
    this.compilePattern(pat, valSlot, failJumps, span);
    if (failJumps.length > 0) {
      const okJump = this.emitJump(Op.JUMP, span);
      const failPc = this.currentPc();
      for (const j of failJumps) this.patchJump(j, failPc);
      this.emit(Op.MATCH_FAIL, 0, 0, pat.span);
      this.patchJump(okJump, this.currentPc());
    }
  }
}

/**
 * Compile parsed FORGE modules into an executable (and optionally optimized) bytecode `Program`.
 */
export function compileModules(
  modules: readonly Module[],
  entryFile: string,
  opts: CompileModulesOptions = {},
): CompileModulesResult {
  const preludeFile = opts.preludeFile ?? PRELUDE_FILE;
  const prog = new ProgramCompiler();

  const byFile = new Map<string, Module>();
  for (const m of modules) byFile.set(m.file, m);
  const availableFiles = new Set<string>(byFile.keys());

  const entryAst = byFile.get(entryFile);
  if (!entryAst) {
    prog.error('E0402', `entry file '${entryFile}' not found`, entryFile, DUMMY_SPAN);
    return { program: null, diagnostics: prog.diagnostics, passes: [] };
  }

  // 1. Topological sort of imported modules starting at `entryFile`
  const orderedFiles: string[] = [];
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];

  const visit = (file: string) => {
    state.set(file, 'visiting');
    stack.push(file);
    const mod = byFile.get(file)!;
    for (const item of mod.items) {
      if (item.kind !== 'UseDecl') continue;
      const segs = item.path.map((p) => p.name);
      const target = resolveModulePath(file, segs, availableFiles);
      if (!target) {
        prog.error(
          'E0402',
          `module '${segs.join('.')}' not found (expected '${segs.join('/')}.fg')`,
          file,
          item.span,
        );
        continue;
      }
      const st = state.get(target);
      if (st === 'visiting') {
        const cycleIdx = stack.indexOf(target);
        const cycle = [...stack.slice(cycleIdx), target].join(' -> ');
        prog.error('E0401', `cyclic module import detected: ${cycle}`, file, item.span);
        continue;
      }
      if (st !== 'visited') {
        visit(target);
      }
    }
    stack.pop();
    state.set(file, 'visited');
    orderedFiles.push(file);
  };

  const preludeAst = byFile.get(preludeFile);
  if (preludeAst && preludeFile !== entryFile) {
    orderedFiles.push(preludeFile);
    state.set(preludeFile, 'visited');
  }
  visit(entryFile);

  if (prog.diagnostics.length > 0) {
    return { program: null, diagnostics: prog.diagnostics, passes: [] };
  }

  // 2. Create ModuleEnvs and pre-declare top-level types, constructors, functions, and forward lets
  for (const file of orderedFiles) {
    const ast = byFile.get(file)!;
    const modName = moduleBaseName(file);
    const moduleGlobalIdx = prog.allocGlobal(`<module:${file}>`, file, 'module');
    const env: ModuleEnv = {
      file,
      moduleName: modName,
      ast,
      moduleGlobalIdx,
      initChunkId: -1,
      values: new Map(),
      exports: new Map(),
      qualifiedModules: new Map(),
      ctors: new Map(),
      ownCtors: new Map(),
      records: new Map(),
      ownRecords: new Map(),
      ownEffects: new Set(),
      ownTypes: new Set(),
      fnGlobals: new Map(),
      variantGlobals: new Map(),
      forwardLets: new Map(),
      initializedLets: new Set(),
    };
    prog.moduleEnvs.set(file, env);
    if (file === preludeFile) prog.preludeEnv = env;

    // Pre-register imports (dependencies are already registered because of topological order!)
    for (const item of ast.items) {
      if (item.kind !== 'UseDecl') continue;
      registerUseDecl(prog, env, item, availableFiles);
    }

    // Pre-register top-level TypeDecls, EffectDecls, FnDecls, and forward LetStmt slots
    for (const item of ast.items) {
      if (item.kind === 'TypeDecl') {
        registerTypeDecl(prog, env, item);
      } else if (item.kind === 'EffectDecl') {
        registerEffectDecl(env, item);
      } else if (item.kind === 'FnDecl') {
        const gIdx = prog.allocGlobal(`${modName}.${item.name.name}`, file, 'fn');
        const binding: ExportBinding = {
          name: item.name.name,
          kind: 'fn',
          globalIdx: gIdx,
          mutable: false,
        };
        env.values.set(item.name.name, binding);
        env.exports.set(item.name.name, binding);
        env.fnGlobals.set(item.id, gIdx);
      } else if (item.kind === 'LetStmt') {
        const names = new Set<string>();
        collectPatternNames(item.pattern, names);
        for (const nm of names) {
          if (!env.forwardLets.has(nm)) {
            const gIdx = prog.allocGlobal(`${modName}.${nm}`, file, 'let');
            env.forwardLets.set(nm, {
              name: nm,
              kind: 'let',
              globalIdx: gIdx,
              mutable: item.mutable,
            });
          }
        }
      }
    }

    // Compile module init chunk
    compileModuleInit(prog, env, file === entryFile);
  }

  if (prog.diagnostics.length > 0) {
    return { program: null, diagnostics: prog.diagnostics, passes: [] };
  }

  // 3. Build `<bootstrap>` chunk that initializes prelude + deps, then runs entry module
  const entryEnv = prog.moduleEnvs.get(entryFile)!;
  const bootChunk = prog.addChunk('<bootstrap>', '<bootstrap>', DUMMY_SPAN, 0);
  const emitBoot = (op: Op, a: number, b: number) => {
    bootChunk.code.push({ op, a, b });
    bootChunk.spans.push(DUMMY_SPAN);
    bootChunk.lines.push(1);
  };

  for (const file of orderedFiles) {
    const env = prog.moduleEnvs.get(file)!;
    if (file === entryFile) continue;
    emitBoot(Op.MAKE_CLOSURE, env.initChunkId, 0);
    emitBoot(Op.CALL, 0, 0);
    emitBoot(Op.POP, 0, 0);
  }
  emitBoot(Op.MAKE_CLOSURE, entryEnv.initChunkId, 0);
  emitBoot(Op.CALL, 0, 0);
  emitBoot(Op.RETURN, 0, 0);

  const rawProgram: Program = {
    entryFile,
    entryChunkId: bootChunk.id,
    chunks: prog.chunks,
    globals: prog.globals,
  };

  const optResult = optimizeProgram(rawProgram, {
    enabled: opts.optimize ?? true,
    recordPasses: opts.recordPasses ?? true,
  });

  return {
    program: optResult.program,
    diagnostics: prog.diagnostics,
    passes: optResult.passes,
  };
}

function registerUseDecl(
  prog: ProgramCompiler,
  env: ModuleEnv,
  decl: UseDecl,
  availableFiles: ReadonlySet<string>,
): void {
  const segs = decl.path.map((p) => p.name);
  const targetFile = resolveModulePath(env.file, segs, availableFiles);
  if (!targetFile) return;
  const targetEnv = prog.moduleEnvs.get(targetFile);
  if (!targetEnv) return;

  if (decl.imports === null) {
    const alias = segs[segs.length - 1]!;
    env.qualifiedModules.set(alias, targetEnv);
    env.values.set(alias, {
      name: alias,
      kind: 'module',
      globalIdx: targetEnv.moduleGlobalIdx,
      mutable: false,
    });
  } else {
    for (const imp of decl.imports) {
      const name = imp.name;
      let found = false;
      const val = targetEnv.exports.get(name);
      if (val) {
        env.values.set(name, val);
        found = true;
      }
      const ctor = targetEnv.ownCtors.get(name);
      if (ctor) {
        env.ctors.set(name, ctor);
        found = true;
      }
      const rec = targetEnv.ownRecords.get(name);
      if (rec) {
        env.records.set(name, rec);
        found = true;
      }
      if (targetEnv.ownEffects.has(name) || targetEnv.ownTypes.has(name)) {
        found = true;
      }
      if (!found) {
        prog.error(
          'E0404',
          `module '${segs.join('.')}' has no export named '${name}'`,
          env.file,
          imp.span,
        );
      }
    }
  }
}

function registerTypeDecl(prog: ProgramCompiler, env: ModuleEnv, decl: TypeDecl): void {
  const typeName = decl.name.name;
  env.ownTypes.add(typeName);
  if (decl.def.kind === 'VariantsDef') {
    for (const v of decl.def.variants) {
      const gIdx = prog.allocGlobal(`${env.moduleName}.${v.name.name}`, env.file, 'ctor');
      const meta: CtorMeta = {
        typeName,
        tag: v.name.name,
        arity: v.fields.length,
        globalIdx: gIdx,
      };
      env.ctors.set(v.name.name, meta);
      env.ownCtors.set(v.name.name, meta);
      env.variantGlobals.set(v.id, meta);
      const binding: ExportBinding = {
        name: v.name.name,
        kind: 'ctor',
        globalIdx: gIdx,
        mutable: false,
      };
      env.values.set(v.name.name, binding);
      env.exports.set(v.name.name, binding);
    }
  } else if (decl.def.kind === 'RecordDef') {
    const meta: RecordMeta = {
      typeName,
      fields: decl.def.fields.map((f) => f.name.name),
    };
    env.records.set(typeName, meta);
    env.ownRecords.set(typeName, meta);
  }
}

function registerEffectDecl(env: ModuleEnv, decl: EffectDecl): void {
  env.ownEffects.add(decl.name.name);
}

function compileModuleInit(prog: ProgramCompiler, env: ModuleEnv, isEntry: boolean): void {
  const captured = findCapturedNames(env.ast.items);
  const fn = new FnCompiler(
    prog,
    env,
    null,
    `<module:${env.file}>`,
    env.file,
    env.ast.span,
    0,
    captured,
  );
  env.initChunkId = fn.chunk.id;

  // 1. Initialize constructors first so any top-level expression or function can use them
  for (const item of env.ast.items) {
    if (item.kind === 'TypeDecl' && item.def.kind === 'VariantsDef') {
      for (const v of item.def.variants) {
        const meta = env.variantGlobals.get(v.id)!;
        const cIdx = fn.addConst({
          kind: 'ctor',
          typeName: meta.typeName,
          tag: meta.tag,
          arity: meta.arity,
        });
        fn.emit(Op.MAKE_CTOR, cIdx, 0, v.span);
        fn.emit(Op.SET_GLOBAL, meta.globalIdx, 0, v.span);
      }
    }
  }

  // 2. Emit placeholder MAKE_CLOSURE + SET_GLOBAL for all top-level functions at module start
  //    so top-level statements can call functions declared later, while compiling each function's
  //    body at its source position so top-level `let` shadowing is respected accurately.
  const fnPatchPc = new Map<number, number>();
  for (const item of env.ast.items) {
    if (item.kind === 'FnDecl') {
      const gIdx = env.fnGlobals.get(item.id)!;
      const pc = fn.emit(Op.MAKE_CLOSURE, 0, 0, item.span);
      fn.emit(Op.SET_GLOBAL, gIdx, 0, item.span);
      fnPatchPc.set(item.id, pc);
    }
  }

  // 3. Process top-level items in source order
  const items = env.ast.items;
  let lastExprIndex = -1;
  if (isEntry && items.length > 0) {
    const last = items[items.length - 1]!;
    if (last.kind === 'ExprStmt') {
      lastExprIndex = items.length - 1;
    }
  }

  let hasReturnValue = false;
  let retSlot = -1;

  for (let i = 0; i < items.length; i++) {
    const item: Item = items[i]!;
    switch (item.kind) {
      case 'TypeDecl':
      case 'EffectDecl':
      case 'UseDecl':
      case 'Error':
        break;
      case 'FnDecl': {
        const chunkId = fn.compileFunctionBody(item.name.name, item.params, item.body, item.span);
        const pc = fnPatchPc.get(item.id)!;
        fn.chunk.code[pc]!.a = chunkId;
        break;
      }
      case 'ExprStmt':
        if (i === lastExprIndex) {
          fn.compileExpr(item.expr, false);
          retSlot = fn.allocTemp('$result');
          fn.emit(Op.SET_LOCAL, retSlot, 0, item.span);
          hasReturnValue = true;
        } else {
          fn.compileExpr(item.expr, false);
          fn.emit(Op.POP, 0, 0, item.span);
        }
        break;
      case 'LetStmt':
        compileTopLevelLet(prog, env, fn, item);
        break;
      case 'AssignStmt':
        fn.compileStmt(item);
        break;
    }
  }

  // 4. Construct module namespace export object
  const exportList = [...env.exports.values()].map((b) => ({
    name: b.name,
    globalIdx: b.globalIdx,
  }));
  const modDescIdx = fn.addConst({
    kind: 'moduleDesc',
    name: env.moduleName,
    exports: exportList,
  });
  fn.emit(Op.MAKE_MODULE, modDescIdx, 0, env.ast.span);
  fn.emit(Op.SET_GLOBAL, env.moduleGlobalIdx, 0, env.ast.span);

  // 5. Return entry module value (or Unit)
  if (hasReturnValue) {
    fn.emit(Op.GET_LOCAL, retSlot, 0, env.ast.span);
  } else {
    fn.emit(Op.UNIT, 0, 0, env.ast.span);
  }
  fn.emit(Op.RETURN, 0, 0, env.ast.span);
}

function allocTopLevelLetBinding(
  prog: ProgramCompiler,
  env: ModuleEnv,
  name: string,
  mutable: boolean,
): ExportBinding {
  const fwd = env.forwardLets.get(name);
  if (fwd && !env.initializedLets.has(name)) {
    env.initializedLets.add(name);
    return { ...fwd, mutable };
  }
  const gIdx = prog.allocGlobal(`${env.moduleName}.${name}`, env.file, 'let');
  return { name, kind: 'let', globalIdx: gIdx, mutable };
}

function compileTopLevelLet(
  prog: ProgramCompiler,
  env: ModuleEnv,
  fn: FnCompiler,
  stmt: LetStmt,
): void {
  // Evaluate RHS before registering new global bindings (supports top-level shadowing!)
  fn.compileExpr(stmt.value, false);

  if (stmt.pattern.kind === 'WildcardPat') {
    fn.emit(Op.POP, 0, 0, stmt.span);
    return;
  }

  if (stmt.pattern.kind === 'BindPat') {
    const name = stmt.pattern.name;
    if (name === '_') {
      fn.emit(Op.POP, 0, 0, stmt.span);
      return;
    }
    const binding = allocTopLevelLetBinding(prog, env, name, stmt.mutable);
    fn.emit(Op.SET_GLOBAL, binding.globalIdx, 0, stmt.span);
    env.values.set(name, binding);
    env.exports.set(name, binding);
    return;
  }

  // Top-level destructuring let: bind locals via pattern, then copy each to a global slot
  fn.beginScope();
  const tmpSlot = fn.allocTemp('$toplet');
  fn.emit(Op.SET_LOCAL, tmpSlot, 0, stmt.span);

  const names = new Set<string>();
  collectPatternNames(stmt.pattern, names);

  fn.compileDestructureFromSlot(stmt.pattern, tmpSlot, stmt.span);
  for (const name of names) {
    const binding = allocTopLevelLetBinding(prog, env, name, stmt.mutable);
    const lv = fn.resolveLocal(name);
    if (lv) {
      fn.emit(Op.GET_LOCAL, lv.slot, 0, stmt.span);
      fn.emit(Op.SET_GLOBAL, binding.globalIdx, 0, stmt.span);
    }
    env.values.set(name, binding);
    env.exports.set(name, binding);
  }
  fn.endScope();
}
