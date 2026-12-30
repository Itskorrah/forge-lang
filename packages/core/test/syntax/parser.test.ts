import { describe, expect, it } from 'vitest';
import type { Expr, Node } from '../../src/syntax/ast.js';
import { nodeAt, walk } from '../../src/syntax/ast.js';
import { parse, parseTypeExpr } from '../../src/syntax/parser.js';

/** Compact S-expression printer for testing expression precedence and shape. */
function sexpr(e: Expr): string {
  switch (e.kind) {
    case 'IntLit': return e.raw;
    case 'FloatLit': return e.raw;
    case 'StringLit': return JSON.stringify(e.value);
    case 'InterpString':
      return `(interp ${e.strings.map((s) => JSON.stringify(s)).join(' ')} | ${e.exprs.map(sexpr).join(' ')})`;
    case 'BoolLit': return String(e.value);
    case 'UnitLit': return '()';
    case 'Ident': return e.name;
    case 'Unary': return `(${e.op} ${sexpr(e.operand)})`;
    case 'Binary': return `(${e.op} ${sexpr(e.left)} ${sexpr(e.right)})`;
    case 'Pipe': return `(|> ${sexpr(e.value)} ${sexpr(e.target)})`;
    case 'Call': return `(call ${sexpr(e.callee)}${e.args.length ? ' ' + e.args.map(sexpr).join(' ') : ''})`;
    case 'Field': return `(. ${sexpr(e.target)} ${e.name.name})`;
    case 'RecordLit': {
      const n = e.qualifier ? `${e.qualifier.name}.${e.typeName.name}` : e.typeName.name;
      return `(rec ${n} ${e.fields.map((f) => `${f.name.name}:${sexpr(f.value)}`).join(' ')})`;
    }
    case 'RecordUpdate':
      return `(with ${sexpr(e.base)} ${e.fields.map((f) => `${f.name.name}:${sexpr(f.value)}`).join(' ')})`;
    case 'Perform':
      return `(perform ${e.effect.name}.${e.op.name}${e.args.length ? ' ' + e.args.map(sexpr).join(' ') : ''})`;
    case 'ListLit':
      return `[${e.elements.map(sexpr).join(' ')}]`;
    case 'TupleLit':
      return `(tuple ${e.elements.map(sexpr).join(' ')})`;
    case 'Lambda':
      return `(fn (${e.params.map((p) => p.name.name).join(' ')}) ${sexpr(e.body)})`;
    case 'If':
      return `(if ${sexpr(e.cond)} ${sexpr(e.then)}${e.elseBranch ? ' ' + sexpr(e.elseBranch) : ''})`;
    case 'Block':
      return `(block${e.tail ? ' ' + sexpr(e.tail) : ''})`;
    case 'Handle':
      return `(handle ${sexpr(e.body)})`;
    case 'Match':
      return `(match ${sexpr(e.scrutinee)})`;
    case 'Try':
      return `(try ${sexpr(e.body)} ${e.catchName.name} ${sexpr(e.handler)})`;
    default:
      return `<${e.kind}>`;
  }
}

function parseSingleExpr(src: string): Expr {
  const res = parse(src);
  expect(res.diagnostics, `diagnostics for: ${src}`).toEqual([]);
  expect(res.ast.items).toHaveLength(1);
  const item = res.ast.items[0]!;
  expect(item.kind).toBe('ExprStmt');
  return (item as Extract<typeof item, { kind: 'ExprStmt' }>).expr;
}

