// Hindley-Milner unification engine, substitution table, constraint solver,
// generalization/instantiation, and real-time inference trace recorder.

import type { Diagnostic, DiagnosticLabel } from '../diagnostics.js';
import { makeDiagnostic } from '../diagnostics.js';
import type { Span } from '../span.js';
import {
  T_ERROR,
  T_INT,
  T_NEVER,
  alphaName,
  describeConstraint,
  formatScheme,
  formatType,
  sortConstraints,
  substGen,
  tFn,
  tGen,
  tList,
  tMap,
  tNominal,
  tRigid,
  tTuple,
  tVar,
} from './types.js';
import type {
  ConstraintKind,
  QuantifiedVar,
  Scheme,
  Type,
  TypeDef,
  TypeDefId,
  TypeVarId,
} from './types.js';

export type InferenceStepKind =
  | 'unify'
  | 'instantiate'
  | 'generalize'
  | 'bind'
  | 'default'
  | 'error';

/** A single real inference step recorded during type checking (JSON-serialisable). */
export interface InferenceStep {
  id: number;
  kind: InferenceStepKind;
  file: string;
  nodeId: number;
  span?: Span;
  left?: string;
  right?: string;
  before?: string;
  after?: string;
  subst?: Record<string, string>;
  note: string;
}

export interface UnifyOrigin {
  file: string;
  nodeId: number;
  span: Span;
  /** Phrase appended to error messages, e.g. "in argument 2 of `add`" or "in `if` condition". */
  context?: string;
  /** Optional secondary labels (e.g. pointing at the `then` branch or declaration). */
  labels?: DiagnosticLabel[];
  /** Optional hint override. */
  hint?: string;
}

export interface TraceLocation {
  file: string;
  nodeId: number;
  span?: Span;
}

export interface TypeContextOptions {
  recordTrace?: boolean;
  maxTraceSteps?: number;
}

export class TypeContext {
  private nextVarId = 0;
  private nextGenId = 0;
  private nextDefId = 0;
  private nextStepId = 1;

  /** Substitution map: TypeVarId -> bound Type. */
  readonly subst = new Map<TypeVarId, Type>();
  /** Constraints attached to unification vars (`Var`) and rigid type params (`Rigid`). */
  readonly constraints = new Map<TypeVarId, Set<ConstraintKind>>();
  /** Mutable levels for TVars, updated during binding to enforce level-based generalization. */
  private readonly levels = new Map<TypeVarId, number>();
  /** All registered nominal type definitions (ADTs and records), needed for structural Eq checks. */
  readonly typeDefs = new Map<TypeDefId, TypeDef>();

  readonly diagnostics: Diagnostic[] = [];
  readonly trace: InferenceStep[] = [];

  private readonly recordTrace: boolean;
  private readonly maxTraceSteps: number;

  /** Active substitution delta map during a top-level unify call. */
  private activeSubstDelta: Record<string, string> | null = null;

  constructor(opts: TypeContextOptions = {}) {
    this.recordTrace = opts.recordTrace ?? true;
    this.maxTraceSteps = opts.maxTraceSteps ?? 10_000;
  }

  allocDefId(): TypeDefId {
    return this.nextDefId++;
  }

  registerTypeDef(def: TypeDef): void {
    this.typeDefs.set(def.id, def);
  }

  freshVar(level: number, hint?: string): Type & { kind: 'Var' } {
    const id = this.nextVarId++;
    this.levels.set(id, level);
    return tVar(id, level, hint) as Type & { kind: 'Var' };
  }

  freshRigid(name: string): Type & { kind: 'Rigid' } {
    const id = this.nextVarId++;
    return tRigid(id, name) as Type & { kind: 'Rigid' };
  }

  freshGenId(): number {
    return this.nextGenId++;
  }

  getLevel(id: TypeVarId): number {
    return this.levels.get(id) ?? 0;
  }

  getConstraints(id: TypeVarId): ConstraintKind[] {
    const s = this.constraints.get(id);
    return s ? sortConstraints(s) : [];
  }

  /** Follow substitution links for top-level type head (with path compression). */
  prune(t: Type): Type {
    if (t.kind !== 'Var') return t;
    const bound = this.subst.get(t.id);
    if (!bound) return t;
    const root = this.prune(bound);
    if (root !== bound) {
      this.subst.set(t.id, root);
    }
    return root;
  }

