// Token-soup, byte-chaos, mutation, grammar-based, and type-directed FORGE program generators.

import type { Rng } from './prng.js';

export const FORGE_KEYWORDS = [
  'let',
  'var',
  'fn',
  'type',
  'effect',
  'perform',
  'handle',
  'resume',
  'return',
  'try',
  'catch',
  'match',
  'if',
  'else',
  'while',
  'for',
  'in',
  'use',
  'with',
  'true',
  'false',
] as const;

export const FORGE_OPERATORS = [
  '+',
  '-',
  '*',
  '/',
  '%',
  '++',
  '|>',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '&&',
  '||',
  '!',
  '=',
  '=>',
  '->',
  ':',
  ',',
  '.',
  '..',
  '|',
  '(',
  ')',
  '{',
  '}',
  '[',
  ']',
  ';',
  '_',
] as const;

const EDGE_TOKENS = [
  '0',
  '1',
  '-1',
  '42',
  '9007199254740991',
  '9007199254740992',
  '999999999999999999999999999999',
  '0.0',
  '3.14159',
  '1e308',
  '1e99999',
  '1.2.3',
  '0x10',
  '""',
  '"hello"',
  '"interp {1 + 2} end"',
  '"nested {"inner {x}"}"',
  '"escaped \\{ \\n \\t \\\\ \\""',
  '"unclosed',
  '"unclosed {1 +',
  '"bad \\z escape"',
  '// line comment\n',
  '/* block comment */',
  '/* nested /* comment */ still */',
  '/* unclosed /* comment */',
  'x',
  'y',
  'z',
  'Point',
  'Option',
  'Some',
  'None',
  'Ask',
  'Console',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  '\n',
  '\r\n',
  '\t',
  ' ',
  '\u0000',
  '\ufeff',
  '\u202e',
  '🔥',
  'λ',
  'café',
] as const;

/** Curated valid FORGE programs covering every language construct. */
export const SEED_PROGRAMS: readonly string[] = [
  // 1. Arithmetic, bindings, functions, recursion
  `fn add(a: Int, b: Int) -> Int = a + b
fn fact(n: Int) -> Int {
  if n <= 1 { 1 } else { n * fact(n - 1) }
}
let x = add(20, 22)
print(fact(6) + x)
`,

  // 2. ADTs, records, updates, match with guards
  `type Shape =
  | Circle(Float)
  | Rect(Float, Float)

type Point = { x: Float, y: Float }

fn area(s: Shape) -> Float = match s {
  Circle(r) => 3.14159 * r * r,
  Rect(w, h) if w == h => w * w,
  Rect(w, h) => w * h,
}

let p = Point { x: 1.0, y: 2.0 }
let q = { p with x: 5.0 }
print(area(Rect(q.x, q.y)))
`,

  // 3. Lists, tuples, pipelines, lambdas, string interpolation
  `fn apply_twice[T](f: fn(T) -> T, x: T) -> T = f(f(x))
let double = fn(n) => n * 2
let res = 3 |> double |> apply_twice(double)
let pair = (res, "val={res}")
let (n, msg) = pair
print(msg)
`,

  // 4. Local var, while, for, closures capturing var
  `fn run_loop() -> Int {
  var total = 0
  var i = 0
  while i < 5 {
    total = total + i
    i = i + 1
  }
  for x in [10, 20, 30] {
    total = total + x
  }
  total
}
print(run_loop())
`,

  // 5. Algebraic effects: single-shot, abort, return clause
  `effect Ask {
  ask(String) -> Int
}

fn compute() -> Int {
  let a = perform Ask.ask("a")
  let b = perform Ask.ask("b")
  a + b
}

let r = handle compute() {
  Ask.ask(prompt) => resume(10),
  return(v) => v * 2,
}
print(r)
`,

  // 6. Multi-shot effect handler (nondeterminism)
  `effect Choose {
  flip() -> Bool
}

fn pick_sum() -> Int {
  let a = if perform Choose.flip() { 1 } else { 10 }
  let b = if perform Choose.flip() { 2 } else { 20 }
  a + b
}

let all = handle pick_sum() {
  Choose.flip() => resume(true) ++ resume(false),
  return(v) => [v],
}
print(all)
`,

  // 7. Try/catch with Fail + comments + pattern matching on lists/records
  `/* outer /* nested */ comment */
type Box[T] = { item: T, tag: String }

fn head_or(xs: List[Int], d: Int) -> Int = match xs {
  [h, ..rest] => h,
  [] => d,
}

let b = Box { item: 7, tag: "ok" }
let Box { item, .. } = b
let v = try {
  if item > 5 { fail("too big") } else { item }
} catch msg => {
  print(msg)
  head_or([99, 100], 0)
}
print(v)
`,
];

