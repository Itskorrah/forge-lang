// FORGE abstract syntax tree.
//
// Every node has `kind` (discriminant), `id` (integer, unique within one parse;
// pass `idBase` to `parse` to make ids unique across files) and `span`.
//
// Naming conventions:
//   * `Name`  — an identifier in a *binding / label* position (declaration names,
//               parameter names, field names, effect & op names, type params…).
//   * `Ident` — an identifier used as an *expression* (variable / constructor /
//               module reference). Constructors are values: `Circle(1.0)` is a
//               `Call` whose callee is `Ident("Circle")`; `None` is `Ident("None")`.
//               Module access `geometry.area` is `Field(Ident("geometry"), "area")`.
//   * `Error` — placeholder produced by error recovery; may appear wherever an
//               Expr, Pattern, TypeExpr, Stmt or Item is expected. Downstream
//               stages should skip it silently (the parser already reported it).
//
// Comments/whitespace are not in the AST; they are kept as trivia tokens
// (see tokens.ts) for the formatter and the IDE.

import type { Span } from '../span.js';

export interface NodeBase {
  id: number;
  span: Span;
}

// ---------------------------------------------------------------- names

export interface Name extends NodeBase {
  kind: 'Name';
  name: string;
}

export interface ErrorNode extends NodeBase {
  kind: 'Error';
}

// ---------------------------------------------------------------- module & items

export interface Module extends NodeBase {
  kind: 'Module';
  file: string;
  items: Item[];
}

/** Top-level things. Statements are allowed at top level (scripts). */
export type Item = FnDecl | TypeDecl | EffectDecl | UseDecl | Stmt;

/** Things allowed in a block. (`fn` declarations may be local.) */
export type Stmt = LetStmt | AssignStmt | ExprStmt | FnDecl | ErrorNode;

/** `use geometry`, `use lib.geometry`, `use geometry.{area, Circle}` */
export interface UseDecl extends NodeBase {
  kind: 'UseDecl';
  /** Module path segments, e.g. ["lib", "geometry"] for `use lib.geometry`. */
  path: Name[];
  /** `null` for a qualified import (`use geometry`), else the imported names. */
  imports: Name[] | null;
}

/** Function parameter: `x`, `x: Int`, `_`. */
export interface Param extends NodeBase {
  kind: 'Param';
  name: Name;
  type: TypeExpr | null;
}

/**
 * `fn add(a: Int, b: Int) -> Int = a + b`   (exprBody = true)
 * `fn fact(n) { ... }`                      (exprBody = false, body is a Block)
 * `fn id[T](x: T) -> T = x`                 (typeParams = [T])
 */
export interface FnDecl extends NodeBase {
  kind: 'FnDecl';
  name: Name;
  typeParams: Name[];
  params: Param[];
  returnType: TypeExpr | null;
  body: Expr;
  exprBody: boolean;
}

/** `type Shape = | Circle(Float) | Rect(Float, Float)` / `type Point = { x: Float, y: Float }` */
export interface TypeDecl extends NodeBase {
  kind: 'TypeDecl';
  name: Name;
  typeParams: Name[];
  def: VariantsDef | RecordDef | ErrorNode;
}

export interface VariantsDef extends NodeBase {
  kind: 'VariantsDef';
  variants: Variant[];
}

/** `Circle(Float)`, `None` (fields = []) */
export interface Variant extends NodeBase {
  kind: 'Variant';
  name: Name;
  fields: TypeExpr[];
}

export interface RecordDef extends NodeBase {
  kind: 'RecordDef';
  fields: FieldDef[];
}

export interface FieldDef extends NodeBase {
  kind: 'FieldDef';
  name: Name;
  type: TypeExpr;
}

/** `effect Ask { ask(String) -> Int }`, `effect State[S] { get() -> S, put(S) -> () }` */
export interface EffectDecl extends NodeBase {
  kind: 'EffectDecl';
  name: Name;
  typeParams: Name[];
  ops: EffectOp[];
}

/** `ask(String) -> Int` (params may optionally be named: `ask(prompt: String) -> Int`). */
export interface EffectOp extends NodeBase {
  kind: 'EffectOp';
  name: Name;
  typeParams: Name[];
  params: EffectOpParam[];
  returnType: TypeExpr;
}

