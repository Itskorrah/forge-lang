// Fuzz & property tests for FORGE lexer, parser, type-expression parser, and depth limits.
// Invariant: lexer, parser, and checker must NEVER throw JS exceptions on any input,
// must preserve valid spans/AST invariants, and must terminate without host stack overflow.

import { describe, expect, it } from 'vitest';
import {
  assertValidAst,
  assertValidDiagnostic,
  assertValidSpan,
  loadCapabilities,
  shouldRequire,
} from './api.js';
import {
  SEED_PROGRAMS,
  generateChaosString,
  generateGrammarProgram,
  generateTokenSoup,
  generateTypeExprSoup,
  generateValidTypeExpr,
  mutateSource,
} from './generators.js';
import { Rng, getFuzzIters, getFuzzSeed, shrinkSource } from './prng.js';

const SEED = getFuzzSeed();
const ITERS = getFuzzIters(150);

describe('fuzz infrastructure self-check', () => {
  it('prng is deterministic and shrinkSource minimizes failing inputs', () => {
    const a = new Rng(12345);
    const b = new Rng(12345);
    for (let i = 0; i < 20; i++) {
      expect(a.int(0, 1000)).toBe(b.int(0, 1000));
    }
    const shrunk = shrinkSource('let a = 1\nlet bad = @@\nlet b = 2\n', (s) => s.includes('@@'));
    expect(shrunk).toBe('@@');
  });

  it('generators produce diverse, non-empty inputs deterministically', () => {
    const rng = new Rng(SEED);
    expect(generateTokenSoup(rng, 20).length).toBeGreaterThan(0);
    expect(generateGrammarProgram(rng).length).toBeGreaterThan(20);
    expect(generateValidTypeExpr(rng, 3).length).toBeGreaterThan(0);
  });
});