/** Generates random token soup mixing FORGE keywords, operators, literals, comments, and edge tokens. */
export function generateTokenSoup(rng: Rng, maxTokens = 80): string {
  const n = rng.int(1, maxTokens);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const kind = rng.weighted([
      [3, 'kw'],
      [4, 'op'],
      [3, 'edge'],
      [1, 'ident'],
    ] as const);
    let tok: string;
    if (kind === 'kw') {
      tok = rng.pick(FORGE_KEYWORDS);
    } else if (kind === 'op') {
      tok = rng.pick(FORGE_OPERATORS);
    } else if (kind === 'edge') {
      tok = rng.pick(EDGE_TOKENS);
    } else {
      tok = `v${rng.int(0, 9)}`;
    }
    parts.push(tok);
    if (rng.bool(0.65)) {
      parts.push(rng.bool(0.15) ? '\n' : ' ');
    }
  }
  return parts.join('');
}

/** Generates raw chaos UTF-16 strings including control chars, surrogates, and syntax delimiters. */
export function generateChaosString(rng: Rng, maxLen = 200): string {
  const len = rng.int(0, maxLen);
  const chars: string[] = [];
  const hotChars = '()[]{}"\'\\/*+-=|><!?:,.;\n\r\t\0_01239aAzZ{}';
  for (let i = 0; i < len; i++) {
    const mode = rng.int(0, 9);
    if (mode < 6) {
      chars.push(hotChars[rng.int(0, hotChars.length - 1)]!);
    } else if (mode < 8) {
      chars.push(String.fromCharCode(rng.int(0, 127)));
    } else if (mode === 8) {
      // Unicode BMP & supplementary
      const special = [
        '\u0000',
        '\u0085',
        '\u2028',
        '\u2029',
        '\u202e',
        '\ufeff',
        '\u0301',
        '\u200d',
        '🚀',
        'Ω',
        '中文',
        'عربي',
      ];
      chars.push(rng.pick(special));
    } else {
      // Deliberate lone surrogate code unit (valid JS UTF-16 string)
      chars.push(String.fromCharCode(rng.int(0xd800, 0xdfff)));
    }
  }
  return chars.join('');
}

/** Mutates a seed FORGE source string with structural/lexical perturbations. */
export function mutateSource(rng: Rng, source: string): string {
  let out = source;
  const rounds = rng.int(1, 5);
  for (let r = 0; r < rounds; r++) {
    const op = rng.int(0, 6);
    if (out.length === 0) {
      out = rng.pick(EDGE_TOKENS);
      continue;
    }
    const pos = rng.int(0, out.length);
    if (op === 0) {
      // Insert random token
      out = out.slice(0, pos) + ' ' + rng.pick(EDGE_TOKENS) + ' ' + out.slice(pos);
    } else if (op === 1) {
      // Delete slice
      const delLen = rng.int(1, Math.min(20, out.length));
      out = out.slice(0, pos) + out.slice(pos + delLen);
    } else if (op === 2) {
      // Duplicate slice
      const span = rng.int(1, Math.min(24, out.length));
      const start = rng.int(0, Math.max(0, out.length - span));
      const chunk = out.slice(start, start + span);
      out = out.slice(0, pos) + chunk + out.slice(pos);
    } else if (op === 3) {
      // Truncate
      out = out.slice(0, rng.int(0, out.length));
    } else if (op === 4) {
      // Flip random character to delimiter or control char
      const idx = rng.int(0, out.length - 1);
      const rep = rng.pick(['{', '}', '(', ')', '[', ']', '"', '\\', '\0', '\n', '\r', '|', '=', ':']);
      out = out.slice(0, idx) + rep + out.slice(idx + 1);
    } else if (op === 5) {
      // Swap two lines
      const lines = out.split('\n');
      if (lines.length >= 2) {
        const a = rng.int(0, lines.length - 1);
        const b = rng.int(0, lines.length - 1);
        const tmp = lines[a]!;
        lines[a] = lines[b]!;
        lines[b] = tmp;
        out = lines.join('\n');
      }
    } else {
      // Wrap in random construct
      const wrappers = [
        ['(', ')'],
        ['{ ', ' }'],
        ['/* ', ' */'],
        ['"', '"'],
        ['handle ', ' { return(v) => v }'],
        ['try { ', ' } catch e => 0'],
      ] as const;
      const [l, ri] = rng.pick(wrappers);
      out = l + out + ri;
    }
  }
  return out;
}