export interface EffectOpParam extends NodeBase {
  kind: 'EffectOpParam';
  name: Name | null;
  type: TypeExpr;
}

// ---------------------------------------------------------------- statements

/** `let p = e`, `let x: Int = e`, `let (a, b) = e`, `var count = 0` (mutable; pattern is always a BindPat). */
export interface LetStmt extends NodeBase {
  kind: 'LetStmt';
  mutable: boolean;
  pattern: Pattern;
  type: TypeExpr | null;
  value: Expr;
}

/** `count = count + 1` — target is always a plain variable. */
export interface AssignStmt extends NodeBase {
  kind: 'AssignStmt';
  target: Ident;
  value: Expr;
}

export interface ExprStmt extends NodeBase {
  kind: 'ExprStmt';
  expr: Expr;
}

// ---------------------------------------------------------------- expressions

export type Expr =
  | IntLit
  | FloatLit
  | StringLit
  | InterpString
  | BoolLit
  | UnitLit
  | Ident
  | ListLit
  | TupleLit
  | RecordLit
  | RecordUpdate
  | Field
  | Call
  | Unary
  | Binary
  | Pipe
  | If
  | Match
  | Block
  | Lambda
  | Perform
  | Handle
  | Try
  | While
  | For
  | ErrorNode;

export interface IntLit extends NodeBase {
  kind: 'IntLit';
  value: number;
  raw: string;
}

export interface FloatLit extends NodeBase {
  kind: 'FloatLit';
  value: number;
  raw: string;
}

/** A string without interpolation. `value` is the cooked (unescaped) text. */
export interface StringLit extends NodeBase {
  kind: 'StringLit';
  value: string;
}

/**
 * `"hello {name}, {1 + 2}"` → strings = ["hello ", ", ", ""], exprs = [name, 1 + 2].
 * Invariant: strings.length === exprs.length + 1. Each expr is converted with show().
 */
export interface InterpString extends NodeBase {
  kind: 'InterpString';
  strings: string[];
  exprs: Expr[];
}

export interface BoolLit extends NodeBase {
  kind: 'BoolLit';
  value: boolean;
}

/** `()` */
export interface UnitLit extends NodeBase {
  kind: 'UnitLit';
}

export interface Ident extends NodeBase {
  kind: 'Ident';
  name: string;
}

export interface ListLit extends NodeBase {
  kind: 'ListLit';
  elements: Expr[];
}

/** `(a, b, ...)` — always ≥ 2 elements. (`(e)` is just `e`; `()` is UnitLit.) */
export interface TupleLit extends NodeBase {
  kind: 'TupleLit';
  elements: Expr[];
}

/** `Point { x: 1.0, y }` (y is shorthand for `y: y`), `geometry.Point { ... }` */
export interface RecordLit extends NodeBase {
  kind: 'RecordLit';
  qualifier: Name | null;
  typeName: Name;
  fields: FieldInit[];
}

export interface FieldInit extends NodeBase {
  kind: 'FieldInit';
  name: Name;
  value: Expr;
  /** true for `{ x }` — value is a synthesized Ident with the same span as name. */
  shorthand: boolean;
}

/** `{ p with x: 5.0 }` */
export interface RecordUpdate extends NodeBase {
  kind: 'RecordUpdate';
  base: Expr;
  fields: FieldInit[];
}

/** `p.x`, `geometry.area` */
export interface Field extends NodeBase {
  kind: 'Field';
  target: Expr;
  name: Name;
}

export interface Call extends NodeBase {
  kind: 'Call';
  callee: Expr;
  args: Expr[];
}

export type UnaryOp = '-' | '!';

export interface Unary extends NodeBase {
  kind: 'Unary';
  op: UnaryOp;
  operand: Expr;
}

export type BinaryOp =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '+'
  | '-'
  | '++'
  | '*'
  | '/'
  | '%';

export interface Binary extends NodeBase {
  kind: 'Binary';
  op: BinaryOp;
  left: Expr;
  right: Expr;
}

