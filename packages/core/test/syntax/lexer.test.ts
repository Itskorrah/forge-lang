import { describe, expect, it } from 'vitest';
import { lex, parseFloatLiteralValue, parseIntLiteralValue } from '../../src/syntax/lexer.js';
import { KEYWORDS, reconstructSource } from '../../src/syntax/tokens.js';

function kinds(src: string): string[] {
  return lex(src).tokens.map((t) => t.kind);
}

describe('lexer: basic tokens', () => {
  it('lexes all keywords and identifiers', () => {
    const kwList = [...KEYWORDS.keys()];
    const src = kwList.join(' ') + ' foo _bar _ Baz123 resume';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    for (let i = 0; i < kwList.length; i++) {
      expect(tokens[i]!.kind).toBe(KEYWORDS.get(kwList[i]!));
      expect(tokens[i]!.text).toBe(kwList[i]);
    }
    const rest = tokens.slice(kwList.length, -1);
    expect(rest.map((t) => [t.kind, t.text])).toEqual([
      ['Ident', 'foo'],
      ['Ident', '_bar'],
      ['Ident', '_'],
      ['Ident', 'Baz123'],
      ['Ident', 'resume'],
    ]);
    expect(reconstructSource(tokens)).toBe(src);
  });

  it('lexes all operators and punctuation with maximal munch', () => {
    const src = '|> || | ++ + -> - == => = != ! <= < >= > && .. . ( ) [ ] { } , : ; * / %';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(tokens.map((t) => t.kind)).toEqual([
      'PipeGt', 'PipePipe', 'Pipe',
      'PlusPlus', 'Plus',
      'Arrow', 'Minus',
      'EqEq', 'FatArrow', 'Eq',
      'BangEq', 'Bang',
      'LtEq', 'Lt',
      'GtEq', 'Gt',
      'AmpAmp',
      'DotDot', 'Dot',
      'LParen', 'RParen', 'LBracket', 'RBracket', 'LBrace', 'RBrace',
      'Comma', 'Colon', 'Semi',
      'Star', 'Slash', 'Percent',
      'Eof',
    ]);
    expect(reconstructSource(tokens)).toBe(src);
  });

  it('lexes integer and float literals including underscores, radices, and exponents', () => {
    const src = '0 42 1_000_000 0xFF 0b1010_0101 0o755 1.0 3.14159 1_000.5 1e10 1.5e-3 2E+5 9007199254740991';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    const nonEof = tokens.slice(0, -1);
    expect(nonEof.map((t) => t.kind)).toEqual([
      'Int', 'Int', 'Int', 'Int', 'Int', 'Int',
      'Float', 'Float', 'Float', 'Float', 'Float', 'Float',
      'Int',
    ]);
    expect(parseIntLiteralValue(nonEof[2]!.text)).toBe(1000000);
    expect(parseIntLiteralValue(nonEof[3]!.text)).toBe(255);
    expect(parseIntLiteralValue(nonEof[4]!.text)).toBe(0b10100101);
    expect(parseIntLiteralValue(nonEof[5]!.text)).toBe(0o755);
    expect(parseIntLiteralValue(nonEof[12]!.text)).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseFloatLiteralValue(nonEof[7]!.text)).toBeCloseTo(3.14159);
    expect(parseFloatLiteralValue(nonEof[10]!.text)).toBeCloseTo(0.0015);
    expect(reconstructSource(tokens)).toBe(src);
  });

  it('does not treat dots in field access or ranges as floats', () => {
    expect(kinds('1.abs()')).toEqual(['Int', 'Dot', 'Ident', 'LParen', 'RParen', 'Eof']);
    expect(kinds('1..10')).toEqual(['Int', 'DotDot', 'Int', 'Eof']);
  });
});

describe('lexer: strings and interpolation', () => {
  it('lexes plain strings and escape sequences', () => {
    const src = '"hello\\n\\r\\t\\\\\\"\\{\\}\\0\\u{1F525} literal }"';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(tokens[0]!.kind).toBe('String');
    expect(tokens[0]!.value).toBe('hello\n\r\t\\"{}\0🔥 literal }');
    expect(reconstructSource(tokens)).toBe(src);
  });

  it('lexes interpolated string segments', () => {
    const src = '"hello {name}, {1 + 2}!"';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(tokens.map((t) => [t.kind, t.text, t.value])).toEqual([
      ['StringStart', '"hello {', 'hello '],
      ['Ident', 'name', undefined],
      ['StringMid', '}, {', ', '],
      ['Int', '1', undefined],
      ['Plus', '+', undefined],
      ['Int', '2', undefined],
      ['StringEnd', '}!"', '!'],
      ['Eof', '', undefined],
    ]);
    expect(reconstructSource(tokens)).toBe(src);
  });

  it('tracks nested braces and nested interpolated strings inside interpolation', () => {
    const src = '"outer { { let p = Point { x: 1 }; "inner {p.x}" } } end"';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(tokens.map((t) => t.kind)).toEqual([
      'StringStart',
      'LBrace',
      'KwLet', 'Ident', 'Eq', 'Ident', 'LBrace', 'Ident', 'Colon', 'Int', 'RBrace', 'Semi',
      'StringStart', 'Ident', 'Dot', 'Ident', 'StringEnd',
      'RBrace',
      'StringEnd',
      'Eof',
    ]);
    expect(reconstructSource(tokens)).toBe(src);
  });
});