/** Generates valid-ish FORGE type expressions for parseTypeExpr() fuzzing. */
export function generateValidTypeExpr(rng: Rng, maxDepth = 4): string {
  if (maxDepth <= 0) {
    return rng.pick(['Int', 'Float', 'Bool', 'String', 'Unit', '()', 'T', 'U']);
  }
  return rng.weighted([
    [3, () => rng.pick(['Int', 'Float', 'Bool', 'String', 'Unit', '()', 'T'])],
    [2, () => `List[${generateValidTypeExpr(rng, maxDepth - 1)}]`],
    [2, () => `Option[${generateValidTypeExpr(rng, maxDepth - 1)}]`],
    [
      2,
      () =>
        `Map[${rng.pick(['Int', 'String', 'Bool'])}, ${generateValidTypeExpr(rng, maxDepth - 1)}]`,
    ],
    [
      2,
      () => {
        const arity = rng.int(2, 4);
        const elems = Array.from({ length: arity }, () =>
          generateValidTypeExpr(rng, maxDepth - 1),
        );
        return `(${elems.join(', ')})`;
      },
    ],
    [
      2,
      () => {
        const tp = rng.bool(0.35) ? '[T, U]' : rng.bool(0.3) ? '[T]' : '';
        const arity = rng.int(0, 3);
        const params = Array.from({ length: arity }, () =>
          generateValidTypeExpr(rng, maxDepth - 1),
        );
        return `fn${tp}(${params.join(', ')}) -> ${generateValidTypeExpr(rng, maxDepth - 1)}`;
      },
    ],
    [1, () => `geo.Shape`],
  ])();
}

export function generateTypeExprSoup(rng: Rng): string {
  const toks = [
    'fn',
    'Int',
    'Float',
    'List',
    'Map',
    'T',
    '(',
    ')',
    '[',
    ']',
    '->',
    ',',
    '.',
    '=>',
    '{',
    '}',
    ':',
    '123',
    '"s"',
    '',
  ];
  const n = rng.int(0, 20);
  return Array.from({ length: n }, () => rng.pick(toks)).join(rng.bool(0.5) ? ' ' : '');
}

/**
 * Grammar-based FORGE program generator (syntactically rich; not necessarily well-typed).
 * Ideal for stressing parser, formatter idempotence, comment preservation, and type-checker
 * error recovery without crashes.
 */
