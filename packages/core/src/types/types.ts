// Core type representations, schemes, constraints, definitions, and pretty-printing for FORGE.

import type { Span } from '../span.js';

export type TypeVarId = number;
export type TypeDefId = number;

export type PrimName = 'Int' | 'Float' | 'Bool' | 'String' | 'Unit' | 'Never';

/** Lightweight typeclass-like constraints supported by FORGE v1. */
export type ConstraintKind = 'Num' | 'Ord' | 'Eq' | 'Concat' | 'MapKey';

export type Type =
  | { kind: 'Prim'; name: PrimName }
  | { kind: 'Var'; id: TypeVarId; level: number; hint?: string }
  | { kind: 'Gen'; id: number; name: string }
  | { kind: 'Rigid'; id: TypeVarId; name: string }
  | { kind: 'List'; elem: Type }
  | { kind: 'Map'; key: Type; value: Type }
  | { kind: 'Tuple'; elements: Type[] }
  | { kind: 'Fn'; params: Type[]; ret: Type }
  | { kind: 'Nominal'; defId: TypeDefId; name: string; module: string; args: Type[] }
  | { kind: 'Error' };

export interface QuantifiedVar {
  id: number;
  name: string;
  constraints: ConstraintKind[];
}

/** A polymorphic type scheme: `forall [vars...]. body`. */
export interface Scheme {
  vars: QuantifiedVar[];
  body: Type;
}

// ---------------------------------------------------------------- type & effect definitions

export interface VariantDef {
  name: string;
  tagIndex: number;
  fields: Type[];
  nodeId: number;
  span: Span;
}

export interface AdtDef {
  kind: 'ADT';
  id: TypeDefId;
  name: string;
  module: string;
  typeParams: { id: number; name: string }[];
  variants: VariantDef[];
  nodeId: number;
  span: Span;
}

export interface FieldTypeDef {
  name: string;
  index: number;
  type: Type;
  nodeId: number;
  span: Span;
}

export interface RecordTypeDef {
  kind: 'Record';
  id: TypeDefId;
  name: string;
  module: string;
  typeParams: { id: number; name: string }[];
  fields: FieldTypeDef[];
  nodeId: number;
  span: Span;
}

export type TypeDef = AdtDef | RecordTypeDef;

export interface EffectOpDef {
  name: string;
  /** Operation-local generic type params (e.g. `fail[T](String) -> T`). */
  typeParams: { id: number; name: string }[];
  params: { name: string | null; type: Type }[];
  returnType: Type;
  nodeId: number;
  span: Span;
}

export interface EffectDef {
  name: string;
  module: string;
  typeParams: { id: number; name: string }[];
  ops: EffectOpDef[];
  nodeId: number;
  span: Span;
}

// ---------------------------------------------------------------- constructors & singletons

export const T_INT: Type = Object.freeze({ kind: 'Prim', name: 'Int' });
export const T_FLOAT: Type = Object.freeze({ kind: 'Prim', name: 'Float' });
export const T_BOOL: Type = Object.freeze({ kind: 'Prim', name: 'Bool' });
export const T_STRING: Type = Object.freeze({ kind: 'Prim', name: 'String' });
export const T_UNIT: Type = Object.freeze({ kind: 'Prim', name: 'Unit' });
export const T_NEVER: Type = Object.freeze({ kind: 'Prim', name: 'Never' });
export const T_ERROR: Type = Object.freeze({ kind: 'Error' });

export function tList(elem: Type): Type {
  return { kind: 'List', elem };
}

export function tMap(key: Type, value: Type): Type {
  return { kind: 'Map', key, value };
}

export function tTuple(elements: Type[]): Type {
  return { kind: 'Tuple', elements };
}

export function tFn(params: Type[], ret: Type): Type {
  return { kind: 'Fn', params, ret };
}

export function tNominal(defId: TypeDefId, name: string, module: string, args: Type[] = []): Type {
  return { kind: 'Nominal', defId, name, module, args };
}

export function tVar(id: TypeVarId, level: number, hint?: string): Type {
  return hint !== undefined ? { kind: 'Var', id, level, hint } : { kind: 'Var', id, level };
}

export function tGen(id: number, name: string): Type {
  return { kind: 'Gen', id, name };
}

export function tRigid(id: TypeVarId, name: string): Type {
  return { kind: 'Rigid', id, name };
}

export function monoScheme(body: Type): Scheme {
  return { vars: [], body };
}

// ---------------------------------------------------------------- type substitution helper (for Gen vars)