/**
 * `value |> target`. Semantics: if target is a Call `f(a, b)` → `f(value, a, b)`;
 * otherwise → `target(value)`.
 */
export interface Pipe extends NodeBase {
  kind: 'Pipe';
  value: Expr;
  target: Expr;
}

/** `if c { a } else { b }`, `else if` chains: elseBranch is an If. No else → Unit. */
export interface If extends NodeBase {
  kind: 'If';
  cond: Expr;
  then: Block;
  elseBranch: Block | If | null;
}

export interface Match extends NodeBase {
  kind: 'Match';
  scrutinee: Expr;
  arms: MatchArm[];
}

export interface MatchArm extends NodeBase {
  kind: 'MatchArm';
  pattern: Pattern;
  guard: Expr | null;
  body: Expr;
}

/** `{ stmts... tail }` — value is `tail` (the final expression statement), or Unit if null. */
export interface Block extends NodeBase {
  kind: 'Block';
  stmts: Stmt[];
  tail: Expr | null;
}

/** `fn(x) => x * 2`, `fn(x: Int) -> Int => x`, `fn(x) { ... }` (exprBody = false) */
export interface Lambda extends NodeBase {
  kind: 'Lambda';
  params: Param[];
  returnType: TypeExpr | null;
  body: Expr;
  exprBody: boolean;
}

/** `perform Ask.ask("n")` */
export interface Perform extends NodeBase {
  kind: 'Perform';
  effect: Name;
  op: Name;
  args: Expr[];
}

/** `handle body { Ask.ask(p) => resume(10), return(v) => v * 2 }` */
export interface Handle extends NodeBase {
  kind: 'Handle';
  body: Expr;
  clauses: HandlerClause[];
  returnClause: ReturnClause | null;
}

/** `Ask.ask(prompt) => resume(10)` — `resume` is implicitly bound in body. */
export interface HandlerClause extends NodeBase {
  kind: 'HandlerClause';
  effect: Name;
  op: Name;
  params: Param[];
  body: Expr;
}

/** `return(v) => v * 2` */
export interface ReturnClause extends NodeBase {
  kind: 'ReturnClause';
  param: Param;
  body: Expr;
}

/** `try { e } catch msg => fallback` — handles the Fail effect. */
export interface Try extends NodeBase {
  kind: 'Try';
  body: Block;
  catchName: Name;
  handler: Expr;
}

export interface While extends NodeBase {
  kind: 'While';
  cond: Expr;
  body: Block;
}

/** `for item in xs { ... }`, `for (k, v) in pairs { ... }` */
export interface For extends NodeBase {
  kind: 'For';
  pattern: Pattern;
  iterable: Expr;
  body: Block;
}

// ---------------------------------------------------------------- patterns

export type Pattern =
  | WildcardPat
  | BindPat
  | LitPat
  | CtorPat
  | TuplePat
  | ListPat
  | RecordPat
  | ErrorNode;

/** `_` */
export interface WildcardPat extends NodeBase {
  kind: 'WildcardPat';
}

/** `x` (lowercase identifier) */
export interface BindPat extends NodeBase {
  kind: 'BindPat';
  name: string;
}

/** `1`, `-1`, `2.5`, `"s"`, `true`, `()` (negative numbers are folded into the literal). */
export interface LitPat extends NodeBase {
  kind: 'LitPat';
  value: IntLit | FloatLit | StringLit | BoolLit | UnitLit;
}

/** `Circle(r)`, `None` (args = []), `geometry.Circle(r)` */
export interface CtorPat extends NodeBase {
  kind: 'CtorPat';
  qualifier: Name | null;
  name: Name;
  args: Pattern[];
}

/** `(a, b)` — ≥ 2 elements. */
export interface TuplePat extends NodeBase {
  kind: 'TuplePat';
  elements: Pattern[];
}

/** `[a, b, ..rest]`, `[a, ..]` (rest = WildcardPat spanning `..`), `[]` */
export interface ListPat extends NodeBase {
  kind: 'ListPat';
  elements: Pattern[];
  rest: BindPat | WildcardPat | null;
}

