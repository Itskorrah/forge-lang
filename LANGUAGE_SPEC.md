# FORGE Language Specification (v1)

> *"Shape data. Handle effects. See everything."*

This document specifies the FORGE programming language (`.fg`) as implemented by
the `@forge/core` compiler/VM and `@forge/cli` toolchain.

---

## 1. Philosophy & Overview

FORGE is an expression-oriented, statically typed, functional-first programming
language built around **algebraic effects and handlers**, **Hindley–Milner type
inference**, and **data pipelines (`|>`)**.

Core principles:
1. **Pure by default**: Values (`Int`, `Float`, `Bool`, `String`, `Unit`, `List`,
   `Tuple`, `Map`, records, ADTs) are immutable. Local mutable variables (`var`)
   are scoped to blocks and function bodies.
2. **Effects are visible**: Every external interaction — console I/O, randomness,
   time, failure — as well as structured control flow such as state, generators,
   and nondeterministic backtracking is modeled as an `effect` that code
   `perform`s and an enclosing `handle` interprets.
3. **The host is just the outermost handler**: A FORGE program has no hidden
   ambient capabilities. It can only interact with the outside world through the
   four built-in host effects (`Console`, `Random`, `Clock`, `Fail`), all of
   which can also be intercepted or mocked by ordinary user-space handlers.
4. **Deterministic & inspectable**: Execution is completely deterministic (seeded
   PRNG, virtual clock, sorted map iteration, explicit step/depth/heap limits),
   enabling reproducible testing and time-travel debugging via re-execution.

---

## 2. Lexical Structure

FORGE source files are UTF-8 encoded text. Spans use 0-based UTF-16 offsets and
1-based `(line, col)` coordinates.

### 2.1 Comments & Whitespace

- Line comments begin with `//` and extend to the end of the line.
- Block comments are delimited by `/* ... */` and **nest** arbitrarily
  (`/* outer /* inner */ outer */`). Unterminated block comments produce a lexer
  error (`E00xx`).
- All whitespace and comments are preserved as token trivia for the formatter
  and IDE syntax highlighting.

### 2.2 Keywords

Reserved words (20 keywords):

```
let   var   fn     type    effect  perform  handle  return  try   catch
if    else  match  while   for     in       use     with    true  false
```

Note: `resume` is **not** a reserved keyword globally; it is an ordinary
identifier implicitly bound inside each `handle` operation clause body.

### 2.3 Identifiers

- Identifiers start with an ASCII letter or `_` followed by ASCII letters,
  digits, or `_`: `[A-Za-z_][A-Za-z0-9_]*`.
- By convention (and for constructor/type syntax):
  - **Uppercase-initial** identifiers name types, ADT constructors, effects, and
    record types (`Shape`, `Circle`, `Point`, `Ask`, `Some`, `None`).
  - **Lowercase-initial** identifiers name variables, functions, fields,
    effect operations, and module names (`add`, `count`, `area`, `geometry`).
- `_` in pattern/parameter positions is a wildcard that discards its value.

### 2.4 Literals

- **Integer (`Int`)**: Base-10 digits (e.g. `0`, `42`, `9007199254740991`).
  Represented as exact integers within `±(2^53 - 1)` (`±9007199254740991`).
  Arithmetic overflowing this range produces a deterministic `IntOverflow`
  runtime error (`E0502`).
- **Float (`Float`)**: IEEE-754 double-precision decimal with fractional part
  (e.g. `0.0`, `3.14159`, `1.5e-3`).
- **Boolean (`Bool`)**: `true`, `false`.
- **Unit (`()`)**: Written `()`.
- **String (`String`)**: Double-quoted `"..."`. Supported escape sequences:
  `\n` (newline), `\r` (CR), `\t` (tab), `\"` (quote), `\\` (backslash),
  `\{` (literal `{` without starting interpolation).
- **String Interpolation**: Inside `"..."`, `{expr}` evaluates `expr` and
  converts it via `show(expr)`. Arbitrarily nested expressions (including nested
  interpolated strings and `{ ... }` blocks) are supported.
  Example: `"hello {name}, {1 + 2}"` evaluates to `"hello forge, 3"`.

