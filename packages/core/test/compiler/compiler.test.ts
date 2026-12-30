import { describe, expect, it } from 'vitest';
import {
  compile,
  disasmProgram,
  formatDisasm,
  run,
  showValue,
} from '../../src/index.js';

const runNoTc = (files: Record<string, string>, entry = 'main.fg', opts = {}) =>
  run(files, entry, { typecheck: false, ...opts });

describe('FORGE compiler + VM end-to-end (without typecheck)', () => {
  it('runs hello world, factorial, and algebraic effect handler', () => {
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
    const res = runNoTc({ 'main.fg': src });
    expect(res.diagnostics).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('hello, forge!\n720\n22\n');
    expect(res.valueText).toBe('22');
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
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('[(1, 10), (1, 20), (2, 10), (2, 20)]\n');
  });

  it('executes proper tail calls in constant call-stack depth', () => {
    const src = `
fn sum_to(n, acc) {
  if n <= 0 { acc } else { sum_to(n - 1, acc + n) }
}
sum_to(5000, 0)
`;
    const res = runNoTc({ 'main.fg': src }, 'main.fg', { maxDepth: 24, maxSteps: 200_000 });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('12502500');
    expect(res.stats.maxDepth).toBeLessThanOrEqual(6);
  });

  it('supports mutually recursive top-level and local functions', () => {
    const src = `
fn even(n) = if n == 0 { true } else { odd(n - 1) }
fn odd(n) = if n == 0 { false } else { even(n - 1) }

fn local_mutual(k) {
  fn is_e(n) = if n == 0 { true } else { is_o(n - 1) }
  fn is_o(n) = if n == 0 { false } else { is_e(n - 1) }
  is_e(k)
}

(even(10), odd(10), local_mutual(7), local_mutual(8))
`;
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('(true, false, false, true)');
  });

  it('compiles closures, var cells, shadowing, and per-iteration loop capture', () => {
    const src = `
fn make_counter(start) {
  var count = start
  fn() {
    count = count + 1
    count
  }
}

let c1 = make_counter(0)
let c2 = make_counter(10)
let a = c1()
let b = c1()
let c = c2()

let x = 1
let f = fn() => x
let x = 2

var getters = []
for i in [10, 20, 30] {
  getters = push(getters, fn() => i)
}
let vals = map(getters, fn(g) => g())

(a, b, c, f(), x, vals)
`;
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('(1, 2, 11, 1, 2, [10, 20, 30])');
  });

  it('copies uncaptured frame var locals on multi-shot resume but shares captured var cells', () => {
    const src = `
effect Flip {
  flip() -> Bool
}

// Uncaptured local var inside handle body: copied per branch
let copied = handle {
  var local_v = 10
  let b = perform Flip.flip()
  if b { local_v = local_v + 1 } else { local_v = local_v + 2 }
  [local_v]
} {
  Flip.flip() => resume(true) ++ resume(false),
}

// Captured var cell declared outside handle: shared across branches
fn test_shared() {
  var shared = 0
  let _ = handle {
    let b = perform Flip.flip()
    shared = shared + (if b { 1 } else { 10 })
    ()
  } {
    Flip.flip() => {
      let _ = resume(true)
      resume(false)
    },
  }
  shared
}

(copied, test_shared())
`;
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('([11, 12], 11)');
  });

  it('supports nested handlers, handler inside handler clause, abort, and resume after handler return', () => {
    const src = `
effect E1 { op1() -> Int }
effect E2 { op2(Int) -> Int }
effect Abort { stop(String) -> Int }
effect Pause { pause() -> Int }

// 1. Nested handlers
let nested = handle {
  handle {
    perform E1.op1() + perform E2.op2(5)
  } {
    E2.op2(n) => resume(n * 3),
  }
} {
  E1.op1() => resume(7),
}

// 2. Handler installed inside a handler clause
let inner_in_clause = handle {
  perform E1.op1()
} {
  E1.op1() => handle {
    resume(10) + perform E2.op2(4)
  } {
    E2.op2(n) => resume(n + 1),
  },
}

// 3. Zero-shot abort (returnClause must NOT run on abort)
let aborted = handle {
  let _ = perform Abort.stop("bye")
  999
} {
  Abort.stop(msg) => "aborted:" ++ msg,
  return(v) => "returned:" ++ show(v),
}

// 4. Escaping continuation resumed AFTER handler returned
type Step =
  | Done(Int)
  | Suspended(fn(Int) -> Step)

let step1 = handle {
  let a = perform Pause.pause()
  let b = perform Pause.pause()
  a * 10 + b
} {
  Pause.pause() => Suspended(fn(v) => resume(v)),
  return(r) => Done(r),
}

let final_val = match step1 {
  Suspended(k1) => match k1(4) {
    Suspended(k2) => match k2(2) {
      Done(n) => n,
      Suspended(_) => -1,
    },
    Done(_) => -2,
  },
  Done(_) => -3,
}

(nested, inner_in_clause, aborted, final_val)
`;
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('(22, 15, "aborted:bye", 42)');
  });

  it('compiles all pattern forms, guards, destructuring let, and try/catch', () => {
    const src = `
type Box = | Empty | One(Int) | Pair(Int, Int)
type Pt = { x: Int, y: Int }

let (a, b) = (10, 20)
let Pt { x: px, y } = Pt { y: 4, x: 3 }

fn describe(v) = match v {
  [] => "empty",
  [only] => "one:" ++ show(only),
  [first, second, ..rest] if first < second => "asc:" ++ show(first) ++ ":" ++ show(len(rest)),
  [first, ..rest] => "other:" ++ show(first) ++ ":" ++ show(len(rest)),
}

let caught = try {
  if a < b { fail("boom") } else { "ok" }
} catch msg => "caught:" ++ msg

let no_fail = try { "fine" } catch msg => msg

(a + b, px + y, describe([]), describe([9]), describe([1, 5, 8, 9]), describe([5, 1, 2]), caught, no_fail)
`;
    const res = runNoTc({ 'main.fg': src });
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe(
      '(30, 7, "empty", "one:9", "asc:1:2", "other:5:2", "caught:boom", "fine")',
    );
  });

  it('compiles multi-file modules with qualified and unqualified use, and rejects cycles', () => {
    const files = {
      'geometry.fg': `
type Shape =
  | Circle(Float)
  | Rect(Float, Float)

type Point = { x: Float, y: Float }

let pi = 3.0

fn area(s: Shape) -> Float = match s {
  Circle(r) => pi * r * r,
  Rect(w, h) => w * h,
}
`,
      'main.fg': `
use geometry
use geometry.{area, Circle}

let p = geometry.Point { x: 2.0, y: 3.0 }
let s1 = Circle(2.0)
let s2 = geometry.Rect(3.0, 4.0)
let matched = match s2 {
  geometry.Rect(w, h) => w + h,
  _ => 0.0,
}
(p.x, area(s1), geometry.area(s2), matched)
`,
    };
    const res = runNoTc(files, 'main.fg');
    expect(res.ok).toBe(true);
    expect(res.valueText).toBe('(2.0, 12.0, 12.0, 7.0)');

    const cyclic = compile(
      {
        'a.fg': 'use b\nlet x = 1',
        'b.fg': 'use a\nlet y = 2',
      },
      'a.fg',
      { typecheck: false },
    );
    expect(cyclic.ok).toBe(false);
    expect(cyclic.diagnostics.some((d) => d.code === 'E0401')).toBe(true);
  });

  it('optimizer on vs off produces identical results and records before/after pass diffs', () => {
    const src = `
let a = (2 + 3) * (10 - 4) + 1
let b = if true && !false { a * 2 } else { 999999 }
let c = "hi" ++ "!"
(a, b, c)
`;
    const optOn = compile({ 'main.fg': src }, 'main.fg', { typecheck: false, optimize: true });
    const optOff = compile({ 'main.fg': src }, 'main.fg', { typecheck: false, optimize: false });
    expect(optOn.ok).toBe(true);
    expect(optOff.ok).toBe(true);
    expect(optOn.passes.length).toBe(3);
    expect(optOn.passes.some((p) => p.changed)).toBe(true);

    const foldPass = optOn.passes.find((p) => p.name === 'constant-folding')!;
    expect(foldPass.instructionsAfter).toBeLessThan(foldPass.instructionsBefore);

    const dcePass = optOn.passes.find((p) => p.name === 'dead-code-elim')!;
    expect(dcePass.instructionsAfter).toBeLessThan(dcePass.instructionsBefore);

    const runOn = runNoTc({ 'main.fg': src }, 'main.fg', { optimize: true });
    const runOff = runNoTc({ 'main.fg': src }, 'main.fg', { optimize: false });
    expect(runOn.valueText).toBe('(31, 62, "hi!")');
    expect(runOff.valueText).toBe(runOn.valueText);
    expect(runOn.stats.steps).toBeLessThan(runOff.stats.steps);

    // Disassembler produces source-mapped rows
    const disasm = disasmProgram(optOn.program!);
    expect(disasm.length).toBeGreaterThan(0);
    expect(formatDisasm(optOn.program!)).toContain('CONST');
    expect(showValue(runOn.value!)).toBe('(31, 62, "hi!")');
  });
});