describe('parser: precedence and associativity', () => {
  it('respects full arithmetic, comparison, logical, concat, and pipe precedence', () => {
    expect(sexpr(parseSingleExpr('1 + 2 * 3'))).toBe('(+ 1 (* 2 3))');
    expect(sexpr(parseSingleExpr('1 * 2 + 3'))).toBe('(+ (* 1 2) 3)');
    expect(sexpr(parseSingleExpr('1 - 2 - 3'))).toBe('(- (- 1 2) 3)');
    expect(sexpr(parseSingleExpr('12 / 3 / 2'))).toBe('(/ (/ 12 3) 2)');
    expect(sexpr(parseSingleExpr('a ++ b == c ++ d'))).toBe('(== (++ a b) (++ c d))');
    expect(sexpr(parseSingleExpr('a + b ++ c'))).toBe('(++ (+ a b) c)');
    expect(sexpr(parseSingleExpr('a < b && c >= d || e == f'))).toBe('(|| (&& (< a b) (>= c d)) (== e f))');
    expect(sexpr(parseSingleExpr('a && b || c && d'))).toBe('(|| (&& a b) (&& c d))');
    expect(sexpr(parseSingleExpr('1 + 2 |> double |> inc(1)'))).toBe('(|> (|> (+ 1 2) double) (call inc 1))');
    expect(sexpr(parseSingleExpr('[1] ++ [2] |> map(f) |> sum'))).toBe('(|> (|> (++ [1] [2]) (call map f)) sum)');
    expect(sexpr(parseSingleExpr('x |> mod.scale(2)'))).toBe('(|> x (call (. mod scale) 2))');
  });

  it('binds postfix tighter than unary, and unary tighter than multiplicative', () => {
    expect(sexpr(parseSingleExpr('-a * b'))).toBe('(* (- a) b)');
    expect(sexpr(parseSingleExpr('-a.b'))).toBe('(- (. a b))');
    expect(sexpr(parseSingleExpr('-f(x)'))).toBe('(- (call f x))');
    expect(sexpr(parseSingleExpr('!a && !b'))).toBe('(&& (! a) (! b))');
    expect(sexpr(parseSingleExpr('!a.b()'))).toBe('(! (call (. a b)))');
    expect(sexpr(parseSingleExpr('--x'))).toBe('(- (- x))');
    expect(sexpr(parseSingleExpr('a.b(c)(d).e'))).toBe('(. (call (call (. a b) c) d) e)');
    expect(sexpr(parseSingleExpr('Point { x: 1.0, y: 2.0 }.x'))).toBe('(. (rec Point x:1.0 y:2.0) x)');
    expect(sexpr(parseSingleExpr('{ p with x: 5.0 }.x'))).toBe('(. (with p x:5.0) x)');
  });

  it('parses perform as an atom so binary ops bind outside', () => {
    expect(sexpr(parseSingleExpr('perform Ask.ask("n") + 1'))).toBe('(+ (perform Ask.ask "n") 1)');
    expect(sexpr(parseSingleExpr('perform State.get().x'))).toBe('(. (perform State.get) x)');
    expect(sexpr(parseSingleExpr('perform Ask.ask("n") |> double'))).toBe('(|> (perform Ask.ask "n") double)');
  });

  it('parses lambda and try bodies at full precedence', () => {
    expect(sexpr(parseSingleExpr('fn(x) => x |> double |> inc'))).toBe('(fn (x) (|> (|> x double) inc))');
    expect(sexpr(parseSingleExpr('(try { 1 } catch e => 0) + 2'))).toBe('(+ (try (block 1) e 0) 2)');
  });
});