### 2.5 Newline Sensitivity

FORGE is newline-sensitive rather than requiring mandatory semicolons:
- Top-level items and block statements are separated by newlines or `;`.
- Postfix `(` (function call) and `{` (record literal) **do not** cross a
  newline, preventing `let a = f(x)\n(a + 1)` from parsing as a curried call.
- Binary `-` does **not** cross a newline outside `(...)` or `[...]`, so
  `let x = 1\n-y` parses as two statements.
- `|>`, `.`, and all other binary operators (`||`, `&&`, `==`, `!=`, `<`, `<=`,
  `>`, `>=`, `++`, `+`, `*`, `/`, `%`) **do** continue across newlines, allowing
  multi-line pipelines and chained expressions.
- Record literals (`Type { ... }`) are suppressed directly inside `if`, `while`,
  `for`, `match`, and `handle` headers so `if Ready { ... }` parses `{ ... }` as
  the block body.

---

## 3. Grammar & Operator Precedence

### 3.1 Top-Level Items

A `.fg` file is a `Module` containing zero or more items executed in top-to-bottom
order (no `main()` function is required):

```ebnf
Module      ::= Item*
Item        ::= UseDecl | TypeDecl | EffectDecl | FnDecl | Stmt

UseDecl     ::= 'use' Ident ('.' Ident)* ('.' '{' Ident (',' Ident)* ','? '}')?

TypeDecl    ::= 'type' Ident TypeParams? '=' (VariantsDef | RecordDef)
VariantsDef ::= '|'? Variant ('|' Variant)*
Variant     ::= Ident ('(' TypeExpr (',' TypeExpr)* ','? ')')?
RecordDef   ::= '{' (FieldDef (',' FieldDef)* ','?)? '}'
FieldDef    ::= Ident ':' TypeExpr

EffectDecl  ::= 'effect' Ident TypeParams? '{' EffectOp* '}'
EffectOp    ::= Ident TypeParams? '(' EffectOpParamList? ')' '->' TypeExpr ','?
EffectOpParam ::= (Ident ':')? TypeExpr

FnDecl      ::= 'fn' Ident TypeParams? '(' ParamList? ')' ('->' TypeExpr)? ('=' Expr | Block)
TypeParams  ::= '[' Ident (',' Ident)* ','? ']'
Param       ::= Ident (':' TypeExpr)?
```

### 3.2 Statements & Expressions

```ebnf
Stmt        ::= 'let' Pattern (':' TypeExpr)? '=' Expr
              | 'var' Ident (':' TypeExpr)? '=' Expr
              | Ident '=' Expr
              | FnDecl
              | Expr

Block       ::= '{' Stmt* '}'    (* last Expr statement is the block's value; otherwise () *)

Expr        ::= Literal | Ident | '(' Expr ')' | '(' Expr ',' Expr (',' Expr)* ','? ')'
              | '[' (Expr (',' Expr)* ','?)? ']'
              | (Ident '.')? Ident '{' (FieldInit (',' FieldInit)* ','?)? '}'
              | '{' Expr 'with' FieldInit (',' FieldInit)* ','? '}'
              | Expr '.' Ident
              | Expr '(' (Expr (',' Expr)* ','?)? ')'
              | UnaryOp Expr
              | Expr BinaryOp Expr
              | Expr '|>' Expr
              | 'if' Expr Block ('else' (If | Block))?
              | 'match' Expr '{' (MatchArm (',' MatchArm)* ','?)? '}'
              | 'fn' '(' ParamList? ')' ('->' TypeExpr)? ('=>' Expr | Block)
              | 'perform' Ident '.' Ident '(' ArgList? ')'
              | 'handle' Expr '{' (HandleClause (',' HandleClause)* ','?)? '}'
              | 'try' Block 'catch' Ident '=>' Expr
              | 'while' Expr Block
              | 'for' Pattern 'in' Expr Block
              | Block

MatchArm    ::= Pattern ('if' Expr)? '=>' Expr
HandleClause ::= Ident '.' Ident '(' ParamList? ')' '=>' Expr
               | 'return' '(' Param ')' '=>' Expr
```