describe('lexer: comments, trivia, and spans', () => {
  it('supports nested block comments and preserves all trivia verbatim', () => {
    const src = [
      '// header comment',
      'let x = /* outer /* inner /* deep */ */ outer */ 42 // trailing',
      '/* multi',
      '   /* nested */',
      '   line */',
      'let y = x',
      '// footer',
    ].join('\n');
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(reconstructSource(tokens)).toBe(src);

    // `42` gets the trailing same-line comment
    const intTok = tokens.find((t) => t.kind === 'Int')!;
    expect(intTok.trailingTrivia.some((tr) => tr.kind === 'LineComment' && tr.text === '// trailing')).toBe(true);

    // `let` on line 6 has multiline block comment in leading trivia -> hasLeadingNewline = true
    const letY = tokens.filter((t) => t.kind === 'KwLet')[1]!;
    expect(letY.hasLeadingNewline).toBe(true);
    expect(letY.leadingTrivia.some((tr) => tr.kind === 'BlockComment')).toBe(true);

    // EOF gets the footer comment
    const eof = tokens[tokens.length - 1]!;
    expect(eof.leadingTrivia.some((tr) => tr.kind === 'LineComment' && tr.text === '// footer')).toBe(true);
  });

  it('tracks accurate spans across LF, CRLF, and CR line endings', () => {
    const src = 'let a = 1\r\nlet b = 2\rlet c = 3\n';
    const { tokens, diagnostics } = lex(src);
    expect(diagnostics).toEqual([]);
    expect(reconstructSource(tokens)).toBe(src);

    const idents = tokens.filter((t) => t.kind === 'Ident');
    expect(idents.map((t) => ({ name: t.text, line: t.span.line, col: t.span.col, endCol: t.span.endCol }))).toEqual([
      { name: 'a', line: 1, col: 5, endCol: 6 },
      { name: 'b', line: 2, col: 5, endCol: 6 },
      { name: 'c', line: 3, col: 5, endCol: 6 },
    ]);
  });
});

describe('lexer: error handling without throwing', () => {
  it('diagnoses unterminated strings, block comments, and interpolations', () => {
    const s1 = lex('"unterminated\nlet x = 1');
    expect(s1.diagnostics.some((d) => d.code === 'E0001')).toBe(true);
    expect(s1.tokens.some((t) => t.kind === 'KwLet')).toBe(true);
    expect(reconstructSource(s1.tokens)).toBe('"unterminated\nlet x = 1');

    const s2 = lex('/* outer /* inner */ still open');
    expect(s2.diagnostics.some((d) => d.code === 'E0001')).toBe(true);
    expect(reconstructSource(s2.tokens)).toBe('/* outer /* inner */ still open');

    const s3 = lex('"hello {x');
    expect(s3.diagnostics.some((d) => d.code === 'E0001')).toBe(true);
    expect(reconstructSource(s3.tokens)).toBe('"hello {x');
  });

  it('diagnoses bad escapes, malformed numbers, int overflow, and unknown chars', () => {
    const cases: [string, string][] = [
      ['"bad \\q"', 'E0002'],
      ['"bad \\u{}"', 'E0002'],
      ['"bad \\u{110000}"', 'E0002'],
      ['"bad \\u{D800}"', 'E0002'],
      ['0x', 'E0003'],
      ['0b2', 'E0003'],
      ['1.0e+', 'E0003'],
      ['1__2', 'E0003'],
      ['9007199254740992', 'E0004'],
      ['@', 'E0005'],
      ["'a'", 'E0005'],
      ['a & b', 'E0005'],
    ];
    for (const [src, expectedCode] of cases) {
      const res = lex(src);
      expect(res.diagnostics.some((d) => d.code === expectedCode), `expected ${expectedCode} for ${src}`).toBe(true);
      expect(reconstructSource(res.tokens)).toBe(src);
    }
  });
});
