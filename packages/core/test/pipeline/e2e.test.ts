import { describe, expect, it } from 'vitest';
import { compile, createVM, formatDisasm, run, showValue } from '../../src/index.js';

describe('FORGE end-to-end pipeline', () => {
  it('runs hello world, factorial, and an algebraic effect handler', () => {
    const src = `
effect Ask {
  ask(String) -> Int
}

fn fact(n: Int) -> Int {
  if n <= 1 { 1 } else { n * fact(n - 1) }
}

fn program() -> Int = perform Ask.ask("n") + 1

print("hello, forge!")
print(fact(6))

let r = handle program() {
  Ask.ask(prompt) => resume(10),
  return(v) => v * 2,
}
print(r)
r
`;
    const res = run({ 'main.fg': src }, 'main.fg');
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('hello, forge!\n720\n22\n');
    expect(res.valueText).toBe('22');
    expect(res.stats.steps).toBeGreaterThan(0);
  });

  it('runs multi-shot backtracking Choose effect inside prelude flat_map', () => {
    const src = `
effect Choose {
  choose(List[Int]) -> Int
}

let pairs = handle {
  let a = perform Choose.choose([1, 2])
  let b = perform Choose.choose([10, 20])
  [(a, b)]
} {
  Choose.choose(xs) => flat_map(xs, fn(x) => resume(x)),
}
print(pairs)
pairs
`;
    const res = run({ 'main.fg': src }, 'main.fg');
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('[(1, 10), (1, 20), (2, 10), (2, 20)]\n');
  });

  it('supports pipelines, ADTs, records, pattern matching, and closures', () => {
    const src = `
type Shape =
  | Circle(Float)
  | Rect(Float, Float)

type Point = { x: Float, y: Float }

fn area(s: Shape) -> Float = match s {
  Circle(r) => 3.0 * r * r,
  Rect(w, h) if w == h => w * w,
  Rect(w, h) => w * h,
}

let p = Point { y: 2.0, x: 1.0 }
let q = { p with x: 5.0 }
let total = [1, 2, 3, 4]
  |> map(fn(x) => x * x)
  |> filter(fn(x) => x > 2)
  |> sum

print("q=({q.x}, {q.y}), area={area(Rect(3.0, 4.0))}, total={total}")
total
`;
    const res = run({ 'main.fg': src }, 'main.fg');
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('q=(5.0, 2.0), area=12.0, total=29\n');
    expect(res.valueText).toBe('29');
  });

  it('compiles with optimizer passes and supports disassembly + VM debugging', () => {
    const c = compile({ 'main.fg': 'let x = 2 + 3 * 4\nprint(x)\nx' }, 'main.fg');
    expect(c.ok).toBe(true);
    expect(c.program).not.toBeNull();
    expect(c.passes.length).toBeGreaterThan(0);
    expect(formatDisasm(c.program!)).toContain('<module:main.fg>');

    const vm = createVM(c.program!);
    const runRes = vm.run();
    expect(runRes.ok).toBe(true);
    expect(runRes.stdout).toBe('14\n');
    expect(runRes.value && showValue(runRes.value)).toBe('14');
  });
});