/** `Point { x, y: py }`, `Point { x, .. }` (open = true) */
export interface RecordPat extends NodeBase {
  kind: 'RecordPat';
  qualifier: Name | null;
  typeName: Name;
  fields: FieldPat[];
  open: boolean;
}

export interface FieldPat extends NodeBase {
  kind: 'FieldPat';
  name: Name;
  pattern: Pattern;
  /** true for `{ x }` — pattern is a synthesized BindPat. */
  shorthand: boolean;
}

// ---------------------------------------------------------------- type expressions

export type TypeExpr = NamedType | FnType | TupleType | UnitType | ErrorNode;

/** `Int`, `T`, `List[T]`, `Map[String, Int]`, `geometry.Shape` */
export interface NamedType extends NodeBase {
  kind: 'NamedType';
  qualifier: Name | null;
  name: Name;
  args: TypeExpr[];
}

/** `fn(A, B) -> C`, `fn[T](List[T], fn(T) -> Bool) -> List[T]` */
export interface FnType extends NodeBase {
  kind: 'FnType';
  typeParams: Name[];
  params: TypeExpr[];
  ret: TypeExpr;
}

/** `(A, B)` — ≥ 2 elements. */
export interface TupleType extends NodeBase {
  kind: 'TupleType';
  elements: TypeExpr[];
}

/** `()` */
export interface UnitType extends NodeBase {
  kind: 'UnitType';
}

// ---------------------------------------------------------------- all nodes

export type Node =
  | Name
  | ErrorNode
  | Module
  | UseDecl
  | Param
  | FnDecl
  | TypeDecl
  | VariantsDef
  | Variant
  | RecordDef
  | FieldDef
  | EffectDecl
  | EffectOp
  | EffectOpParam
  | LetStmt
  | AssignStmt
  | ExprStmt
  | IntLit
  | FloatLit
  | StringLit
  | InterpString
  | BoolLit
  | UnitLit
  | Ident
  | ListLit
  | TupleLit
  | RecordLit
  | FieldInit
  | RecordUpdate
  | Field
  | Call
  | Unary
  | Binary
  | Pipe
  | If
  | Match
  | MatchArm
  | Block
  | Lambda
  | Perform
  | Handle
  | HandlerClause
  | ReturnClause
  | Try
  | While
  | For
  | WildcardPat
  | BindPat
  | LitPat
  | CtorPat
  | TuplePat
  | ListPat
  | RecordPat
  | FieldPat
  | NamedType
  | FnType
  | TupleType
  | UnitType;

export type NodeKind = Node['kind'];

export type NodeOfKind<K extends NodeKind> = Extract<Node, { kind: K }>;