### 3.3 Patterns

```ebnf
Pattern     ::= '_'
              | Ident                          (* lowercase = BindPat; Uppercase = 0-arg CtorPat *)
              | Literal                        (* Int, -Int, Float, -Float, String, Bool, () *)
              | (Ident '.')? Ident '(' (Pattern (',' Pattern)* ','?)? ')'
              | '(' Pattern ',' Pattern (',' Pattern)* ','? ')'
              | '[' (Pattern (',' Pattern)* (',' '..' (Ident | '_')?)? ','?)? ']'
              | '[' '..' (Ident | '_')? ']'
              | (Ident '.')? Ident '{' (FieldPat (',' FieldPat)* (',' '..')? ','?)? '}'
FieldPat    ::= Ident (':' Pattern)?
```

### 3.4 Operator Precedence (Lowest to Highest)

| Level | Operators | Associativity | Category |
| --- | --- | --- | --- |
| 1 | `\|>` | Left | Pipeline |
| 2 | `\|\|` | Left | Logical OR (short-circuiting) |
| 3 | `&&` | Left | Logical AND (short-circuiting) |
| 4 | `==` `!=` | Left | Structural equality |
| 5 | `<` `<=` `>` `>=` | Left | Ordering comparison |
| 6 | `++` | Left | String / List concatenation |
| 7 | `+` `-` | Left | Additive |
| 8 | `*` `/` `%` | Left | Multiplicative |
| 9 | `-` `!` | Right (prefix) | Unary negation / logical NOT |
| 10 | `f(...)` `e.field` `Type { ... }` | Left (postfix) | Call, field access, record literal |
| 11 | Literals, idents, `()`, `[]`, `{}`, `if`, `match`, `fn`, `perform`, `handle`, `try`, `while`, `for` | Atom | Primary expressions |

---

## 4. Bindings, Scope, and Mutability

- **`let pat = expr`**: Creates immutable binding(s) introduced by `pat`.
  Shadowing an existing name in the same or an inner scope is allowed (even with
  a different type).
- **`var x = expr`**: Creates a mutable local variable inside a block or
  function body. Only a plain identifier is allowed as the binding target.
- **`x = expr`**: Reassigns an in-scope `var` binding. Assigning to a `let`
  binding, parameter, or function name is a compile error (`E03xx`). The new
  value must unify with the `var`'s type.
- **Function hoisting**: Named `fn` declarations within a module (or block) are
  mutually visible, supporting direct and mutual recursion.
- **Closures & `var` cells**: Closures capture immutable bindings by value and
  mutable `var` bindings by shared heap cell, so multiple closures closing over
  the same `var` observe each other's updates.

---

## 5. Type System

FORGE uses **Hindley–Milner type inference with let-polymorphism** and an occurs
check preventing infinite types.

### 5.1 Built-in Types

- Primitives: `Int`, `Float`, `Bool`, `String`, `Unit` (written `()`).
- Compound built-ins:
  - `List[T]` — homogeneous immutable list
  - `(A, B, ...)` — fixed-arity tuple (2 or more elements)
  - `Map[K, V]` — persistent ordered map (`K` in `Int`, `String`, `Bool`)
  - `fn(A, B) -> C` — function type (polymorphic in signatures: `fn[T](...) -> ...`)
- Prelude ADTs:
  - `Option[T] = Some(T) | None`
  - `Result[T, E] = Ok(T) | Err(E)`

### 5.2 Nominal Records & ADTs

- **Nominal records** (`type Point = { x: Float, y: Float }`): Construction names
  the type (`Point { x: 1.0, y: 2.0 }`, with shorthand `Point { x, y }`).
  Functional update `{ p with x: 5.0 }` produces a new record of `p`'s type.
  Field access `p.x` requires `p`'s record type to be known (either inferred
  from context or explicitly annotated; otherwise the checker reports an
  ambiguity diagnostic asking for an annotation).
