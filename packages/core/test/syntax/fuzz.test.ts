import { describe, expect, it } from 'vitest';
import { walk } from '../../src/syntax/ast.js';
import { format, formatSource } from '../../src/syntax/formatter.js';
import { lex } from '../../src/syntax/lexer.js';
import { parse, parseTypeExpr } from '../../src/syntax/parser.js';
import { reconstructSource } from '../../src/syntax/tokens.js';

/** Deterministic xorshift32 PRNG for reproducible fuzzing. */
function makeRng(seed: number) {
  let s = seed | 0 || 1;
  return {
    next(): number {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return s >>> 0;
    },
    int(max: number): number {
      return this.next() % max;
    },
    pick<T>(arr: readonly T[]): T {
      return arr[this.int(arr.length)]!;
    },
  };
}

const FRAGMENTS = [
  'let', 'var', 'fn', 'type', 'effect', 'perform', 'handle', 'return',
  'try', 'catch', 'if', 'else', 'match', 'while', 'for', 'in', 'use', 'with',
  'true', 'false', '_', 'x', 'y', 'Point', 'Circle', 'Ask', 'ask', 'resume',
  '0', '42', '0xFF', '1.5', '1e-3', '"hi"', '"a {', '}"', '}, {',
  '(', ')', '[', ']', '{', '}', ',', ':', ';', '.', '..',
  '+', '++', '-', '*', '/', '%', '=', '==', '!=', '!', '<', '<=', '>', '>=',
  '&&', '||', '|', '|>', '->', '=>',
  '\n', ' ', '// comment\n', '/* c */', '/* /* nested */ */', '/* unclosed',
  '@', '#', "'", '&', '\\',
] as const;

const SEED_PROGRAMS = [
  'fn add(a: Int, b: Int) -> Int = a + b',
  'type Shape = | Circle(Float) | Rect(Float, Float)',
  'let p = Point { x: 1.0, y: 2.0 }\nlet q = { p with x: 5.0 }',
  'let msg = "hello {name}, {1 + 2}"',
  'let r = handle program() { Ask.ask(p) => resume(10), return(v) => v * 2 }',
  'match xs { [] => 0, [h, ..t] if h > 0 => h, _ => -1 }',
  'let total = [1, 2, 3] |> map(fn(x) => x * 2) |> sum',
  'try { perform Fail.fail("e") } catch m => m',
];

function checkInvariants(input: string): void {
  // 1. Lexer never throws and reconstructs source verbatim.
  const lexRes = lex(input, 'fuzz.fg');
  expect(reconstructSource(lexRes.tokens)).toBe(input);

  // 2. Parser never throws, produces unique node IDs, preserves InterpString invariant.
  const parseRes = parse(input, 'fuzz.fg');
  const ids = new Set<number>();
  walk(parseRes.ast, (node) => {
    expect(ids.has(node.id)).toBe(false);
    ids.add(node.id);
    if (node.kind === 'InterpString') {
      expect(node.strings.length).toBe(node.exprs.length + 1);
    }
  });

  // 3. Formatter never throws; if input parses cleanly, format is idempotent.
  const fmtRes = formatSource(input, 'fuzz.fg');
  if (fmtRes.ok && fmtRes.formatted !== null) {
    expect(format(fmtRes.formatted, 'fuzz.fg')).toBe(fmtRes.formatted);
  }
}

describe('fuzz: lexer, parser, and formatter never throw', () => {
  it('survives 300 random token-soup inputs', () => {
    const rng = makeRng(0x5eed1234);
    for (let i = 0; i < 300; i++) {
      const len = 1 + rng.int(40);
      let src = '';
      for (let j = 0; j < len; j++) {
        src += rng.pick(FRAGMENTS);
        if (rng.int(3) === 0) src += ' ';
      }
      checkInvariants(src);
    }
  });

  it('survives 200 random raw character/Unicode soup inputs', () => {
    const rng = makeRng(0xcafebabe);
    const alphabet =
      'abcXYZ01239_ (){}[].,:;+-*/%=!<>|&"\'\\/\n\r\t@#?~`\0🔥é';
    for (let i = 0; i < 200; i++) {
      const len = rng.int(80);
      let src = '';
      for (let j = 0; j < len; j++) {
        src += alphabet[rng.int(alphabet.length)]!;
      }
      checkInvariants(src);
    }
  });

  it('survives every prefix truncation and random mutations of valid programs', () => {
    const rng = makeRng(0xdeadbeef);
    for (const prog of SEED_PROGRAMS) {
      for (let k = 0; k <= prog.length; k++) {
        checkInvariants(prog.slice(0, k));
      }
      for (let m = 0; m < 25; m++) {
        const pos = rng.int(prog.length + 1);
        const del = rng.int(4);
        const ins = rng.pick(FRAGMENTS);
        const mutated = prog.slice(0, pos) + ins + prog.slice(pos + del);
        checkInvariants(mutated);
      }
    }
  });

  it('parseTypeExpr never throws on 150 random inputs', () => {
    const rng = makeRng(0x13579bdf);
    const typeFrags = ['fn', '[', ']', '(', ')', '->', ',', '.', 'Int', 'List', 'T', 'Map', ' ', '\n', '{', '"', '@'];
    for (let i = 0; i < 150; i++) {
      const len = rng.int(25);
      let src = '';
      for (let j = 0; j < len; j++) src += rng.pick(typeFrags);
      const res = parseTypeExpr(src);
      expect(res.type).toBeDefined();
    }
  });
});