  /** Deeply apply the current substitution to a type. */
  apply(t: Type): Type {
    const p = this.prune(t);
    switch (p.kind) {
      case 'Prim':
      case 'Var':
      case 'Gen':
      case 'Rigid':
      case 'Error':
        return p;
      case 'List':
        return tList(this.apply(p.elem));
      case 'Map':
        return tMap(this.apply(p.key), this.apply(p.value));
      case 'Tuple':
        return tTuple(p.elements.map((e) => this.apply(e)));
      case 'Fn':
        return tFn(
          p.params.map((param) => this.apply(param)),
          this.apply(p.ret),
        );
      case 'Nominal':
        return tNominal(
          p.defId,
          p.name,
          p.module,
          p.args.map((a) => this.apply(a)),
        );
    }
  }

  /** Format a type after applying the current substitution. */
  format(t: Type, rawVars = false): string {
    return formatType(this.apply(t), {
      rawVars,
      constraintsForVar: (id) => this.getConstraints(id),
    });
  }

  /** Format two types sharing the same normalized variable naming map so error messages align. */
  formatPair(a: Type, b: Type): [string, string] {
    const varNames = new Map<TypeVarId, string>();
    const opts = {
      varNames,
      constraintsForVar: (id: TypeVarId) => this.getConstraints(id),
    };
    return [formatType(this.apply(a), opts), formatType(this.apply(b), opts)];
  }

  // ---------------------------------------------------------------- trace helpers

  pushTrace(step: Omit<InferenceStep, 'id'>): void {
    if (!this.recordTrace || this.trace.length >= this.maxTraceSteps) return;
    const entry: InferenceStep = { id: this.nextStepId++, ...step };
    if (entry.subst && Object.keys(entry.subst).length === 0) {
      delete entry.subst;
    }
    this.trace.push(entry);
  }

  recordBind(name: string, type: Type | Scheme, loc: TraceLocation): void {
    if (!this.recordTrace) return;
    const after =
      'vars' in type
        ? formatScheme({ vars: type.vars, body: this.apply(type.body) })
        : this.format(type);
    this.pushTrace({
      kind: 'bind',
      file: loc.file,
      nodeId: loc.nodeId,
      span: loc.span,
      after,
      note: `bind \`${name}\` : ${after}`,
    });
  }

  // ---------------------------------------------------------------- occurs check & level adjustment

  occursIn(varId: TypeVarId, t: Type): boolean {
    const p = this.prune(t);
    switch (p.kind) {
      case 'Var':
        return p.id === varId;
      case 'Prim':
      case 'Gen':
      case 'Rigid':
      case 'Error':
        return false;
      case 'List':
        return this.occursIn(varId, p.elem);
      case 'Map':
        return this.occursIn(varId, p.key) || this.occursIn(varId, p.value);
      case 'Tuple':
        return p.elements.some((e) => this.occursIn(varId, e));
      case 'Fn':
        return p.params.some((x) => this.occursIn(varId, x)) || this.occursIn(varId, p.ret);
      case 'Nominal':
        return p.args.some((a) => this.occursIn(varId, a));
    }
  }

  /** Ensure every unbound TVar inside `t` has level <= `maxLevel` so outer bindings never generalize prematurely. */
  private adjustLevels(t: Type, maxLevel: number): void {
    const p = this.prune(t);
    switch (p.kind) {
      case 'Var': {
        const cur = this.getLevel(p.id);
        if (cur > maxLevel) {
          this.levels.set(p.id, maxLevel);
        }
        return;
      }
      case 'Prim':
      case 'Gen':
      case 'Rigid':
      case 'Error':
        return;
      case 'List':
        this.adjustLevels(p.elem, maxLevel);
        return;
      case 'Map':
        this.adjustLevels(p.key, maxLevel);
        this.adjustLevels(p.value, maxLevel);
        return;
      case 'Tuple':
        for (const e of p.elements) this.adjustLevels(e, maxLevel);
        return;
      case 'Fn':
        for (const param of p.params) this.adjustLevels(param, maxLevel);
        this.adjustLevels(p.ret, maxLevel);
        return;
      case 'Nominal':
        for (const a of p.args) this.adjustLevels(a, maxLevel);
        return;
    }
  }