- **Algebraic Data Types**: Generic sum types (`type Tree[T] = | Leaf(T) | Node(Tree[T], Tree[T])`).
  Constructors are first-class values (`Some` has function type `fn(T) -> Option[T]`,
  `None` has type `Option[T]`).

### 5.3 Operator Constraints

- Arithmetic `+`, `-`, `*`, `/`, `%` and unary `-`: Both operands must have the
  same numeric type (`Int` or `Float`; `Num` constraint defaults to `Int` when
  unconstrained). Integer `/` truncates toward zero.
- Concatenation `++`: Both operands must be `String`, or both `List[T]`.
- Equality `==`, `!=`: Structural equality on non-function values of the same
  type.
- Ordering `<`, `<=`, `>`, `>=`: Valid on `Int`, `Float`, and `String` (both
  operands same type).
- Logical `&&`, `||`, `!`: Operands and results are `Bool`.

### 5.4 Pattern Matching & Exhaustiveness

- All `match` arms must unify to a common result type; every guard expression
  must have type `Bool`.
- The checker verifies **exhaustiveness** over ADTs, `Bool`, `Unit`, tuples,
  lists, records, and infinite literal domains (`Int`, `Float`, `String` require
  a catch-all wildcard/binding arm).
- Guarded arms (`pat if guard => ...`) are **not** assumed to cover the pattern
  unconditionally, because the guard may evaluate to `false`.

### 5.5 Effect Typing (v1)

- Effect operations are typed by their `effect` declaration (including optional
  operation type parameters, e.g. `effect Fail { fail[T](String) -> T }`).
- `perform Eff.op(args...)` checks argument types against `Eff.op` and yields its
  declared return type.
- In `handle body { Eff.op(params...) => clause, return(v) => retExpr }`:
  - `params` receive the operation's parameter types.
  - `resume` is bound with type `fn(OpReturn) -> HandleResult`.
  - All clauses and the `return` clause (or `body` if no `return` clause is
    present) must unify to `HandleResult`.
- **v1 scope**: FORGE v1 does **not** enforce static effect-row polymorphism.
  Performing an effect with no dynamically enclosing handler (and not one of the
  4 host effects) raises a runtime `UnhandledEffect` error (`E0503`).

---

## 6. Control Flow, Pipelines & Tail Calls

- **`if cond { a } else { b }`**: Expression-oriented. `else if` chains are
  supported. An `if` without `else` evaluates to `()` (its `then` branch must
  have type `Unit` or be ignored).
- **`while cond { body }`**: Repeats while `cond` is `true`; evaluates to `()`.
- **`for pat in list { body }`**: Iterates over elements of `list` left-to-right,
  binding `pat` each iteration; evaluates to `()`.
- **Pipelines (`|>`)**:
  - `x |> f` desugars to `f(x)`.
  - `x |> f(a, b)` desugars to `f(x, a, b)` (piped value inserted as the **first**
    argument).
- **Tail-Call Optimization (TCO)**: Calls in tail position emit `TAIL_CALL`,
  reusing the current call frame when no intervening handler boundary sits on
  the frame, so deep tail recursion does not exhaust `maxDepth`.

---

## 7. Algebraic Effects & Handlers

### 7.1 Declaring & Performing

```forge
effect State {
  get() -> Int
  put(Int) -> ()
}
```

`perform State.get()` suspends execution and searches the dynamic handler stack
from innermost to outermost for a handler matching `State.get`.

### 7.2 Deep Handler Semantics & Delimited Continuations

FORGE implements **deep handlers**:
1. When `perform Eff.op(args)` matches handler `H`, the VM captures the
   delimited continuation from the `perform` site up to and including `H`
   (including any intermediate call frames, operand stack slice, and inner
   handlers).
2. The matching clause runs with `args` bound to its parameters and the captured
   continuation bound to `resume`.