describe('parser: newline sensitivity', () => {
  it('does not treat `(` on a new line as a call', () => {
    const src = '{\n  let a = f(x)\n  (a + 1)\n}';
    const expr = parseSingleExpr(src);
    expect(expr.kind).toBe('Block');
    if (expr.kind === 'Block') {
      expect(expr.stmts).toHaveLength(1);
      expect(expr.tail?.kind).toBe('Binary');
    }
  });

  it('does not treat `-` on a new line as binary subtraction outside parens', () => {
    const src = '{\n  let x = 1\n  -y\n}';
    const expr = parseSingleExpr(src);
    expect(expr.kind).toBe('Block');
    if (expr.kind === 'Block') {
      expect(expr.stmts).toHaveLength(1);
      expect(expr.tail?.kind).toBe('Unary');
    }

    // Inside parens, newline before `-` IS binary subtraction:
    expect(sexpr(parseSingleExpr('(10\n  - 3)'))).toBe('(- 10 3)');
  });

  it('allows pipelines and field chains across newlines', () => {
    const src = '[1, 2, 3]\n  |> map(fn(x) => x * 2)\n  |> sum';
    expect(sexpr(parseSingleExpr(src))).toBe('(|> (|> [1 2 3] (call map (fn (x) (* x 2)))) sum)');

    expect(sexpr(parseSingleExpr('obj\n  .foo\n  .bar'))).toBe('(. (. obj foo) bar)');
  });

  it('disambiguates trailing `{` in headers and across newlines', () => {
    const r1 = parse('if Ready { 1 } else { 2 }');
    expect(r1.diagnostics).toEqual([]);
    const ifNode = (r1.ast.items[0] as Extract<Node, { kind: 'ExprStmt' }>).expr;
    expect(ifNode.kind).toBe('If');
    if (ifNode.kind === 'If') expect(ifNode.cond.kind).toBe('Ident');

    // Parenthesized record literal inside condition works:
    const r2 = parse('if (Point { x: 1, y: 2 }) == p { 1 }');
    expect(r2.diagnostics).toEqual([]);

    // `None` followed by newline + block is 2 statements, NOT a RecordLit:
    const r3 = parse('None\n{ 1 }');
    expect(r3.diagnostics).toEqual([]);
    expect(r3.ast.items).toHaveLength(2);

    // Trailing semicolon makes block Unit-valued (tail = null):
    const b1 = parseSingleExpr('{ print(1); }');
    expect(b1.kind).toBe('Block');
    if (b1.kind === 'Block') {
      expect(b1.stmts).toHaveLength(1);
      expect(b1.tail).toBeNull();
    }
  });

  it('resets groupingDepth inside blocks, match, and handle nested inside () / [] (F-001)', () => {
    const cases = [
      'f({\n  let x = 1\n  -x\n})',
      '({\n  let x = 1\n  -x\n})',
      '[{\n  let x = 1\n  -x\n}]',
    ];
    for (const src of cases) {
      const expr = parseSingleExpr(src);
      const blk =
        expr.kind === 'Call'
          ? expr.args[0]!
          : expr.kind === 'ListLit'
            ? expr.elements[0]!
            : expr;
      expect(blk.kind).toBe('Block');
      if (blk.kind === 'Block') {
        expect(blk.stmts).toHaveLength(1);
        expect(blk.tail?.kind).toBe('Unary');
      }
    }

    // Match arms with negative literal pattern inside call args:
    const mCall = parseSingleExpr('f(match n {\n  0 => 1\n  -1 => 2\n  _ => 3\n})');
    expect(mCall.kind).toBe('Call');
    if (mCall.kind === 'Call' && mCall.args[0]?.kind === 'Match') {
      expect(mCall.args[0].arms).toHaveLength(3);
    }
  });
});