  // ---------------------------------------------------------------- constraints

  addConstraint(t: Type, constraint: ConstraintKind, origin: UnifyOrigin): boolean {
    return this.checkConstraint(t, constraint, origin, new Set());
  }

  private checkConstraint(
    t: Type,
    constraint: ConstraintKind,
    origin: UnifyOrigin,
    visitedEq: Set<string>,
  ): boolean {
    const p = this.prune(t);
    if (p.kind === 'Error') return true;
    if (p.kind === 'Prim' && p.name === 'Never') return true;

    if (p.kind === 'Var' || p.kind === 'Rigid') {
      let set = this.constraints.get(p.id);
      if (!set) {
        set = new Set();
        this.constraints.set(p.id, set);
      }
      set.add(constraint);
      return true;
    }

    if (p.kind === 'Gen') return true;

    switch (constraint) {
      case 'Num':
        if (p.kind === 'Prim' && (p.name === 'Int' || p.name === 'Float')) return true;
        this.emitConstraintError(p, constraint, origin);
        return false;

      case 'Ord':
        if (p.kind === 'Prim' && (p.name === 'Int' || p.name === 'Float' || p.name === 'String')) {
          return true;
        }
        this.emitConstraintError(p, constraint, origin);
        return false;

      case 'Concat':
        if ((p.kind === 'Prim' && p.name === 'String') || p.kind === 'List') return true;
        this.emitConstraintError(p, constraint, origin);
        return false;

      case 'MapKey':
        if (p.kind === 'Prim' && (p.name === 'Int' || p.name === 'String' || p.name === 'Bool')) {
          return true;
        }
        this.emitConstraintError(p, constraint, origin);
        return false;

      case 'Eq':
        return this.checkEq(p, origin, visitedEq);
    }
  }

  private checkEq(p: Type, origin: UnifyOrigin, visited: Set<string>): boolean {
    switch (p.kind) {
      case 'Prim':
      case 'Error':
      case 'Gen':
        return true;
      case 'Var':
      case 'Rigid': {
        let set = this.constraints.get(p.id);
        if (!set) {
          set = new Set();
          this.constraints.set(p.id, set);
        }
        set.add('Eq');
        return true;
      }
      case 'Fn':
        this.emitConstraintError(p, 'Eq', origin);
        return false;
      case 'List':
        return this.checkConstraint(p.elem, 'Eq', origin, visited);
      case 'Map':
        return (
          this.checkConstraint(p.key, 'Eq', origin, visited) &&
          this.checkConstraint(p.value, 'Eq', origin, visited)
        );
      case 'Tuple': {
        let ok = true;
        for (const e of p.elements) {
          if (!this.checkConstraint(e, 'Eq', origin, visited)) ok = false;
        }
        return ok;
      }
      case 'Nominal': {
        const key = `${p.defId}:${this.format(p, true)}`;
        if (visited.has(key) || visited.size > 32) return true;
        visited.add(key);
        const def = this.typeDefs.get(p.defId);
        if (!def) return true;
        const mapping = new Map<number, Type>();
        for (let i = 0; i < def.typeParams.length && i < p.args.length; i++) {
          mapping.set(def.typeParams[i]!.id, p.args[i]!);
        }
        let ok = true;
        if (def.kind === 'Record') {
          for (const f of def.fields) {
            const ft = substGen(f.type, mapping);
            if (!this.checkConstraint(ft, 'Eq', origin, visited)) ok = false;
          }
        } else {
          for (const v of def.variants) {
            for (const ftRaw of v.fields) {
              const ft = substGen(ftRaw, mapping);
              if (!this.checkConstraint(ft, 'Eq', origin, visited)) ok = false;
            }
          }
        }
        return ok;
      }
    }
  }