3. Calling `resume(val)` **re-installs** a copy of the captured frames and
   handlers (including `H` itself!) and delivers `val` as the result of the
   `perform` expression.
4. `resume` may be called:
   - **Zero times** (abort / early exit / exception).
   - **Once** (standard resumption: dependency injection, state, logging,
     generators).
   - **Multiple times** (**multi-shot**: backtracking search, nondeterminism,
     probabilistic branching).
5. **State isolation on multi-shot resumption**: Each `resume` gets its own
   independent copy of captured call frames (so plain local bindings and
   un-captured local `var`s branch independently). Heap-allocated `var` cells
   captured by closures remain shared across resumptions.
6. **Optional `return(v) => expr` clause**: Invoked when the handled body
   completes normally (not when a handler clause aborts without resuming).

### 7.3 Built-in Host Effects (The Sandbox Boundary)

The VM installs outermost host handlers for exactly four effects (declared in
`prelude.fg`):

| Effect & Operation | Host Behavior |
| --- | --- |
| `Console.print(s: String) -> ()` | Appends `s + "\n"` to captured stdout |
| `Console.read() -> String` | Returns the next line from provided stdin (or `""` at EOF) |
| `Random.int(lo: Int, hi: Int) -> Int` | Deterministic seeded PRNG returning integer in `[lo, hi]` |
| `Clock.now() -> Int` | Deterministic virtual millisecond clock advancing on each call |
| `Fail.fail[T](msg: String) -> T` | Terminates with structured `Fail` runtime error (`E0509`) |

Prelude conveniences:
- `print(x)` calls `perform Console.print(show(x))`.
- `read_line()` calls `perform Console.read()`.
- `fail(msg)` calls `perform Fail.fail(msg)`.
- `try { body } catch msg => fallback` handles `Fail.fail(msg)` by evaluating
  `fallback` without resuming.

Because host effects are ordinary FORGE effects, user code can wrap any function
in `handle ... { Console.print(s) => ..., Random.int(a, b) => ..., Clock.now() => ... }`
to capture output, inject deterministic mocks, or test side-effectful code
purely.

---

## 8. Modules

- Every `.fg` file defines a module; in v1 all top-level bindings, functions,
  types, constructors, and effects are exported.
- **Qualified import**: `use geometry` or `use lib.math` binds the final segment
  (`geometry` / `math`) as a module namespace (`geometry.area`, `geometry.Circle`,
  `math.square`).
- **Unqualified import**: `use geometry.{area, Circle}` imports listed names
  directly into the current module scope.
- **File resolution**: `use a.b` resolves to `a/b.fg`, checking relative to the
  importing file's directory first and then the project root.
- **Acyclicity**: Circular module dependencies are rejected at compile time
  (`E02xx`).

---

## 9. Execution Model, Formatting, Limits & Diagnostics

### 9.1 Canonical Value Formatting (`show`)

| Value Kind | `show(v)` output | Inside Collections (`List`/`Tuple`/`ADT`/`Record`/`Map`) |
| --- | --- | --- |
| `String` | Raw text (`hello`) | Double-quoted & escaped (`"hello"`) |
| `Int` | Decimal (`42`, `-3`) | Same |
| `Float` | Always includes decimal point unless exponential (`1.0`, `2.5`; `-0.0` renders as `0.0`) | Same |
| `Bool` | `true` / `false` | Same |
| `Unit` | `()` | Same |
| `List` | `[1, 2, 3]` | Nested recursively |
| `Tuple` | `(1, "a")` | Nested recursively |
| `ADT` | `None`, `Some(3)`, `Rect(1.0, 2.0)` | Nested recursively |
| `Record` | `Point { x: 1.0, y: 2.0 }` | Nested recursively |
| `Map` | `{"a": 1, "b": 2}` (sorted by key) | Nested recursively |
| Functions / Continuations | `<fn name>`, `<fn>`, `<ctor Name>`, `<continuation>` | Same |

### 9.2 Bytecode VM & Resource Limits