export function generateGrammarProgram(
  rng: Rng,
  opts: { maxDepth?: number; includeComments?: boolean; injectFault?: boolean } = {},
): string {
  const maxDepth = opts.maxDepth ?? 4;
  const includeComments = opts.includeComments ?? true;
  const vars = ['a', 'b', 'c', 'x', 'y', 'n', 's'];

  const maybeComment = (): string => {
    if (!includeComments || !rng.bool(0.18)) return '';
    return rng.pick(['// note\n', '/* blk */ ', '/* a /* b */ c */ ']);
  };

  const genPat = (depth: number): string => {
    if (depth <= 0) {
      return rng.pick(['_', 'x', 'y', '0', '-1', 'true', 'false', '"hi"', '()', 'None']);
    }
    return rng.weighted([
      [3, () => rng.pick(['_', 'a', 'b', 'x', '0', '-5', 'true', '"ok"'])],
      [2, () => `Some(${genPat(depth - 1)})`],
      [2, () => `(${genPat(depth - 1)}, ${genPat(depth - 1)})`],
      [
        2,
        () =>
          rng.bool(0.5)
            ? `[${genPat(depth - 1)}, ..rest]`
            : `[${genPat(depth - 1)}, ${genPat(depth - 1)}]`,
      ],
      [1, () => (rng.bool(0.5) ? `Rec { f1, f2: ${genPat(depth - 1)} }` : `Rec { f1, .. }`)],
    ])();
  };

  const genExpr = (depth: number): string => {
    if (depth <= 0) {
      return rng.pick([
        '0',
        '1',
        '42',
        '3.14',
        'true',
        'false',
        '()',
        '"abc"',
        '[]',
        'None',
        ...vars,
      ]);
    }
    const d = depth - 1;
    return rng.weighted([
      [4, () => rng.pick(['0', '1', '7', '2.5', 'true', 'false', '()', '"str"', ...vars])],
      [3, () => `(${genExpr(d)} ${rng.pick(['+', '-', '*', '/', '%', '++', '==', '!=', '<', '<=', '>', '>=', '&&', '||'])} ${genExpr(d)})`],
      [2, () => `${rng.pick(['-', '!'])}(${genExpr(d)})`],
      [2, () => `${genExpr(d)} |> ${rng.bool(0.5) ? `f1(${genExpr(d)})` : 'f0'}`],
      [2, () => `[${genExpr(d)}, ${genExpr(d)}]`],
      [2, () => `(${genExpr(d)}, ${genExpr(d)})`],
      [2, () => `"pre {${genExpr(d)}} post"`],
      [2, () => `Rec { f1: ${genExpr(d)}, f2: ${genExpr(d)} }`],
      [1, () => `{ r with f1: ${genExpr(d)} }`],
      [2, () => `(${genExpr(d)}).f1`],
      [2, () => `fn(p) => ${genExpr(d)}`],
      [
        2,
        () =>
          rng.bool(0.75)
            ? `if ${genExpr(d)} { ${genExpr(d)} } else { ${genExpr(d)} }`
            : `if ${genExpr(d)} { ${genExpr(d)} }`,
      ],
      [
        2,
        () =>
          `match ${genExpr(d)} {\n  ${genPat(1)} => ${genExpr(d)},\n  ${genPat(1)} if ${genExpr(d)} => ${genExpr(d)},\n  _ => ${genExpr(d)},\n}`,
      ],
      [
        2,
        () =>
          `{\n  ${maybeComment()}let t = ${genExpr(d)}\n  var m = ${genExpr(d)}\n  m = ${genExpr(d)}\n  ${genExpr(d)}\n}`,
      ],
      [1, () => `perform Eff.op(${genExpr(d)})`],
      [
        1,
        () =>
          `handle ${genExpr(d)} {\n  Eff.op(k) => resume(${genExpr(d)}),\n  return(v) => ${genExpr(d)},\n}`,
      ],
      [1, () => `try { ${genExpr(d)} } catch err => ${genExpr(d)}`],
      [1, () => `while false { ${genExpr(d)} }`],
      [1, () => `for it in [${genExpr(d)}] { ${genExpr(d)} }`],
    ])();
  };

  const items: string[] = [];
  if (includeComments) items.push('// generated grammar program');
  items.push('type Rec = { f1: Int, f2: Int }');
  items.push('type Sum[T] =\n  | Left(T)\n  | Right(Int, T)');
  items.push('effect Eff {\n  op(Int) -> Int\n}');
  items.push('fn f0(x: Int) -> Int = x + 1');
  items.push('fn f1(x: Int, y: Int) -> Int = x + y');

  const itemCount = rng.int(2, 6);
  for (let i = 0; i < itemCount; i++) {
    const kind = rng.int(0, 2);
    if (kind === 0) {
      items.push(`${maybeComment()}let ${rng.pick(vars)} = ${genExpr(maxDepth)}`);
    } else if (kind === 1) {
      const fname = `g${i}`;
      items.push(
        rng.bool(0.5)
          ? `${maybeComment()}fn ${fname}(a, b) = ${genExpr(maxDepth - 1)}`
          : `${maybeComment()}fn ${fname}(a: Int, b: Int) -> Int {\n  ${genExpr(maxDepth - 1)}\n}`,
      );
    } else {
      items.push(`${maybeComment()}${genExpr(maxDepth - 1)}`);
    }
  }

  let src = items.join('\n\n') + '\n';
  if (opts.injectFault) {
    src = mutateSource(rng, src);
  }
  return src;
}