  private emitConstraintError(actual: Type, constraint: ConstraintKind, origin: UnifyOrigin): void {
    const actualStr = this.format(actual);
    const ctxSuffix = origin.context ? ` ${origin.context}` : '';
    let message: string;
    let hint = origin.hint;

    if (constraint === 'Eq' && actual.kind === 'Fn') {
      message = `cannot compare function type \`${actualStr}\` for equality${ctxSuffix}`;
      hint ??= 'structural equality (`==`, `!=`) is only defined on non-function values';
    } else if (constraint === 'MapKey') {
      message = `type \`${actualStr}\` cannot be used as a Map key${ctxSuffix}`;
      hint ??= 'Map keys must be `Int`, `String`, or `Bool`';
    } else {
      message = `type \`${actualStr}\` is not ${describeConstraint(constraint)}${ctxSuffix}`;
    }

    this.diagnostics.push(
      makeDiagnostic('error', 'E0304', message, origin.file, origin.span, {
        labels: origin.labels,
        hint,
      }),
    );
    this.pushTrace({
      kind: 'error',
      file: origin.file,
      nodeId: origin.nodeId,
      span: origin.span,
      left: constraint,
      right: actualStr,
      note: message,
    });
  }

  // ---------------------------------------------------------------- unification

  /**
   * Unify `expected` with `actual`. Records real inference trace steps and emits
   * clear human diagnostics on mismatch or occurs-check failure.
   */
  unify(expected: Type, actual: Type, origin: UnifyOrigin): boolean {
    const beforeLeft = this.recordTrace ? this.format(expected, true) : '';
    const beforeRight = this.recordTrace ? this.format(actual, true) : '';

    const prevDelta = this.activeSubstDelta;
    const delta: Record<string, string> = {};
    this.activeSubstDelta = delta;

    let ok: boolean;
    try {
      ok = this.unifyInner(expected, actual, expected, actual, origin);
    } finally {
      this.activeSubstDelta = prevDelta;
    }

    if (ok && this.recordTrace) {
      const hasChanges = Object.keys(delta).length > 0;
      if (hasChanges || beforeLeft !== beforeRight) {
        const after = this.format(expected, true);
        if (after !== '<error>') {
          this.pushTrace({
            kind: 'unify',
            file: origin.file,
            nodeId: origin.nodeId,
            span: origin.span,
            left: beforeLeft,
            right: beforeRight,
            after,
            subst: hasChanges ? delta : undefined,
            note: origin.context ? `unify ${origin.context}` : `unify ${beforeLeft} ~ ${beforeRight}`,
          });
        }
      }
    }
    return ok;
  }