/** Child nodes of `n`, in source order. */
export function children(n: Node): Node[] {
  const out: Node[] = [];
  const add = (...xs: (Node | null | undefined)[]) => {
    for (const x of xs) if (x) out.push(x);
  };
  switch (n.kind) {
    case 'Name':
    case 'Error':
    case 'IntLit':
    case 'FloatLit':
    case 'StringLit':
    case 'BoolLit':
    case 'UnitLit':
    case 'Ident':
    case 'WildcardPat':
    case 'BindPat':
    case 'UnitType':
      break;
    case 'Module':
      add(...n.items);
      break;
    case 'UseDecl':
      add(...n.path, ...(n.imports ?? []));
      break;
    case 'Param':
      add(n.name, n.type);
      break;
    case 'FnDecl':
      add(n.name, ...n.typeParams, ...n.params, n.returnType, n.body);
      break;
    case 'TypeDecl':
      add(n.name, ...n.typeParams, n.def);
      break;
    case 'VariantsDef':
      add(...n.variants);
      break;
    case 'Variant':
      add(n.name, ...n.fields);
      break;
    case 'RecordDef':
      add(...n.fields);
      break;
    case 'FieldDef':
      add(n.name, n.type);
      break;
    case 'EffectDecl':
      add(n.name, ...n.typeParams, ...n.ops);
      break;
    case 'EffectOp':
      add(n.name, ...n.typeParams, ...n.params, n.returnType);
      break;
    case 'EffectOpParam':
      add(n.name, n.type);
      break;
    case 'LetStmt':
      add(n.pattern, n.type, n.value);
      break;
    case 'AssignStmt':
      add(n.target, n.value);
      break;
    case 'ExprStmt':
      add(n.expr);
      break;
    case 'InterpString':
      add(...n.exprs);
      break;
    case 'ListLit':
    case 'TupleLit':
      add(...n.elements);
      break;
    case 'RecordLit':
      add(n.qualifier, n.typeName, ...n.fields);
      break;
    case 'FieldInit':
      if (n.shorthand) add(n.name);
      else add(n.name, n.value);
      break;
    case 'RecordUpdate':
      add(n.base, ...n.fields);
      break;
    case 'Field':
      add(n.target, n.name);
      break;
    case 'Call':
      add(n.callee, ...n.args);
      break;
    case 'Unary':
      add(n.operand);
      break;
    case 'Binary':
      add(n.left, n.right);
      break;
    case 'Pipe':
      add(n.value, n.target);
      break;
    case 'If':
      add(n.cond, n.then, n.elseBranch);
      break;
    case 'Match':
      add(n.scrutinee, ...n.arms);
      break;
    case 'MatchArm':
      add(n.pattern, n.guard, n.body);
      break;
    case 'Block':
      add(...n.stmts, n.tail);
      break;
    case 'Lambda':
      add(...n.params, n.returnType, n.body);
      break;
    case 'Perform':
      add(n.effect, n.op, ...n.args);
      break;
    case 'Handle':
      add(n.body, ...n.clauses, n.returnClause);
      break;
    case 'HandlerClause':
      add(n.effect, n.op, ...n.params, n.body);
      break;
    case 'ReturnClause':
      add(n.param, n.body);
      break;
    case 'Try':
      add(n.body, n.catchName, n.handler);
      break;
    case 'While':
      add(n.cond, n.body);
      break;
    case 'For':
      add(n.pattern, n.iterable, n.body);
      break;
    case 'LitPat':
      add(n.value);
      break;
    case 'CtorPat':
      add(n.qualifier, n.name, ...n.args);
      break;
    case 'TuplePat':
      add(...n.elements);
      break;
    case 'ListPat':
      add(...n.elements, n.rest);
      break;
    case 'RecordPat':
      add(n.qualifier, n.typeName, ...n.fields);
      break;
    case 'FieldPat':
      if (n.shorthand) add(n.name);
      else add(n.name, n.pattern);
      break;
    case 'NamedType':
      add(n.qualifier, n.name, ...n.args);
      break;
    case 'FnType':
      add(...n.typeParams, ...n.params, n.ret);
      break;
    case 'TupleType':
      add(...n.elements);
      break;
    default: {
      const never: never = n;
      void never;
    }
  }
  return out;
}

/**
 * Pre-order traversal. Return `false` from `visit` to skip a node's children.
 * `parent` is null for the root.
 */
export function walk(root: Node, visit: (n: Node, parent: Node | null) => boolean | void): void {
  const stack: [Node, Node | null][] = [[root, null]];
  while (stack.length) {
    const [n, p] = stack.pop()!;
    if (visit(n, p) === false) continue;
    const cs = children(n);
    for (let i = cs.length - 1; i >= 0; i--) stack.push([cs[i]!, n]);
  }
}

/** Innermost node whose span contains `offset` (useful for hover / go-to). */
export function nodeAt(root: Node, offset: number): Node | null {
  let best: Node | null = null;
  walk(root, (n) => {
    if (offset < n.span.start || offset > n.span.end) return false;
    if (!best || n.span.end - n.span.start <= best.span.end - best.span.start) best = n;
    return true;
  });
  return best;
}

export function isExprKind(k: NodeKind): boolean {
  return EXPR_KINDS.has(k);
}

const EXPR_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>([
  'IntLit', 'FloatLit', 'StringLit', 'InterpString', 'BoolLit', 'UnitLit', 'Ident', 'ListLit', 'TupleLit',
  'RecordLit', 'RecordUpdate', 'Field', 'Call', 'Unary', 'Binary', 'Pipe', 'If', 'Match', 'Block', 'Lambda',
  'Perform', 'Handle', 'Try', 'While', 'For',
]);