describe('parser: every FORGE language construct', () => {
  it('parses the complete Design Brief showcase program cleanly', () => {
    const src = `
// line comment
/* block comment */

let x = 42
let name: String = "forge"
var count = 0
count = count + 1

fn add(a: Int, b: Int) -> Int = a + b
fn fact(n) {
  if n <= 1 { 1 } else { n * fact(n - 1) }
}
let double = fn(x) => x * 2
let msg = "hello {name}, {1 + 2}"

type Option[T] = Some(T) | None

type Shape =
  | Circle(Float)
  | Rect(Float, Float)

type Point = { x: Float, y: Float }
let p = Point { x: 1.0, y: 2.0 }
let q = { p with x: 5.0 }
let d = p.x

fn area(s: Shape) -> Float = match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w == h => w * w,
  Rect(w, h) => w * h,
}

let total = [1, 2, 3, 4]
  |> map(fn(x) => x * x)
  |> filter(fn(x) => x > 2)
  |> sum

while count < 10 { count = count + 1 }
for item in [1, 2, 3] { print(item) }

effect Ask {
  ask(String) -> Int
}

effect Fail {
  fail[T](String) -> T
}

effect Console { print(String) -> Unit, read() -> String }

fn program() -> Int = perform Ask.ask("n") + 1

let r = handle program() {
  Ask.ask(prompt) => resume(10),
  return(v) => v * 2,
}

let safe = try { perform Fail.fail("boom") } catch msg => msg

use geometry
use lib.geometry
use geometry.{area, Circle}
`;
    const { ast, diagnostics } = parse(src, 'brief.fg');
    expect(diagnostics).toEqual([]);
    expect(ast.file).toBe('brief.fg');
    expect(ast.items.length).toBeGreaterThan(20);

    // Every node ID in the AST is unique:
    const ids = new Set<number>();
    walk(ast, (n) => {
      expect(ids.has(n.id), `duplicate node id ${n.id} (${n.kind})`).toBe(false);
      ids.add(n.id);
    });
    expect(ids.size).toBeGreaterThan(100);
  });

  it('parses all pattern kinds including negative literals, lists, records, and qualified ctors', () => {
    const src = `
match v {
  _ => 0,
  x => x,
  -42 => 1,
  -3.5 => 2,
  "hi" => 3,
  true => 4,
  () => 5,
  None => 6,
  geometry.Circle(r) => r,
  (a, (b, c)) => a,
  [] => 7,
  [a, b, ..rest] => a,
  [head, ..] => head,
  Point { x, y: py } => x,
  geometry.Point { x, .. } => x,
}
`;
    const { ast, diagnostics } = parse(src);
    expect(diagnostics).toEqual([]);
    const m = (ast.items[0] as Extract<Node, { kind: 'ExprStmt' }>).expr;
    expect(m.kind).toBe('Match');
    if (m.kind === 'Match') {
      expect(m.arms.map((a) => a.pattern.kind)).toEqual([
        'WildcardPat',
        'BindPat',
        'LitPat',
        'LitPat',
        'LitPat',
        'LitPat',
        'LitPat',
        'CtorPat',
        'CtorPat',
        'TuplePat',
        'ListPat',
        'ListPat',
        'ListPat',
        'RecordPat',
        'RecordPat',
      ]);
      const negInt = m.arms[2]!.pattern;
      if (negInt.kind === 'LitPat' && negInt.value.kind === 'IntLit') {
        expect(negInt.value.value).toBe(-42);
      }
      const listRest = m.arms[11]!.pattern;
      if (listRest.kind === 'ListPat') {
        expect(listRest.elements).toHaveLength(2);
        expect(listRest.rest?.kind).toBe('BindPat');
      }
      const recOpen = m.arms[14]!.pattern;
      if (recOpen.kind === 'RecordPat') {
        expect(recOpen.qualifier?.name).toBe('geometry');
        expect(recOpen.open).toBe(true);
      }
    }
  });

  it('parses local fn declarations, record shorthand, qualified records, and handle block bodies', () => {
    const src = `
fn outer(x: Int) -> Int {
  fn inner(y) = y + x
  let p = geometry.Point { x, y: inner(1) }
  let r = handle {
    perform State.put(p.x)
    perform State.get()
  } {
    State.put(v) => resume(()),
    State.get() => resume(10),
  }
  r
}
`;
    const res = parse(src);
    expect(res.diagnostics).toEqual([]);
  });

  it('parses standalone type expressions via parseTypeExpr', () => {
    const cases = [
      'Int',
      '()',
      '(Int, String, Bool)',
      'List[T]',
      'Map[String, List[Int]]',
      'geometry.Shape',
      'fn() -> Unit',
      'fn(Int, Int) -> Int',
      'fn[T](List[T], fn(T) -> Bool) -> List[T]',
      'fn[A, B](List[A], B, fn(B, A) -> B) -> B',
    ];
    for (const s of cases) {
      const { type, diagnostics } = parseTypeExpr(s);
      expect(diagnostics, `diagnostics for type: ${s}`).toEqual([]);
      expect(type.kind).not.toBe('Error');
    }

    const filterSig = parseTypeExpr('fn[T](List[T], fn(T) -> Bool) -> List[T]');
    expect(filterSig.type.kind).toBe('FnType');
    if (filterSig.type.kind === 'FnType') {
      expect(filterSig.type.typeParams.map((t) => t.name)).toEqual(['T']);
      expect(filterSig.type.params).toHaveLength(2);
      expect(filterSig.type.params[1]!.kind).toBe('FnType');
      expect(filterSig.type.ret.kind).toBe('NamedType');
    }

    const bad = parseTypeExpr('Int String');
    expect(bad.diagnostics.some((d) => d.code === 'E0114')).toBe(true);
  });

  it('chains node IDs across files via idBase / nextId and supports nodeAt()', () => {
    const f1 = parse('let x = 1', 'a.fg', { idBase: 1 });
    const f2 = parse('let y = 2', 'b.fg', { idBase: f1.nextId });
    const ids = new Set<number>();
    walk(f1.ast, (n) => {
      ids.add(n.id);
    });
    walk(f2.ast, (n) => {
      expect(ids.has(n.id)).toBe(false);
      ids.add(n.id);
    });

    const hit = nodeAt(f1.ast, 8); // offset of `1` in `let x = 1`
    expect(hit?.kind).toBe('IntLit');
  });
});