describe('lexer & parser fuzzing (never throw, valid spans & AST)', () => {
  it('handles random token soup without throwing', async () => {
    const caps = await loadCapabilities();
    if (!caps.lex && !caps.parse) {
      if (shouldRequire('syntax')) {
        throw new Error('Required syntax stage (lex/parse) is not exported yet');
      }
      return;
    }

    const rng = new Rng(SEED ^ 0x1111);
    for (let i = 0; i < ITERS; i++) {
      const src = generateTokenSoup(rng, 80);
      const file = `soup_${i}.fg`;
      if (caps.lex) {
        const lexed = caps.lex(src, file);
        expect(Array.isArray(lexed.tokens)).toBe(true);
        for (const tok of lexed.tokens) {
          if (tok.span) assertValidSpan(tok.span, src, `lex(${file})`);
        }
        for (const d of lexed.diagnostics ?? []) {
          assertValidDiagnostic(d, { [file]: src }, `lex(${file})`);
        }
      }
      if (caps.parse) {
        const parsed = caps.parse(src, file);
        assertValidAst(parsed.ast, src, `parse(${file})`);
        for (const d of parsed.diagnostics) {
          assertValidDiagnostic(d, { [file]: src }, `parse(${file})`);
        }
      }
    }
  });

  it('handles arbitrary UTF-16 chaos (NULs, lone surrogates, RTL, emoji, CRLF)', async () => {
    const caps = await loadCapabilities();
    if (!caps.lex && !caps.parse) {
      if (shouldRequire('syntax')) throw new Error('syntax stage missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x2222);
    for (let i = 0; i < ITERS; i++) {
      const src = generateChaosString(rng, 180);
      const file = `chaos_${i}.fg`;
      if (caps.lex) {
        const lexed = caps.lex(src, file);
        for (const tok of lexed.tokens) {
          if (tok.span) assertValidSpan(tok.span, src, `chaos-lex(${file})`);
        }
      }
      if (caps.parse) {
        const parsed = caps.parse(src, file);
        assertValidAst(parsed.ast, src, `chaos-parse(${file})`);
        for (const d of parsed.diagnostics) {
          assertValidDiagnostic(d, { [file]: src }, `chaos-parse(${file})`);
        }
      }
    }
  });

  it('handles mutated seed programs and every prefix truncation', async () => {
    const caps = await loadCapabilities();
    if (!caps.parse) {
      if (shouldRequire('syntax')) throw new Error('parse missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x3333);
    // Prefix truncations of all seed programs (catches EOF-in-middle-of-construct bugs)
    for (let sIdx = 0; sIdx < SEED_PROGRAMS.length; sIdx++) {
      const seed = SEED_PROGRAMS[sIdx]!;
      const step = Math.max(1, Math.floor(seed.length / 40));
      for (let cut = 0; cut <= seed.length; cut += step) {
        const prefix = seed.slice(0, cut);
        const file = `trunc_${sIdx}_${cut}.fg`;
        const parsed = caps.parse(prefix, file);
        assertValidAst(parsed.ast, prefix, `trunc(${file})`);
        for (const d of parsed.diagnostics) {
          assertValidDiagnostic(d, { [file]: prefix }, `trunc(${file})`);
        }
      }
    }

    // Mutated seeds
    for (let i = 0; i < ITERS; i++) {
      const mutated = mutateSource(rng, rng.pick(SEED_PROGRAMS));
      const file = `mut_${i}.fg`;
      const parsed = caps.parse(mutated, file);
      assertValidAst(parsed.ast, mutated, `mut(${file})`);
      for (const d of parsed.diagnostics) {
        assertValidDiagnostic(d, { [file]: mutated }, `mut(${file})`);
      }
    }
  });

  it('handles grammar-generated valid and fault-injected programs', async () => {
    const caps = await loadCapabilities();
    if (!caps.parse) {
      if (shouldRequire('syntax')) throw new Error('parse missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x4444);
    const count = Math.min(ITERS, 100);
    for (let i = 0; i < count; i++) {
      const injectFault = i % 2 === 1;
      const src = generateGrammarProgram(rng, { maxDepth: 4, injectFault });
      const file = `gram_${i}.fg`;
      const parsed = caps.parse(src, file);
      assertValidAst(parsed.ast, src, `gram(${file})`);
      for (const d of parsed.diagnostics) {
        assertValidDiagnostic(d, { [file]: src }, `gram(${file})`);
      }
      if (caps.compile) {
        const comp = caps.compile({ [file]: src }, file);
        for (const d of comp.diagnostics) {
          assertValidDiagnostic(d, { [file]: src }, `compile(${file})`);
        }
      }
    }
  });

  it('handles parseTypeExpr on valid and adversarial type expressions', async () => {
    const caps = await loadCapabilities();
    if (!caps.parseTypeExpr) {
      if (shouldRequire('syntax')) throw new Error('parseTypeExpr missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x5555);
    for (let i = 0; i < ITERS; i++) {
      const src = i % 2 === 0 ? generateValidTypeExpr(rng, 5) : generateTypeExprSoup(rng);
      const res = caps.parseTypeExpr(src);
      expect(res).toBeTypeOf('object');
      expect(Array.isArray(res.diagnostics)).toBe(true);
    }

    // Deeply nested type expression must not overflow host stack
    const deepList = 'List['.repeat(600) + 'Int' + ']'.repeat(600);
    const deepFn = 'fn('.repeat(400) + 'Int' + ') -> Int'.repeat(400);
    expect(() => caps.parseTypeExpr!(deepList)).not.toThrow();
    expect(() => caps.parseTypeExpr!(deepFn)).not.toThrow();
  });

  it('survives adversarial deep nesting without host RangeError or hang', async () => {
    const caps = await loadCapabilities();
    if (!caps.parse) {
      if (shouldRequire('syntax')) throw new Error('parse missing');
      return;
    }

    const cases: Array<[string, string]> = [
      ['deep_parens', '('.repeat(1500) + '1' + ')'.repeat(1500)],
      ['deep_blocks', '{'.repeat(1500) + '1' + '}'.repeat(1500)],
      ['deep_lists', '['.repeat(1500) + '1' + ']'.repeat(1500)],
      ['deep_unary', '-'.repeat(1500) + '1'],
      ['deep_bang', '!'.repeat(1500) + 'true'],
      ['deep_if', 'if true { '.repeat(800) + '1' + ' } else { 0 }'.repeat(800)],
      ['deep_comments', '/* '.repeat(1500) + 'x' + ' */'.repeat(1500)],
      ['deep_interp', '"a{'.repeat(300) + '1' + '}"'.repeat(300)],
      ['deep_pipe', '1' + ' |> f'.repeat(1500)],
      ['deep_add', '1' + ' + 1'.repeat(1500)],
      ['deep_field', 'a' + '.b'.repeat(1500)],
      ['deep_call', 'f' + '()'.repeat(1500)],
      ['deep_type_decl', 'type T = Wrap(' + 'List['.repeat(600) + 'Int' + ']'.repeat(600) + ')'],
    ];

    for (const [name, src] of cases) {
      const start = performance.now();
      const parsed = caps.parse(src, `${name}.fg`);
      const elapsed = performance.now() - start;
      expect(parsed.ast.kind).toBe('Module');
      // Must finish well under 2 seconds (prevents quadratic/exponential parser bugs)
      expect(elapsed, `${name} took ${elapsed.toFixed(1)}ms`).toBeLessThan(2000);
      if (caps.compile) {
        const cStart = performance.now();
        const comp = caps.compile({ [`${name}.fg`]: src }, `${name}.fg`);
        expect(performance.now() - cStart).toBeLessThan(3000);
        expect(comp).toBeTypeOf('object');
      }
    }
  });
});
