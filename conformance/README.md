# FORGE Conformance Suite

This directory contains FORGE's executable conformance suite — small, focused `.fg`
programs verifying every feature, diagnostic, runtime error, and resource limit
defined in the FORGE language specification.

## Layout

| Directory | Area |
| --- | --- |
| `01-literals/` | Integers, floats, booleans, unit, strings, escapes, string interpolation, comments, lists, tuples, canonical `show()` |
| `02-operators/` | Arithmetic, unary ops, precedence/associativity, short-circuit logic, structural equality, ordering, `++` |
| `03-bindings-scope/` | `let`, shadowing, `var` mutation, destructuring, block values, top-level execution order |
| `04-control-flow/` | `if`/`else`/`else if`, `if` without `else`, `while`, `for` with patterns, nested loops |
| `05-functions-closures/` | Expression/block functions, local functions, lambdas, closures, shared `var` cells, let-polymorphism, mutual recursion, tail calls |
| `06-collections/` | Immutable `List` ops, tuples, persistent `Map` ops, deterministic key ordering, nested collections |
| `07-records-adts/` | Nominal records, shorthand fields, `with` updates, generic & recursive ADTs, `Option`, `Result` |
| `08-pattern-matching/` | Literals, wildcards, constructors, tuples, list rest patterns, records, guards, exhaustiveness checking |
| `09-pipelines/` | `|>` desugaring, extra args, multiline chains, precedence |
| `10-effects/` | Single/nested/shadowing handlers, abort, `return` clause, state, generators, multi-shot continuations, shared vs copied state, HOF effects, host effects (`Console`/`Random`/`Clock`/`Fail`), `try`/`catch` |
| `11-modules/` | Qualified/unqualified imports, nested paths, records & effects across modules, cycle & missing-module errors |
| `12-type-errors/` | Type mismatches, arity errors, immutability, unknown/ambiguous fields, occurs check, bad effect/resume types |
| `13-runtime-errors/` | Division/mod by zero, Int overflow, unhandled effect, unhandled `fail`, out-of-bounds indexing |
| `14-limits/` | Step budget, call-depth limit, heap limit |
| `15-syntax-errors/` | Lexer & parser diagnostics and recovery on malformed input |
| `16-stdlib/` | Higher-order list ops, sorting stability, string ops, number parsing, math, `assert` |

## File Conventions

- **Single-file tests**: `<name>.fg` paired with `<name>.expected`.
- **Multi-file tests** (modules): `<dir>/main.fg` paired with `<dir>/main.expected` plus sibling module `.fg` files.
- **Run directives** (optional comments at the top of `.fg`):
  - `// @max-steps: <N>`
  - `// @max-heap: <N>`
  - `// @max-depth: <N>`
  - `// @seed: <N>`
  - `// @stdin: <line1>\n<line2>`
- **Expectation file (`.expected`)**:
  - Plain text: exact expected stdout.
  - Compile error: starts with `ERROR: compile` followed by `code:`, `line:`, `contains:`, or `error: code=... line=...`.
  - Runtime error: starts with `ERROR: runtime` followed by `code:`, `kind:`, `line:`, `contains:`, and optional `stdout:` section.

## Running

```bash
npm test                     # runs workspace tests including @forge/cli conformance runner
npx forge test               # runs conformance + examples via CLI
npx forge test --conformance # runs only conformance/
npx forge test --filter 10-effects --verbose
```