  private unifyInner(
    expected: Type,
    actual: Type,
    outerExpected: Type,
    outerActual: Type,
    origin: UnifyOrigin,
  ): boolean {
    const a = this.prune(expected);
    const b = this.prune(actual);

    // Error absorption: never cascade errors or poison valid type vars with TError.
    if (a.kind === 'Error' || b.kind === 'Error') return true;
    // Bottom type `Never` unifies silently with anything without poisoning valid type vars.
    if ((a.kind === 'Prim' && a.name === 'Never') || (b.kind === 'Prim' && b.name === 'Never')) {
      return true;
    }

    if (a.kind === 'Var') {
      return this.bindVar(a, b, origin);
    }
    if (b.kind === 'Var') {
      return this.bindVar(b, a, origin);
    }

    if (a.kind === 'Prim' && b.kind === 'Prim') {
      if (a.name === b.name) return true;
      this.emitMismatch(a, b, outerExpected, outerActual, origin);
      return false;
    }

    if (a.kind === 'Rigid' && b.kind === 'Rigid') {
      if (a.id === b.id) return true;
      this.emitMismatch(a, b, outerExpected, outerActual, origin);
      return false;
    }

    if (a.kind === 'Gen' && b.kind === 'Gen') {
      if (a.id === b.id) return true;
      this.emitMismatch(a, b, outerExpected, outerActual, origin);
      return false;
    }

    if (a.kind === 'List' && b.kind === 'List') {
      return this.unifyInner(a.elem, b.elem, outerExpected, outerActual, origin);
    }

    if (a.kind === 'Map' && b.kind === 'Map') {
      const kOk = this.unifyInner(a.key, b.key, outerExpected, outerActual, origin);
      const vOk = this.unifyInner(a.value, b.value, outerExpected, outerActual, origin);
      return kOk && vOk;
    }

    if (a.kind === 'Tuple' && b.kind === 'Tuple') {
      if (a.elements.length !== b.elements.length) {
        const [es, as] = this.formatPair(a, b);
        const ctxSuffix = origin.context ? ` ${origin.context}` : '';
        const msg = `expected ${a.elements.length}-tuple \`${es}\` but found ${b.elements.length}-tuple \`${as}\`${ctxSuffix}`;
        this.emitDiagnosticAndTrace('E0301', msg, es, as, origin);
        return false;
      }
      let ok = true;
      for (let i = 0; i < a.elements.length; i++) {
        if (!this.unifyInner(a.elements[i]!, b.elements[i]!, outerExpected, outerActual, origin)) {
          ok = false;
        }
      }
      return ok;
    }

    if (a.kind === 'Fn' && b.kind === 'Fn') {
      if (a.params.length !== b.params.length) {
        const [es, as] = this.formatPair(a, b);
        const ctxSuffix = origin.context ? ` ${origin.context}` : '';
        const p1 = a.params.length === 1 ? 'parameter' : 'parameters';
        const p2 = b.params.length === 1 ? 'parameter' : 'parameters';
        const msg = `expected function with ${a.params.length} ${p1} (\`${es}\`) but found function with ${b.params.length} ${p2} (\`${as}\`)${ctxSuffix}`;
        this.emitDiagnosticAndTrace('E0301', msg, es, as, origin);
        return false;
      }
      let ok = true;
      for (let i = 0; i < a.params.length; i++) {
        if (!this.unifyInner(a.params[i]!, b.params[i]!, outerExpected, outerActual, origin)) {
          ok = false;
        }
      }
      if (!this.unifyInner(a.ret, b.ret, outerExpected, outerActual, origin)) {
        ok = false;
      }
      return ok;
    }

    if (a.kind === 'Nominal' && b.kind === 'Nominal') {
      if (a.defId !== b.defId) {
        this.emitMismatch(a, b, outerExpected, outerActual, origin);
        return false;
      }
      if (a.args.length !== b.args.length) {
        this.emitMismatch(a, b, outerExpected, outerActual, origin);
        return false;
      }
      let ok = true;
      for (let i = 0; i < a.args.length; i++) {
        if (!this.unifyInner(a.args[i]!, b.args[i]!, outerExpected, outerActual, origin)) {
          ok = false;
        }
      }
      return ok;
    }

    this.emitMismatch(a, b, outerExpected, outerActual, origin);
    return false;
  }

  private bindVar(v: Type & { kind: 'Var' }, target: Type, origin: UnifyOrigin): boolean {
    if (target.kind === 'Var' && target.id === v.id) return true;

    if (this.occursIn(v.id, target)) {
      const [vs, ts] = this.formatPair(v, target);
      const ctxSuffix = origin.context ? ` ${origin.context}` : '';
      const msg = `infinite type: cannot unify \`${vs}\` with \`${ts}\`${ctxSuffix}`;
      this.emitDiagnosticAndTrace(
        'E0302',
        msg,
        vs,
        ts,
        origin,
        'a type cannot contain itself directly without wrapping in a `type` declaration',
      );
      return false;
    }

    const vLevel = this.getLevel(v.id);
    this.adjustLevels(target, vLevel);

    this.subst.set(v.id, target);
    if (this.activeSubstDelta) {
      this.activeSubstDelta[`?t${v.id}`] = this.format(target, true);
    }

    // Propagate any constraints attached to `v` onto `target`.
    const cs = this.constraints.get(v.id);
    if (cs && cs.size > 0) {
      this.constraints.delete(v.id);
      let ok = true;
      for (const c of sortConstraints(cs)) {
        if (!this.checkConstraint(target, c, origin, new Set())) {
          ok = false;
        }
      }
      return ok;
    }
    return true;
  }