// ---------------------------------------------------------------------------
// Type-directed generator: guaranteed well-typed, terminating FORGE programs
// for type soundness, optimizer differential, formatter semantic preservation,
// and determinism property testing.
// ---------------------------------------------------------------------------

type SimpleType = 'Int' | 'Float' | 'Bool' | 'String' | 'Unit';

interface TypedEnv {
  Int: string[];
  Float: string[];
  Bool: string[];
  String: string[];
  Unit: string[];
}

function cloneEnv(env: TypedEnv): TypedEnv {
  return {
    Int: [...env.Int],
    Float: [...env.Float],
    Bool: [...env.Bool],
    String: [...env.String],
    Unit: [...env.Unit],
  };
}

/**
 * Generates a guaranteed well-typed, deterministic, terminating FORGE program
 * that prints deterministic output via `print(...)` and returns a final value.
 * Exercises: Int/Float/Bool/String/Unit, ADTs, Records + updates, Tuples, Lists,
 * Pipelines, Closures + var upvalues, Pattern Matching with guards, Polymorphism,
 * Algebraic Effects (single-shot, abort, bounded multi-shot, return clauses),
 * try/catch, and deterministic host effects (Random, Clock).
 */
export function generateWellTypedProgram(
  rng: Rng,
  opts: { includeEffects?: boolean; includeHostEffects?: boolean; maxDepth?: number } = {},
): string {
  const includeEffects = opts.includeEffects ?? true;
  const includeHostEffects = opts.includeHostEffects ?? true;
  const maxDepth = opts.maxDepth ?? 3;
  let tmpId = 0;
  const fresh = (prefix = 't') => `${prefix}${++tmpId}`;

  const genTypedExpr = (ty: SimpleType, env: TypedEnv, depth: number): string => {
    if (depth <= 0) {
      if (env[ty].length > 0 && rng.bool(0.55)) {
        return rng.pick(env[ty]);
      }
      switch (ty) {
        case 'Int':
          return String(rng.int(-50, 50));
        case 'Float':
          return `${rng.int(-20, 20)}.${rng.int(0, 9)}5`;
        case 'Bool':
          return rng.bool() ? 'true' : 'false';
        case 'String':
          return `"${rng.pick(['a', 'b', 'forge', '', 'hi', 'x_1'])}"`;
        case 'Unit':
          return '()';
      }
    }

    const d = depth - 1;
    // Generic control-flow constructs usable for ANY type
    const genericRoll = rng.int(0, 11);
    if (genericRoll === 0) {
      const c = genTypedExpr('Bool', env, d);
      const t = genTypedExpr(ty, env, d);
      const e = genTypedExpr(ty, env, d);
      return `(if ${c} { ${t} } else { ${e} })`;
    }
    if (genericRoll === 1) {
      // Let-binding inside block with shadowing or fresh name
      const bindTy: SimpleType = rng.pick(['Int', 'Bool', 'String', 'Float']);
      const vname = fresh('v');
      const rhs = genTypedExpr(bindTy, env, d);
      const nextEnv = cloneEnv(env);
      nextEnv[bindTy].push(vname);
      const body = genTypedExpr(ty, nextEnv, d);
      return `{\n  let ${vname} = ${rhs}\n  ${body}\n}`;
    }
    if (genericRoll === 2) {
      // Polymorphic identity call (tests let-polymorphism at every type)
      return `id(${genTypedExpr(ty, env, d)})`;
    }
    if (genericRoll === 3) {
      // Match over user ADT `Tag[T]`
      const inner = genTypedExpr(ty, env, d);
      const fallback = genTypedExpr(ty, env, d);
      const ctor = rng.bool(0.7) ? `Wrap(${inner})` : 'Empty';
      const bn = fresh('w');
      return `(match ${ctor} { Wrap(${bn}) => ${bn}, Empty => ${fallback} })`;
    }
    if (genericRoll === 4) {
      // Tuple destructuring
      const otherTy: SimpleType = rng.pick(['Int', 'Bool', 'String']);
      const e1 = genTypedExpr(ty, env, d);
      const e2 = genTypedExpr(otherTy, env, d);
      const a = fresh('ta');
      const b = fresh('tb');
      return `{ let (${a}, ${b}) = (${e1}, ${e2})\n  ${a} }`;
    }
    if (genericRoll === 5 && includeEffects) {
      // try/catch with deterministic branch
      const body = genTypedExpr(ty, env, d);
      const fallback = genTypedExpr(ty, env, d);
      const errName = fresh('e');
      if (rng.bool(0.35)) {
        return `try { if true { fail("boom") } else { ${body} } } catch ${errName} => ${fallback}`;
      }
      return `try { ${body} } catch ${errName} => ${fallback}`;
    }

    // Type-specific constructs
    switch (ty) {
      case 'Int': {
        const choice = rng.int(0, 10);
        if (choice <= 2) {
          const op = rng.pick(['+', '-', '*']);
          return `(${genTypedExpr('Int', env, d)} ${op} ${genTypedExpr('Int', env, d)})`;
        }
        if (choice === 3) {
          // Safe non-zero division/mod
          const divisor = rng.pick(['1', '2', '3', '5', '-2', '7']);
          const op = rng.pick(['/', '%']);
          return `(${genTypedExpr('Int', env, d)} ${op} ${divisor})`;
        }
        if (choice === 4) {
          return `(-(${genTypedExpr('Int', env, d)}))`;
        }
        if (choice === 5) {
          // Record creation + functional update + field read
          const x = genTypedExpr('Int', env, d);
          const y = genTypedExpr('Int', env, d);
          const nx = genTypedExpr('Int', env, d);
          const p = fresh('p');
          const q = fresh('q');
          return `{ let ${p} = Pair { x: ${x}, y: ${y} }\n  let ${q} = { ${p} with x: ${nx} }\n  ${q}.x + ${q}.y }`;
        }
        if (choice === 6) {
          // Pipeline + lambda
          const base = genTypedExpr('Int', env, d);
          const delta = rng.int(1, 9);
          return `(${base} |> add_n(${delta}) |> (fn(k) => k + 1))`;
        }
        if (choice === 7) {
          // Local var + bounded while loop + closure capture
          const limit = rng.int(1, 5);
          const acc = fresh('acc');
          const idx = fresh('idx');
          const bump = fresh('bump');
          return `{ var ${acc} = ${rng.int(0, 5)}\n  var ${idx} = 0\n  let ${bump} = fn(d: Int) -> Int { ${acc} = ${acc} + d\n    ${acc} }\n  while ${idx} < ${limit} { ${bump}(${idx})\n    ${idx} = ${idx} + 1 }\n  ${acc} }`;
        }
        if (choice === 8) {
          // Pattern matching on Int with guard
          const scrut = genTypedExpr('Int', env, d);
          const bn = fresh('m');
          return `(match ${scrut} { 0 => 100, ${bn} if ${bn} > 0 => ${bn} + 1, ${bn} => -${bn} })`;
        }
        if (choice === 9 && includeEffects) {
          // Algebraic effect: single-shot or abort or return-transform
          const mode = rng.int(0, 2);
          const k = rng.int(1, 20);
          if (mode === 0) {
            return `(handle (perform Get.get() + ${genTypedExpr('Int', env, d)}) { Get.get() => resume(${k}), return(v) => v + 1 })`;
          }
          if (mode === 1) {
            // Abort (0-shot)
            return `(handle (perform Get.get() + 999) { Get.get() => ${k} })`;
          }
          // Bounded 2-shot effect
          return `(handle (if perform Flip.flip() { ${rng.int(1, 10)} } else { ${rng.int(11, 20)} }) { Flip.flip() => resume(true) + resume(false) })`;
        }
        if (choice === 10 && includeHostEffects) {
          return rng.bool(0.5)
            ? `(perform Random.int(1, 100))`
            : `(perform Clock.now() % 1000)`;
        }
        return String(rng.int(-50, 50));
      }

      case 'Float': {
        const choice = rng.int(0, 3);
        if (choice <= 1) {
          const op = rng.pick(['+', '-', '*']);
          return `(${genTypedExpr('Float', env, d)} ${op} ${genTypedExpr('Float', env, d)})`;
        }
        if (choice === 2) {
          return `(${genTypedExpr('Float', env, d)} / ${rng.pick(['2.0', '4.0', '0.5', '-2.5'])})`;
        }
        return `(-(${genTypedExpr('Float', env, d)}))`;
      }

      case 'Bool': {
        const choice = rng.int(0, 4);
        if (choice === 0) {
          const op = rng.pick(['&&', '||', '==', '!=']);
          return `(${genTypedExpr('Bool', env, d)} ${op} ${genTypedExpr('Bool', env, d)})`;
        }
        if (choice === 1) {
          return `(!(${genTypedExpr('Bool', env, d)}))`;
        }
        if (choice === 2) {
          const op = rng.pick(['==', '!=', '<', '<=', '>', '>=']);
          return `(${genTypedExpr('Int', env, d)} ${op} ${genTypedExpr('Int', env, d)})`;
        }
        if (choice === 3) {
          const op = rng.pick(['==', '!=', '<', '<=', '>', '>=']);
          return `(${genTypedExpr('String', env, d)} ${op} ${genTypedExpr('String', env, d)})`;
        }
        return rng.bool() ? 'true' : 'false';
      }

      case 'String': {
        const choice = rng.int(0, 3);
        if (choice === 0) {
          return `(${genTypedExpr('String', env, d)} ++ ${genTypedExpr('String', env, d)})`;
        }
        if (choice === 1) {
          return `"n={${genTypedExpr('Int', env, d)}},b={${genTypedExpr('Bool', env, d)}}"`;
        }
        if (choice === 2) {
          // List pattern match producing string
          const e = genTypedExpr('String', env, d);
          const h = fresh('h');
          return `(match [${e}, "z"] { [${h}, ..rest] => ${h}, [] => "empty" })`;
        }
        return `"${rng.pick(['alpha', 'beta', 'gamma', ''])}"`;
      }

      case 'Unit': {
        if (rng.bool(0.5)) {
          return `if ${genTypedExpr('Bool', env, d)} { print(${genTypedExpr('Int', env, d)}) }`;
        }
        return '()';
      }
    }
  };

  const preamble = [
    'type Pair = { x: Int, y: Int }',
    'type Tag[T] =',
    '  | Wrap(T)',
    '  | Empty',
    'effect Get {',
    '  get() -> Int',
    '}',
    'effect Flip {',
    '  flip() -> Bool',
    '}',
    'fn id[T](v: T) -> T = v',
    'fn add_n(x: Int, n: Int) -> Int = x + n',
  ];

  const env: TypedEnv = {
    Int: [],
    Float: [],
    Bool: [],
    String: [],
    Unit: [],
  };

  const stmts: string[] = [];
  const bindings = rng.int(3, 6);
  for (let i = 0; i < bindings; i++) {
    const ty: SimpleType = rng.pick(['Int', 'Float', 'Bool', 'String']);
    const name = `b${i}`;
    const expr = genTypedExpr(ty, env, maxDepth);
    stmts.push(`let ${name}: ${ty} = ${expr}`);
    env[ty].push(name);
    stmts.push(`print(${name})`);
  }

  // Final result expression (always Int or String so result is inspectable)
  const finalTy: SimpleType = rng.pick(['Int', 'Bool', 'String']);
  const finalExpr = genTypedExpr(finalTy, env, Math.min(2, maxDepth));
  stmts.push(`let final_val = ${finalExpr}`);
  stmts.push('print(final_val)');
  stmts.push('final_val');

  return preamble.join('\n') + '\n\n' + stmts.join('\n') + '\n';
}
