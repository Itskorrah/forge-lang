# FORGE Benchmark Suite

Reproducible micro- and macro-benchmarks measuring compile time, VM execution
time, VM instruction steps, call depth, abstract heap units, and Node.js memory.

## Benchmarks

| File | Measures |
| --- | --- |
| `01_arithmetic.fg` | Int/Float arithmetic loop & constant-folding effectiveness |
| `02_loops.fg` | Tight nested `while` loops (prime counting) |
| `03_fib_recursion.fg` | Naive recursive `fib(20)` call-frame throughput |
| `04_collections.fg` | Pipeline (`range`/`map`/`filter`/`fold`) & persistent `Map` churn |
| `05_sorting.fg` | Pure FORGE merge sort vs built-in `sort` |
| `06_strings.fg` | String interpolation, `join`, `replace`, `split`, `str_len` |
| `07_function_calls.fg` | Function calls, closures, and deep tail-call optimization |
| `08_effects_throughput.fg` | Single-shot `State` perform/resume + multi-shot `Choose` branching |
| `compile_large_generated` | Auto-generated 250-function (~2,500-line) compile-time benchmark |

## Running

```bash
# Run all benchmarks and save JSON results to bench/results/
npx forge bench

# Compare optimizer OFF vs ON side-by-side
npx forge bench --compare-opt --iterations 5 --warmup 1

# Filter a single benchmark and write to a specific file
npx forge bench --filter effects --out bench/results/effects.json
```