  private emitMismatch(
    expected: Type,
    actual: Type,
    outerExpected: Type,
    outerActual: Type,
    origin: UnifyOrigin,
  ): void {
    const [expStr, actStr] = this.formatPair(expected, actual);
    const ctxSuffix = origin.context ? ` ${origin.context}` : '';
    const msg = `expected ${expStr} but found ${actStr}${ctxSuffix}`;

    const notes: string[] = [];
    const [outerExpStr, outerActStr] = this.formatPair(outerExpected, outerActual);
    if (outerExpStr !== expStr || outerActStr !== actStr) {
      notes.push(`while unifying expected \`${outerExpStr}\` with \`${outerActStr}\``);
    }

    let hint = origin.hint;
    if (
      !hint &&
      expected.kind === 'Prim' &&
      actual.kind === 'Prim' &&
      ((expected.name === 'Int' && actual.name === 'Float') ||
        (expected.name === 'Float' && actual.name === 'Int'))
    ) {
      hint =
        'FORGE does not implicitly convert between `Int` and `Float`; use `to_float()` or `floor()`/`round()`';
    } else if (
      !hint &&
      expected.kind === 'Nominal' &&
      actual.kind === 'Nominal' &&
      expected.name === actual.name &&
      expected.module !== actual.module
    ) {
      notes.push(
        `\`${expected.name}\` from \`${expected.module}\` and \`${actual.name}\` from \`${actual.module}\` are distinct nominal types`,
      );
    }

    this.diagnostics.push(
      makeDiagnostic('error', 'E0301', msg, origin.file, origin.span, {
        labels: origin.labels,
        notes: notes.length ? notes : undefined,
        hint,
      }),
    );
    this.pushTrace({
      kind: 'error',
      file: origin.file,
      nodeId: origin.nodeId,
      span: origin.span,
      left: expStr,
      right: actStr,
      note: msg,
    });
  }

  private emitDiagnosticAndTrace(
    code: string,
    msg: string,
    left: string,
    right: string,
    origin: UnifyOrigin,
    defaultHint?: string,
  ): void {
    this.diagnostics.push(
      makeDiagnostic('error', code, msg, origin.file, origin.span, {
        labels: origin.labels,
        hint: origin.hint ?? defaultHint,
      }),
    );
    this.pushTrace({
      kind: 'error',
      file: origin.file,
      nodeId: origin.nodeId,
      span: origin.span,
      left,
      right,
      note: msg,
    });
  }

  // ---------------------------------------------------------------- generalization & instantiation

  /**
   * Generalize `type` at `outerLevel`: any unbound `TVar` with `level > outerLevel`,
   * plus any `TRigid` whose id is in `rigidIds`, becomes a quantified `TGen` in the resulting `Scheme`.
   */
  generalize(
    type: Type,
    outerLevel: number,
    rigidIds: ReadonlySet<TypeVarId> = new Set(),
    loc?: TraceLocation,
    name?: string,
  ): Scheme {
    const applied = this.apply(type);
    const before = this.recordTrace && loc ? this.format(applied, true) : '';

    const quantMap = new Map<TypeVarId, { genId: number; name: string; constraints: ConstraintKind[] }>();
    const usedNames = new Set<string>();

    // First collect explicit rigid names so generated names don't collide with them.
    const collectUsedNames = (t: Type): void => {
      switch (t.kind) {
        case 'Rigid':
          if (rigidIds.has(t.id)) usedNames.add(t.name);
          return;
        case 'Gen':
          usedNames.add(t.name);
          return;
        case 'List':
          collectUsedNames(t.elem);
          return;
        case 'Map':
          collectUsedNames(t.key);
          collectUsedNames(t.value);
          return;
        case 'Tuple':
          for (const e of t.elements) collectUsedNames(e);
          return;
        case 'Fn':
          for (const p of t.params) collectUsedNames(p);
          collectUsedNames(t.ret);
          return;
        case 'Nominal':
          for (const a of t.args) collectUsedNames(a);
          return;
        default:
          return;
      }
    };
    collectUsedNames(applied);

    let alphaIdx = 0;
    const nextAlpha = (): string => {
      while (true) {
        const cand = alphaName(alphaIdx++);
        if (!usedNames.has(cand)) {
          usedNames.add(cand);
          return cand;
        }
      }
    };

    const vars: QuantifiedVar[] = [];

    const rewrite = (t: Type): Type => {
      switch (t.kind) {
        case 'Prim':
        case 'Gen':
        case 'Error':
          return t;
        case 'Var': {
          const lvl = this.getLevel(t.id);
          if (lvl <= outerLevel) return t;
          let entry = quantMap.get(t.id);
          if (!entry) {
            const genId = this.freshGenId();
            const qName = nextAlpha();
            const cs = this.getConstraints(t.id);
            entry = { genId, name: qName, constraints: cs };
            quantMap.set(t.id, entry);
            vars.push({ id: genId, name: qName, constraints: cs });
          }
          return tGen(entry.genId, entry.name);
        }
        case 'Rigid': {
          if (!rigidIds.has(t.id)) return t;
          let entry = quantMap.get(t.id);
          if (!entry) {
            const genId = this.freshGenId();
            const cs = this.getConstraints(t.id);
            entry = { genId, name: t.name, constraints: cs };
            quantMap.set(t.id, entry);
            vars.push({ id: genId, name: t.name, constraints: cs });
          }
          return tGen(entry.genId, entry.name);
        }
        case 'List':
          return tList(rewrite(t.elem));
        case 'Map':
          return tMap(rewrite(t.key), rewrite(t.value));
        case 'Tuple':
          return tTuple(t.elements.map(rewrite));
        case 'Fn':
          return tFn(t.params.map(rewrite), rewrite(t.ret));
        case 'Nominal':
          return tNominal(t.defId, t.name, t.module, t.args.map(rewrite));
      }
    };

    const body = rewrite(applied);
    const scheme: Scheme = { vars, body };

    if (this.recordTrace && loc && vars.length > 0) {
      const after = formatScheme(scheme);
      this.pushTrace({
        kind: 'generalize',
        file: loc.file,
        nodeId: loc.nodeId,
        span: loc.span,
        before,
        after,
        note: name ? `generalize \`${name}\` to ${after}` : `generalize to ${after}`,
      });
    }

    return scheme;
  }

