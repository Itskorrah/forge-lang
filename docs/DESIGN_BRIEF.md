# FORGE — Design Brief (shared contract for the build team)

This is the binding contract every worker builds against. If you need to change
something here, post the proposed change on the board to `@coordinator` first;
do not silently diverge. LANGUAGE_SPEC.md (written later) documents what was
actually implemented and supersedes this file once it exists.

## 1. Philosophy — "Effects are visible"

FORGE is an expression-oriented, statically typed, functional-first language
with **algebraic effects and handlers** as its central idea.

* The core is pure: immutable values, no hidden side effects.
* Every interaction with the outside world — printing, reading input,
  randomness, time, failure, mutable state, generators, backtracking — is an
  **effect** that code `perform`s and some enclosing **handler** interprets.
* Handlers are ordinary FORGE code. The same function can print to a console,
  be captured in a test, be replayed deterministically, or run in a sandbox.
* **The host is just the outermost handler.** A FORGE program can only do what
  the host chooses to handle (Console, seeded Random, virtual Clock). Sandboxing
  is a consequence of the semantics, not a bolt-on.
* **Nothing is hidden.** Every stage — tokens, AST, inferred types, bytecode,
  VM stack, handler stack, captured continuations — can be inspected in the IDE,
  and execution is deterministic so it can be rewound (time-travel debugging by
  deterministic re-execution + checkpoints).
* Data flows through **pipelines** (`|>`), the idiomatic way to compose work.

Tagline: *"Shape data. Handle effects. See everything."*
File extension: `.fg`. Language name: FORGE (written "Forge" in prose is fine).

## 2. Core syntax (v1 target)

```forge
// line comment
/* block comment */

let x = 42                    // immutable binding, type inferred
let name: String = "forge"
var count = 0                 // mutable LOCAL binding (only inside fn bodies/blocks)
count = count + 1             // assignment only to `var`

fn add(a: Int, b: Int) -> Int = a + b         // expression body
fn fact(n) {                                  // block body; last expr is the value
  if n <= 1 { 1 } else { n * fact(n - 1) }
}
let double = fn(x) => x * 2                   // lambda
let msg = "hello {name}, {1 + 2}"             // string interpolation via show(); "\{" escapes

type Shape =                                  // algebraic data type (generic: type Option[T] = Some(T) | None)
  | Circle(Float)
  | Rect(Float, Float)

type Point = { x: Float, y: Float }           // nominal record type
let p = Point { x: 1.0, y: 2.0 }              // record literal names its type
let q = { p with x: 5.0 }                     // functional update
let d = p.x                                   // field access

fn area(s: Shape) -> Float = match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w == h => w * w,              // guards
  Rect(w, h) => w * h,
}
// patterns: literals, _, bindings, constructors, tuples (a, b), lists [a, b, ..rest], records Point { x, y: py }

let total = [1, 2, 3, 4]
  |> map(fn(x) => x * x)                      // x |> f(a) == f(x, a);  x |> f == f(x)
  |> filter(fn(x) => x > 2)
  |> sum

while count < 10 { count = count + 1 }
for item in [1, 2, 3] { print(item) }

// ---- effects ----
effect Ask {
  ask(String) -> Int
}

fn program() -> Int = perform Ask.ask("n") + 1

let r = handle program() {
  Ask.ask(prompt) => resume(10),     // resume: continue the suspended computation with a value
  return(v) => v * 2,                // optional; transforms the final value
}
// resume may be called zero times (abort/exception), once, or many times (multi-shot:
// backtracking, nondeterminism). Each resumption gets its own copy of the captured
// stack segment (frame locals are copied; closures' captured var-cells are shared).

use geometry                  // module = another file geometry.fg; access geometry.area
use geometry.{area, Circle}   // or import names unqualified
// all top-level items of a module are exported (v1); no cycles allowed.
```

Built-in effects handled by the host (the sandbox boundary):
* `Console.print(String) -> Unit`, `Console.read() -> String` (stdin / IDE input buffer)
* `Random.int(Int, Int) -> Int` (seeded, deterministic; seed configurable)
* `Clock.now() -> Int` (virtual clock: deterministic ms counter, advances per call)
* `Fail.fail(String) -> Never`-like (`fail(msg)` in prelude). Unhandled at top-level → runtime error with stack trace.
* Prelude sugar: `print(x)` = `perform Console.print(show(x))`; `try { e } catch msg => fallback` handles `Fail`.

## 3. Types

Hindley–Milner inference with let-polymorphism plus:
* Primitive types: `Int` (integers within ±2^53; overflow is a runtime error, deterministic), `Float`
  (IEEE-754 double), `Bool`, `String`, `Unit` (written `()`).