describe('parser: error recovery and diagnostics', () => {
  it('reports open delimiter location for unclosed blocks, parens, and brackets', () => {
    const src = 'fn f(x) {\n  let y = x + 1\n  y\n';
    const res = parse(src, 'test.fg');
    expect(res.diagnostics.some((d) => d.code === 'E0102' && d.message.includes('opened at 1:9'))).toBe(true);

    const p2 = parse('let xs = [\n  1,\n  2\n', 'test.fg');
    expect(p2.diagnostics.some((d) => d.code === 'E0102' && d.message.includes('opened at 1:10'))).toBe(true);
  });

  it('recovers across multiple errors in one file and still parses valid items', () => {
    const src = `
let a = +
fn broken(x: ) = 1
let good = 42
fn ok(n: Int) -> Int = n * 2
`;
    const res = parse(src, 'multi.fg');
    expect(res.diagnostics.length).toBeGreaterThanOrEqual(2);
    const fnNames = res.ast.items
      .filter((i): i is Extract<typeof i, { kind: 'FnDecl' }> => i.kind === 'FnDecl')
      .map((f) => f.name.name);
    expect(fnNames).toContain('ok');
  });

  it('gives specific diagnostics for invalid assignment, var patterns, duplicate return, bad patterns', () => {
    const rAssign = parse('p.x = 5');
    expect(rAssign.diagnostics[0]?.code).toBe('E0108');
    expect(rAssign.diagnostics[0]?.hint).toContain('with');

    const rVar = parse('var (a, b) = pair');
    expect(rVar.diagnostics.some((d) => d.code === 'E0109')).toBe(true);

    const rDupRet = parse('handle f() { return(a) => a, return(b) => b }');
    expect(rDupRet.diagnostics.some((d) => d.code === 'E0111')).toBe(true);

    const rInterpPat = parse('match s { "hi {x}" => 1 }');
    expect(rInterpPat.diagnostics.some((d) => d.code === 'E0110')).toBe(true);

    const rOneTuple = parse('let t = (1,)');
    expect(rOneTuple.diagnostics.some((d) => d.code === 'E0110')).toBe(true);

    const rRest = parse('match xs { [..a, b] => 1 }');
    expect(rRest.diagnostics.some((d) => d.code === 'E0110')).toBe(true);

    const rEmptyInterp = parse('let s = "a {} b"');
    expect(rEmptyInterp.diagnostics.some((d) => d.code === 'E0103')).toBe(true);
  });

  it('protects against adversarial nesting depth without throwing', () => {
    const inputs = [
      '('.repeat(600) + '1' + ')'.repeat(600),
      '['.repeat(600) + '1' + ']'.repeat(600),
      '{ '.repeat(600) + '1' + ' }'.repeat(600),
      '-'.repeat(600) + '1',
      'fn() -> '.repeat(600) + 'Int',
    ];
    for (const src of inputs) {
      const res = parse(src, 'deep.fg', { maxDepth: 64 });
      expect(res.diagnostics.some((d) => d.code === 'E0199')).toBe(true);
    }
    const deepTy = parseTypeExpr('List['.repeat(200) + 'Int' + ']'.repeat(200), '<type>', { maxDepth: 64 });
    expect(deepTy.diagnostics.some((d) => d.code === 'E0199')).toBe(true);
  });
});