  /**
   * Instantiate a polymorphic `Scheme` with fresh unification variables at `level`.
   */
  instantiate(scheme: Scheme, level: number, loc?: TraceLocation, name?: string): Type {
    if (scheme.vars.length === 0) {
      return this.apply(scheme.body);
    }

    const mapping = new Map<number, Type>();
    const substLog: Record<string, string> = {};

    for (const qv of scheme.vars) {
      const fv = this.freshVar(level, qv.name);
      if (qv.constraints.length > 0) {
        this.constraints.set(fv.id, new Set(qv.constraints));
      }
      mapping.set(qv.id, fv);
      substLog[qv.name] = `?t${fv.id}`;
    }

    const inst = substGen(this.apply(scheme.body), mapping);

    if (this.recordTrace && loc) {
      const before = formatScheme(scheme);
      const after = this.format(inst, true);
      this.pushTrace({
        kind: 'instantiate',
        file: loc.file,
        nodeId: loc.nodeId,
        span: loc.span,
        before,
        after,
        subst: substLog,
        note: name ? `instantiate \`${name}\`` : `instantiate scheme`,
      });
    }

    return inst;
  }

  /**
   * Default any remaining unbound `Num`-constrained type variables in `types` (or all tracked vars
   * with `level >= minLevel`) to `Int`, per FORGE's light `Num` defaulting rule.
   */
  defaultNumVars(loc?: TraceLocation, minLevel = 0): void {
    const candidates: TypeVarId[] = [];
    for (const [id, cs] of this.constraints.entries()) {
      if (!cs.has('Num')) continue;
      if (this.subst.has(id)) continue;
      const lvl = this.levels.get(id);
      // Only default flexible TVars (registered in `levels`), never Rigids.
      if (lvl === undefined || lvl < minLevel) continue;
      candidates.push(id);
    }
    candidates.sort((a, b) => a - b);

    for (const id of candidates) {
      if (this.subst.has(id)) continue;
      const before = `?t${id}: ${this.getConstraints(id).join(' + ')}`;
      this.subst.set(id, T_INT);
      this.constraints.delete(id);
      if (this.recordTrace && loc) {
        this.pushTrace({
          kind: 'default',
          file: loc.file,
          nodeId: loc.nodeId,
          span: loc.span,
          before,
          after: 'Int',
          subst: { [`?t${id}`]: 'Int' },
          note: `default unconstrained Num variable ?t${id} to Int`,
        });
      }
    }
  }
}