FORGE compiles ASTs to compact stack-based bytecode (`Chunk` per function,
constant pool, 1-to-1 instruction-to-source-span table) with optional recorded
optimizer passes. The VM uses explicit call frames (no JS recursion for FORGE
calls), enabling safe sandboxing and deterministic step-back debugging via
periodic checkpoints.

Default VM limits (configurable via `VMOptions` or CLI flags):

| Limit | Default | Exceeded Runtime Error |
| --- | --- | --- |
| `maxSteps` | `1,000,000` instructions | `StepLimit` (`E0505`) |
| `maxDepth` | `256` call frames | `DepthLimit` (`E0506`) |
| `maxHeap` | `500,000` abstract allocation units | `HeapLimit` (`E0507`) |
| `seed` | `42` | — |

### 9.3 Diagnostic & Runtime Error Codes

| Range | Stage |
| --- | --- |
| `E00xx` | Lexer errors (unterminated string/comment, invalid character/escape) |
| `E01xx` | Parser / formatter errors (syntax errors, recovery diagnostics) |
| `E02xx` | Name resolution & module errors (undefined identifier, missing/cyclic module) |
| `E03xx` | Type checker errors (type mismatch, arity, immutability, occurs check, non-exhaustive match, effect/handler mismatch) |
| `E04xx` | Compiler lowering/codegen errors |
| `E05xx` | Runtime errors (see table below) |
| `W0xxx` | Compiler/checker warnings |

Runtime error codes (`RunResult.error`):

| Code | Kind | Trigger |
| --- | --- | --- |
| `E0501` | `DivisionByZero` | Integer or float `/` or `%` by `0` / `0.0` |
| `E0502` | `IntOverflow` | Integer arithmetic or float-to-int conversion outside `±(2^53 - 1)` |
| `E0503` | `UnhandledEffect` | `perform` with no matching user or host handler |
| `E0504` | `MatchFailure` | Runtime fallthrough in non-exhaustive `match` |
| `E0505` | `StepLimit` | Instruction budget (`maxSteps`) exceeded |
| `E0506` | `DepthLimit` | Call frame depth (`maxDepth`) exceeded |
| `E0507` | `HeapLimit` | Abstract heap budget (`maxHeap`) exceeded |
| `E0508` | `IndexOutOfBounds` | `list_get(xs, i)` with `i < 0` or `i >= len(xs)` |
| `E0509` | `Fail` | Unhandled `Fail.fail(msg)` (e.g. `fail(msg)` or `assert`) |
| `E0510` | `Cancelled` | Cooperative host cancellation requested |
| `E0511` | `TypeError` | Runtime type violation (defensive VM invariant) |
| `E0512` | `InvalidOperation` | Invalid native/VM operation (e.g. `floor(NaN)`) |

---

## 10. Standard Library Reference

The standard library consists of built-in **natives** and the FORGE **prelude**
(`prelude.fg`, compiled implicitly before user code). Because higher-order
collection functions live in `prelude.fg` as ordinary FORGE bytecode, algebraic
effects (`perform` and multi-shot `resume`) work seamlessly inside callbacks!

### 10.1 Prelude Types & Effects

- `type Option[T] = | Some(T) | None`
- `type Result[T, E] = | Ok(T) | Err(E)`
- `effect Console { print(String) -> (), read() -> String }`
- `effect Random { int(Int, Int) -> Int }`
- `effect Clock { now() -> Int }`
- `effect Fail { fail[T](String) -> T }`

### 10.2 General & Prelude Helpers

| Function | Signature | Description |
| --- | --- | --- |
| `show` | `fn[T](T) -> String` | Canonical string representation |
| `print` | `fn[T](T) -> ()` | `perform Console.print(show(x))` |
| `read_line` | `fn() -> String` | `perform Console.read()` |
| `fail` | `fn[T](String) -> T` | `perform Fail.fail(msg)` |
| `assert` | `fn(Bool, String) -> ()` | Calls `fail(msg)` if condition is `false` |
| `id` | `fn[T](T) -> T` | Identity function |
| `unwrap_or` | `fn[T](Option[T], T) -> T` | Extracts `Some(v)` or returns default |
| `is_some` / `is_none` | `fn[T](Option[T]) -> Bool` | Option predicates |
| `map_option` | `fn[A, B](Option[A], fn(A) -> B) -> Option[B]` | Maps over `Some` |
| `is_ok` / `is_err` | `fn[T, E](Result[T, E]) -> Bool` | Result predicates |
| `unwrap_result` | `fn[T, E](Result[T, E], T) -> T` | Extracts `Ok(v)` or returns default |