* `List[T]`, tuples `(A, B, ...)`, `Map[K, V]` (persistent, keys Int/String/Bool), function types `fn(A, B) -> C`.
* User ADTs (generic), nominal records, built-in `Option[T] = Some(T) | None` and
  `Result[T, E] = Ok(T) | Err(E)` in the prelude.
* Arithmetic `+ - * / %` work on Int or Float (both operands same type; a light
  `Num` constraint, defaulting to Int). `/` on Int is truncating integer division;
  division by zero is a runtime error. `++` concatenates String or List.
  `== !=` structural equality on non-function values; `< <= > >=` on Int/Float/String.
* Effect operations are typed by their declarations; handlers are typed (clause
  params from the signature, `resume: fn(Ret) -> HandleResult`).
* v1 does NOT statically track effect rows; an effect with no handler is a
  runtime `UnhandledEffect` error. (The checker MAY additionally infer per-function
  effect sets for display/warnings — stretch goal.)
* Type annotations optional everywhere except where needed to resolve ambiguity
  (e.g. field access on an unknown record type → diagnostic asking for annotation).

## 4. Architecture

TypeScript (strict, ESM), Node 22, npm workspaces, vitest. Monorepo:

```
forge-lang/
  package.json                 npm workspaces: packages/*, apps/*
  tsconfig.base.json
  packages/core/               the language — pure TS, NO DOM, NO node-only APIs in src
    src/syntax/                lexer, tokens, parser, ast, formatter        (owner: frontend)
    src/diagnostics.ts, span.ts  shared Diagnostic + Span types            (owner: frontend)
    src/types/                 type checker + inference trace               (owner: checker)
    src/compiler/              lowering, codegen, optimizer, bytecode, disasm (owner: runtime)
    src/vm/                    VM, values, natives, limits, debugger API    (owner: runtime)
    src/stdlib/                prelude.fg + native signature table          (owner: runtime)
    src/pipeline.ts, index.ts  compile()/run() driver + public API          (owner: runtime after scaffold)
    test/<area>/...            each owner tests its own area
  packages/cli/                `forge run|check|fmt|test|disasm|bench`      (owner: lab)
  conformance/                 *.fg + *.expected (stdout / error) programs  (owner: lab)
  examples/                    verified example programs + tutorials        (owner: lab)
  bench/                       benchmark programs + harness                 (owner: lab)
  apps/ide/                    Vite + React + CodeMirror 6 IDE              (owner: ide; src/explorer/** and src/debugger/** owner: explorer)
```

Pipeline: source → lexer (tokens w/ spans, trivia kept for formatter/highlighting) →
parser (error-recovering, AST with spans, node ids) → resolver/type checker
(typed info keyed by node id, inference trace) → compiler (AST → bytecode chunks per
function, constant pool, line table; optimizer passes recorded so the explorer can
show before/after) → stack VM.

VM requirements: explicit frame stack (no JS recursion for FORGE calls), closures with
upvalue cells, effect handlers as handler frames on the stack, continuation capture by
copying stack segments, instruction budget (`maxSteps`), call-depth limit, heap
accounting limit (`maxHeap` in abstract units), cooperative cancellation, full
determinism, structured runtime errors with FORGE stack traces and source spans.
Debugger API: line breakpoints, step into/over/out, pause/resume, inspect frames,
locals, upvalues, operand stack, handler stack, heap objects; event/trace hooks.
Step-back = deterministic re-execution to step N-1 (with checkpoints for speed).

Public API (packages/core/src/index.ts), shape agreed:
```ts
compile(files: Record<string,string>, entry: string, opts?) => CompileResult
//   { ok, diagnostics: Diagnostic[], tokens, ast, types (per-node info + trace), program?, passes }
run(files, entry, opts?) => RunResult  // { ok, stdout, value, error?, stats: {steps, maxDepth, heap, compileMs, runMs} }
createVM(program, opts) => VM          // debugger-capable instance
format(source) => string
Diagnostic = { severity: 'error'|'warning'|'info', code: string /* e.g. E0101 */, message, file,
               span: { start, end, line, col, endLine, endCol }, labels?, notes?, hint? }
```

IDE runs compile+VM inside a **Web Worker** (isolation; hard cancel by terminate()
plus step budget). No network, no filesystem: user files live in IndexedDB/localStorage,
import/export via browser download/upload.

## 5. Team rules

* Work in `/home/antigravity/forge-lang` (shared working copy, branch `main`).
* Only edit files you own. Need a change elsewhere? Ask the owner on the board.
* Serialize shared operations:
  `flock /tmp/forge-npm.lock npm install ...` and
  `flock /tmp/forge-git.lock sh -c 'git add <your paths> && git commit -m "..." && git push origin main'`.
  Never `git add -A`/`git add .`; never force-push; never rewrite history.
* Commit small, working increments with descriptive messages. Keep `npm test` green for your area.
* Never fabricate test results. Report real command output.
