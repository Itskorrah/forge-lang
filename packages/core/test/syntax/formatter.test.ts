import { describe, expect, it } from 'vitest';
import type { Node } from '../../src/syntax/ast.js';
import { format, FormatError, formatSource } from '../../src/syntax/formatter.js';
import { parse } from '../../src/syntax/parser.js';

/** Strip `id` and `span` recursively so we can assert structural AST equality across formatting. */
function stripMeta(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripMeta);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'id' || k === 'span') continue;
      out[k] = stripMeta(v);
    }
    return out;
  }
  return obj;
}

function assertRoundTripAndIdempotent(src: string, label?: string): string {
  const original = parse(src);
  expect(original.diagnostics, `original parse failed (${label ?? ''})`).toEqual([]);

  const once = format(src);
  const twice = format(once);
  expect(twice, `formatter not idempotent (${label ?? ''})`).toBe(once);

  const reparsed = parse(once);
  expect(reparsed.diagnostics, `formatted output failed to parse (${label ?? ''}):\n${once}`).toEqual([]);
  expect(stripMeta(reparsed.ast), `AST changed after formatting (${label ?? ''}):\n${once}`).toEqual(
    stripMeta(original.ast as Node),
  );
  return once;
}

describe('formatter: canonical output and semantics preservation', () => {
  it('formats empty and whitespace-only inputs cleanly', () => {
    expect(format('')).toBe('');
    expect(format('   \n\n  ')).toBe('');
    expect(format('// only comment\n')).toBe('// only comment\n');
  });

  it('refuses unparsable input with diagnostics', () => {
    const res = formatSource('let x = +', 'bad.fg');
    expect(res.ok).toBe(false);
    expect(res.formatted).toBeNull();
    expect(res.diagnostics.length).toBeGreaterThan(0);

    expect(() => format('fn broken( {')).toThrow(FormatError);
    try {
      format('fn broken( {');
    } catch (e) {
      expect(e).toBeInstanceOf(FormatError);
      expect((e as FormatError).diagnostics.length).toBeGreaterThan(0);
    }
  });

  it('formats pipelines, records, updates, ADTs, effects, handlers, match, and control flow canonically', () => {
    const messy = `use   geometry.{ area,Circle }
type   Option[ T ] = Some( T )|None
type Shape=Circle(Float)|Rect(Float,Float)|Triangle(Float,Float,Float)
type Point={x:Float,y:Float}
effect Ask{ask(String)->Int,ping()->Unit}
fn  add(a:Int,b:Int)->Int=a+b
fn fact(n){if n<=1{1}else{n*fact(n-1)}}
let total=[1,2,3,4]|>map(fn(x)=>x*x)|>filter(fn(x)=>x>2)|>sum
let p=Point{x:1.0,y:2.0}
let q={p with x:5.0}
let r=handle program(){Ask.ask(prompt)=>resume(10),return(v)=>v*2}
let safe=try{fail("oops")}catch msg=>msg
`;
    const out = assertRoundTripAndIdempotent(messy, 'messy showcase');
    expect(out).toContain('use geometry.{area, Circle}');
    expect(out).toContain('type Option[T] = Some(T) | None');
    expect(out).toContain('  | Circle(Float)');
    expect(out).toContain('type Point = { x: Float, y: Float }');
    expect(out).toContain('fn add(a: Int, b: Int) -> Int = a + b');
    expect(out).toContain('  |> map(fn(x) => x * x)');
    expect(out).toContain('let q = { p with x: 5.0 }');
    expect(out).toContain('  Ask.ask(prompt) => resume(10),');
    expect(out).toContain('  return(v) => v * 2,');
  });

  it('preserves required parentheses for precedence, right-nesting, lambdas, try, and header record literals', () => {
    const cases = [
      'let a = (1 + 2) * 3',
      'let b = 1 - (2 - 3)',
      'let c = 1 - (2 + 3)',
      'let d = 12 / (3 * 2)',
      'let e = -(a + b)',
      'let f = -(-x)',
      'let g = (fn(x) => x + 1)(41)',
      'let h = (fn(x) => x) |> f',
      'let i = (try { 1 } catch _ => 0) + 2',
      'let j = if (Point { x: 1.0, y: 2.0 }) == p { 1 } else { 2 }',
      'let k = match (Point { x: 1.0, y: 2.0 }) { Point { x, .. } => x }',
      'let l = { print(1); }',
      'let m = "hello \\{escaped}, {name}, {1 + 2}\\n\\t\\""',
    ];
    for (const c of cases) {
      assertRoundTripAndIdempotent(c, c);
    }
  });
});