### 10.3 List Operations

| Function | Signature | Description |
| --- | --- | --- |
| `len` | `fn[T](List[T]) -> Int` | Number of elements |
| `list_get` | `fn[T](List[T], Int) -> T` | Indexed access; raises `IndexOutOfBounds` (`E0508`) |
| `nth` | `fn[T](List[T], Int) -> Option[T]` | Safe indexed access (`Some` / `None`) |
| `push` | `fn[T](List[T], T) -> List[T]` | New list with element appended |
| `range` | `fn(Int, Int) -> List[Int]` | Integers `[start, end)` (exclusive end) |
| `head` | `fn[T](List[T]) -> Option[T]` | First element or `None` |
| `tail` | `fn[T](List[T]) -> List[T]` | Elements after first (`[]` if empty) |
| `take` / `drop` | `fn[T](List[T], Int) -> List[T]` | First/remaining `n` elements (clamped) |
| `list_slice` | `fn[T](List[T], Int, Int) -> List[T]` | Sublist `[start, end)` (clamped) |
| `reverse` | `fn[T](List[T]) -> List[T]` | Reversed copy |
| `concat` | `fn[T](List[List[T]]) -> List[T]` | Flatten one level |
| `contains` | `fn[T](List[T], T) -> Bool` | Structural membership test |
| `zip` | `fn[A, B](List[A], List[B]) -> List[(A, B)]` | Element-wise pairing (shorter length) |
| `enumerate` | `fn[T](List[T]) -> List[(Int, T)]` | Pairs each element with 0-based index |
| `sort` | `fn[T](List[T]) -> List[T]` | Stable ascending sort |
| `sort_by` | `fn[T, K](List[T], fn(T) -> K) -> List[T]` | Stable sort by key function |
| `map` | `fn[A, B](List[A], fn(A) -> B) -> List[B]` | Transform each element |
| `filter` | `fn[T](List[T], fn(T) -> Bool) -> List[T]` | Keep elements matching predicate |
| `fold` | `fn[A, B](List[A], B, fn(B, A) -> B) -> B` | Left fold `(acc, elem)` |
| `flat_map` | `fn[A, B](List[A], fn(A) -> List[B]) -> List[B]` | Map and flatten |
| `any` / `all` | `fn[T](List[T], fn(T) -> Bool) -> Bool` | Existential / universal predicate |
| `find` | `fn[T](List[T], fn(T) -> Bool) -> Option[T]` | First matching element |
| `sum` | `fn(List[Int]) -> Int` | Sum of integer list |

### 10.4 String Operations

| Function | Signature | Description |
| --- | --- | --- |
| `str_len` | `fn(String) -> Int` | Length in Unicode code points |
| `chars` | `fn(String) -> List[String]` | List of single-code-point strings |
| `substring` | `fn(String, Int, Int) -> String` | Code-point slice `[start, end)` (clamped) |
| `split` | `fn(String, String) -> List[String]` | Split on separator |
| `join` | `fn(List[String], String) -> String` | Join with separator |
| `trim` | `fn(String) -> String` | Strip leading/trailing whitespace |
| `upper` / `lower` | `fn(String) -> String` | Case conversion |
| `starts_with` / `ends_with` / `str_contains` | `fn(String, String) -> Bool` | Prefix / suffix / substring test |
| `replace` | `fn(String, String, String) -> String` | Replace all occurrences |
| `parse_int` | `fn(String) -> Option[Int]` | Parse base-10 integer within safe range |
| `parse_float` | `fn(String) -> Option[Float]` | Parse finite float |