export function substGen(type: Type, mapping: ReadonlyMap<number, Type>): Type {
  switch (type.kind) {
    case 'Prim':
    case 'Var':
    case 'Rigid':
    case 'Error':
      return type;
    case 'Gen':
      return mapping.get(type.id) ?? type;
    case 'List':
      return tList(substGen(type.elem, mapping));
    case 'Map':
      return tMap(substGen(type.key, mapping), substGen(type.value, mapping));
    case 'Tuple':
      return tTuple(type.elements.map((e) => substGen(e, mapping)));
    case 'Fn':
      return tFn(
        type.params.map((p) => substGen(p, mapping)),
        substGen(type.ret, mapping),
      );
    case 'Nominal':
      return tNominal(
        type.defId,
        type.name,
        type.module,
        type.args.map((a) => substGen(a, mapping)),
      );
  }
}

// ---------------------------------------------------------------- pretty-printing

const CONSTRAINT_ORDER: readonly ConstraintKind[] = ['Num', 'Ord', 'Concat', 'MapKey', 'Eq'];

export function sortConstraints(cs: Iterable<ConstraintKind>): ConstraintKind[] {
  const set = new Set(cs);
  return CONSTRAINT_ORDER.filter((c) => set.has(c));
}

export function alphaName(index: number): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  if (index < 26) return letters[index]!;
  return `${letters[index % 26]!}${Math.floor(index / 26)}`;
}

export interface FormatTypeOptions {
  /** Render unification variables with raw ids (`?t0`) instead of normalized letters (`?a`). */
  rawVars?: boolean;
  /** Optional lookup to display constraints on unsolved vars (e.g. `?t0: Num`). */
  constraintsForVar?: (id: TypeVarId) => readonly ConstraintKind[];
  /** Custom var-name map shared across multiple formatted types in the same message. */
  varNames?: Map<TypeVarId, string>;
}

/** Format a monotype for diagnostics, hover, and trace steps. */
export function formatType(type: Type, opts: FormatTypeOptions = {}): string {
  const varNames = opts.varNames ?? new Map<TypeVarId, string>();
  const getVarName = (id: TypeVarId): string => {
    if (opts.rawVars) return `?t${id}`;
    let n = varNames.get(id);
    if (!n) {
      n = `?${alphaName(varNames.size)}`;
      varNames.set(id, n);
    }
    return n;
  };

  const render = (t: Type, inFnParam = false): string => {
    switch (t.kind) {
      case 'Prim':
        return t.name;
      case 'Error':
        return '<error>';
      case 'Gen':
        return t.name;
      case 'Rigid':
        return t.name;
      case 'Var': {
        const base = getVarName(t.id);
        if (opts.constraintsForVar) {
          const cs = sortConstraints(opts.constraintsForVar(t.id));
          if (cs.length > 0) return `${base}: ${cs.join(' + ')}`;
        }
        return base;
      }
      case 'List':
        return `List[${render(t.elem)}]`;
      case 'Map':
        return `Map[${render(t.key)}, ${render(t.value)}]`;
      case 'Tuple':
        return `(${t.elements.map((e) => render(e)).join(', ')})`;
      case 'Nominal':
        if (t.args.length === 0) return t.name;
        return `${t.name}[${t.args.map((a) => render(a)).join(', ')}]`;
      case 'Fn': {
        const params = t.params.map((p) => render(p, true)).join(', ');
        const ret = render(t.ret);
        const s = `fn(${params}) -> ${ret}`;
        return inFnParam ? s : s;
      }
    }
  };

  return render(type);
}

/** Format a polymorphic type scheme idiomatically in FORGE notation. */
export function formatScheme(scheme: Scheme, opts: FormatTypeOptions = {}): string {
  if (scheme.vars.length === 0) {
    return formatType(scheme.body, opts);
  }
  const binders = scheme.vars.map((v) => {
    const cs = sortConstraints(v.constraints);
    return cs.length > 0 ? `${v.name}: ${cs.join(' + ')}` : v.name;
  });
  if (scheme.body.kind === 'Fn') {
    const params = scheme.body.params.map((p) => formatType(p, opts)).join(', ');
    const ret = formatType(scheme.body.ret, opts);
    return `fn[${binders.join(', ')}](${params}) -> ${ret}`;
  }
  return `forall [${binders.join(', ')}]. ${formatType(scheme.body, opts)}`;
}

/** Human-readable description of a constraint for error messages. */
export function describeConstraint(c: ConstraintKind): string {
  switch (c) {
    case 'Num':
      return 'numeric (Int or Float)';
    case 'Ord':
      return 'orderable (Int, Float, or String)';
    case 'Eq':
      return 'equatable (non-function)';
    case 'Concat':
      return 'concatenable (String or List)';
    case 'MapKey':
      return 'a valid Map key (Int, String, or Bool)';
  }
}