describe('formatter: comment preservation', () => {
  it('preserves header, trailing, between-item, nested block, block-internal, and EOF comments', () => {
    const src = `// File header

// About x
let x = 1 // inline x

/* outer /* nested */ comment */
fn f(n: Int) -> Int {
  // before let
  let a = n + 1 // trailing a
  // before match
  match a {
    // zero case
    0 => 1, // zero result
    _ => a,
    // dangling arm comment
  }
}

let pipe = [1, 2, 3] // list
  |> map(fn(k) => k + 1) // increment
  |> sum // total

let empty = {
  // todo
}

// EOF comment
`;
    const out = assertRoundTripAndIdempotent(src, 'comments');
    for (const expected of [
      '// File header',
      '// About x',
      '// inline x',
      '/* outer /* nested */ comment */',
      '// before let',
      '// trailing a',
      '// before match',
      '// zero case',
      '// zero result',
      '// dangling arm comment',
      '// list',
      '// increment',
      '// total',
      '// todo',
      '// EOF comment',
    ]) {
      expect(out).toContain(expected);
    }
  });

  it('preserves inline block comments inside expressions idempotently', () => {
    const src = 'let x = 1 /* mid */ + 2\nlet y = /* pre */ (a + b)\n';
    const out = assertRoundTripAndIdempotent(src, 'inline block comments');
    expect(out).toContain('/* mid */');
    expect(out).toContain('/* pre */');
  });

  it('normalizes multiple blank lines to a single blank line', () => {
    const src = 'let a = 1\n\n\n\nlet b = 2\n';
    const out = assertRoundTripAndIdempotent(src, 'blank lines');
    expect(out).toBe('let a = 1\n\nlet b = 2\n');
  });
});

describe('formatter: idempotence property test across diverse programs', () => {
  const corpus: string[] = [
    'let x = 42',
    'var n = 0\nwhile n < 10 { n = n + 1 }\nn',
    'for (k, v) in pairs { print("{k}: {v}") }',
    'fn id[T](x: T) -> T = x',
    'fn map[A, B](xs: List[A], f: fn(A) -> B) -> List[B] { match xs { [] => [], [h, ..t] => [f(h)] ++ map(t, f) } }',
    'type Tree[T] =\n  | Leaf(T)\n  | Node(Tree[T], Tree[T])',
    'type Big = { alpha: Int, beta: String, gamma: List[Float], delta: Map[String, Bool], epsilon: (Int, Int) }',
    'effect State[S] { get() -> S, put(val: S) -> Unit }',
    'let r = handle { let a = perform Ask.ask("a")\n let b = perform Ask.ask("b")\n a + b } { return(v) => v * 2, Ask.ask(p) => resume(1) }',
    'let f = fn(x: Int) -> Int { let y = x * 2\n y + 1 }',
    'let a = if x < 0 { -x } else if x == 0 { 0 } else { x }',
    'let nested = "a {"b {1 + 2}"} c"',
    'let longList = [100000, 200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000, 1000000]',
    'let rec = geometry.Point { x, y: 2.0 }',
    'let upd = { base with x: 1, y: 2, z: 3, long_field_alpha: 100, long_field_beta: 200, long_field_gamma: 300 }',
    'match x { Circle(r) if r > 0.0 => r * r, Rect(w, h) => { let a = w * h\n a }, _ => 0.0 }',
    'let unit_block = { let a = 1\n a; }',
    'let hex = 0xDEAD_BEEF\nlet bin = 0b1010_0101\nlet flt = 1.5e-3',
  ];

  it('satisfies format(format(x)) == format(x) and AST preservation on entire corpus', () => {
    for (let i = 0; i < corpus.length; i++) {
      assertRoundTripAndIdempotent(corpus[i]!, `corpus[${i}]`);
    }
  });

  it('preserves semantics and idempotence for blocks inside parens (F-001)', () => {
    assertRoundTripAndIdempotent('f({\n  let x = 1\n  (-x)\n})', 'F-001 parens');
    assertRoundTripAndIdempotent('f({\n  let x = 1\n  -x\n})', 'F-001 bare');
    assertRoundTripAndIdempotent('[{\n  let a = 1\n  -a\n}]', 'F-001 list');
  });

  it('formats 5000-element left-associative binary, field, call, and else-if chains without stack overflow (F-002)', () => {
    const chains = [
      'let x = 1' + ' + 1'.repeat(5000),
      'let x = a' + '.b'.repeat(5000),
      'let x = f' + '()'.repeat(5000),
      'let x = a' + '.b()'.repeat(2500),
      'let x = if c { 1 }' + ' else if c { 1 }'.repeat(1000) + ' else { 2 }',
    ];
    for (const src of chains) {
      const once = format(src);
      const twice = format(once);
      expect(twice).toBe(once);
    }
  });
});