### 10.5 Math Operations

| Function | Signature | Description |
| --- | --- | --- |
| `to_float` | `fn(Int) -> Float` | Convert `Int` to `Float` |
| `floor` / `ceil` / `round` / `trunc` | `fn(Float) -> Int` | Rounding to `Int` (errors on NaN/Inf/overflow) |
| `abs` / `min` / `max` | `Int` math | Integer absolute value / min / max |
| `fabs` / `fmin` / `fmax` | `Float` math | Float absolute value / min / max |
| `sqrt` | `fn(Float) -> Float` | Square root |
| `pow` | `fn(Float, Float) -> Float` | Exponentiation |

### 10.6 Persistent Map Operations

| Function | Signature | Description |
| --- | --- | --- |
| `map_empty` | `fn[K, V]() -> Map[K, V]` | Empty persistent map |
| `map_insert` | `fn[K, V](Map[K, V], K, V) -> Map[K, V]` | Return map with `k -> v` |
| `map_get` | `fn[K, V](Map[K, V], K) -> Option[V]` | Look up key |
| `map_remove` | `fn[K, V](Map[K, V], K) -> Map[K, V]` | Return map without `k` |
| `map_has` | `fn[K, V](Map[K, V], K) -> Bool` | Key presence test |
| `map_keys` | `fn[K, V](Map[K, V]) -> List[K]` | Keys in deterministic sorted order |
| `map_values` | `fn[K, V](Map[K, V]) -> List[V]` | Values ordered by sorted keys |
| `map_size` | `fn[K, V](Map[K, V]) -> Int` | Entry count |
| `map_from_list` | `fn[K, V](List[(K, V)]) -> Map[K, V]` | Build from pairs (later duplicates win) |
| `map_to_list` | `fn[K, V](Map[K, V]) -> List[(K, V)]` | Sorted `(key, value)` pairs |

---

## 11. CLI Reference (`forge`)

Provided by `@forge/cli` (`packages/cli/bin/forge.mjs`):

```bash
forge run <file.fg> [--max-steps N] [--max-heap N] [--max-depth N] [--seed N] [--stdin TEXT] [--no-opt] [--stats] [--json]
forge check <file.fg> [--json]
forge fmt <paths...> [--check] [--write]
forge disasm <file.fg> [--no-opt] [--passes] [--json]
forge tokens <file.fg> [--trivia] [--json]
forge ast <file.fg> [--json]
forge test [paths...] [--conformance] [--examples] [--filter PAT] [--verbose] [--fail-fast] [--no-opt] [--json]
forge bench [paths...] [--iterations N] [--warmup N] [--no-opt] [--compare-opt] [--filter PAT] [--out FILE] [--json]
```

Exit codes: `0` success, `1` compile/runtime/test/format-check failure, `2` CLI usage or missing host file.
Host file loading happens exclusively inside the CLI before invoking `@forge/core`;
FORGE programs themselves have zero filesystem or network access.

---

## 12. Known Limitations (v1)

- **No static effect rows**: Effect operations and handlers are statically typed,
  but unhandled effects are detected at runtime (`E0503`) rather than rejected
  by a static row-polymorphic effect system.
- **No user-defined typeclasses/traits**: Numeric (`+ - * / %`), concatenation
  (`++`), equality (`== !=`), and ordering (`< <= > >=`) use built-in light
  constraints.
- **No indexing syntax (`xs[i]`) or map literals**: Use `list_get`/`nth`, list
  patterns (`[a, ..rest]`), and `map_empty`/`map_from_list`.
- **All top-level module declarations are exported**: Module visibility modifiers
  (`pub`/private) and cyclic module imports are not supported in v1.
- **No arbitrary-precision integers**: `Int` is exact within `±(2^53 - 1)` and
  traps deterministically on overflow (`E0502`).
- **No `break`/`continue`/`return` statements**: Control flow is expression-based;
  use condition flags in `while` loops or algebraic effects (`abort` handlers)
  for structured early exit.
