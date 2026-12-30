# FORGE Examples & Progressive Tutorial

Every `.fg` file in this directory has a paired `.expected` file and is
automatically verified by `forge test` and `npm test`.

## Showcase Examples

| File | Demonstrates |
| --- | --- |
| `01_fundamentals.fg` | Bindings, inferred & annotated types, interpolation, records, pipelines |
| `02_control_flow.fg` | Expression-oriented `if`/`else`, `match` with guards, `while`/`for` loops |
| `03_functions_closures.fg` | Higher-order composition, closures with shared `var`, tail recursion |
| `04_data_structures.fg` | Persistent BST (ADT) and `Map` word-frequency counter |
| `05_sorting.fg` | Pure functional Merge Sort & Quicksort using list patterns |
| `06_graph_search.fg` | BFS shortest path and DFS traversal over adjacency `Map` |
| `07_json_parser.fg` | Recursive-descent JSON-like parser using `Cursor` & `ParseErr` effects |
| `08_interpreter.fg` | Mini functional language interpreter written in FORGE with closures & `EvalErr` |
| `09_error_handling_effects.fg` | Aborting vs resumable `Validate` error handlers + `try`/`catch` |
| `10_generators_effects.fg` | Infinite Fibonacci & prime streams via `Yield` effect + `take_gen` |
| `11_nqueens_multishot.fg` | Backtracking N-Queens solver using a multi-shot `Choose` effect |
| `12_state_machine.fg` | Exhaustive ADT vending-machine FSM with an `Audit` effect |
| `13_data_pipeline_report.fg` | Regional sales report using records, `|>`, `Map` grouping, and `sort_by` |
| `14_testable_effects.fg` | Mocking host `Console`, `Random`, and `Clock` effects with a test handler |

## Progressive Tutorial (`examples/tutorial/`)

Designed for interactive exploration in the FORGE IDE:

1. `tutorial/01-hello-and-values.fg` — Values, bindings, interpolation, local `var`
2. `tutorial/02-functions-and-pipelines.fg` — Functions, lambdas, and `|>` pipelines
3. `tutorial/03-records-and-adts.fg` — Nominal records, `with` updates, and ADTs
4. `tutorial/04-pattern-matching.fg` — Exhaustive `match`, list patterns, and guards
5. `tutorial/05-collections-and-hofs.fg` — Immutable lists, persistent maps, `fold`
6. `tutorial/06-intro-to-effects.fg` — Declaring, performing, and handling effects
7. `tutorial/07-state-and-generators.fg` — Composing `State` and `Emit` handlers
8. `tutorial/08-multishot-backtracking.fg` — Multi-shot continuations & backtracking search
