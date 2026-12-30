// FORGE lexer.
//
// Features:
// - Full token set including string interpolation segments (`StringStart` /
//   `StringMid` / `StringEnd`) with arbitrary nested braces and nested
//   interpolated strings.
// - Nested block comments (`/* outer /* inner */ outer */`).
// - Preserves all whitespace and comments as leading/trailing trivia on tokens
//   so the formatter and IDE highlighter have lossless access to source text.
// - Precise UTF-16 offset + 1-based line/column spans.
// - Never throws on any input; emits `Error` tokens and `Diagnostic`s instead.

import type { Diagnostic } from '../diagnostics.js';
import { makeDiagnostic } from '../diagnostics.js';
import type { Position, Span } from '../span.js';
import { formatPos, makeSpan } from '../span.js';
import type { Token, TokenKind, Trivia } from './tokens.js';
import { KEYWORDS } from './tokens.js';

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

interface InterpFrame {
  braceDepth: number;
  openSpan: Span;
}

const MAX_SAFE_INT_BIGINT = 9007199254740991n;
const MAX_DIAGNOSTICS = 200;

export function lex(source: string, file = '<input>'): LexResult {
  return new Lexer(source, file).lexAll();
}

class Lexer {
  private offset = 0;
  private line = 1;
  private col = 1;
  private readonly len: number;
  private readonly diagnostics: Diagnostic[] = [];
  private readonly interpStack: InterpFrame[] = [];

  constructor(
    private readonly src: string,
    private readonly file: string,
  ) {
    this.len = src.length;
  }

  private pos(): Position {
    return { offset: this.offset, line: this.line, col: this.col };
  }

  private atEnd(): boolean {
    return this.offset >= this.len;
  }

  private peek(delta = 0): number {
    const i = this.offset + delta;
    return i < this.len ? this.src.charCodeAt(i) : -1;
  }

  private advance(): number {
    const c = this.src.charCodeAt(this.offset++);
    if (c === 10) {
      this.line++;
      this.col = 1;
    } else if (c === 13) {
      if (this.offset < this.len && this.src.charCodeAt(this.offset) === 10) {
        this.offset++;
      }
      this.line++;
      this.col = 1;
    } else {
      this.col++;
    }
    return c;
  }

  /** Advance one raw code unit known not to be CR/LF. */
  private bumpChar(): void {
    this.offset++;
    this.col++;
  }

  private addDiag(
    code: string,
    message: string,
    span: Span,
    extra?: { hint?: string; notes?: string[]; labels?: { span: Span; message: string }[] },
  ): void {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) return;
    this.diagnostics.push(makeDiagnostic('error', code, message, this.file, span, extra));
  }

  lexAll(): LexResult {
    const tokens: Token[] = [];

    while (true) {
      const { trivia: leadingTrivia, hasNewline } = this.scanLeadingTrivia();

      if (this.atEnd()) {
        // Report any unclosed string interpolations cleanly.
        while (this.interpStack.length > 0) {
          const frame = this.interpStack.pop()!;
          const eofPos = this.pos();
          this.addDiag(
            'E0001',
            `unterminated string interpolation opened at ${formatPos(frame.openSpan)}`,
            makeSpan(eofPos, eofPos),
            { labels: [{ span: frame.openSpan, message: 'interpolation started here' }] },
          );
        }
        const eofPos = this.pos();
        tokens.push({
          kind: 'Eof',
          text: '',
          span: makeSpan(eofPos, eofPos),
          leadingTrivia,
          trailingTrivia: [],
          hasLeadingNewline: hasNewline,
        });
        break;
      }

      const tok = this.scanToken(leadingTrivia, hasNewline);
      tok.trailingTrivia = this.scanTrailingTrivia();
      tokens.push(tok);
    }

    return { tokens, diagnostics: this.diagnostics };
  }

  // -------------------------------------------------------------- trivia

  private scanLeadingTrivia(): { trivia: Trivia[]; hasNewline: boolean } {
    const trivia: Trivia[] = [];
    let hasNewline = false;

    while (!this.atEnd()) {
      const c = this.peek();

      // Horizontal whitespace
      if (isHorizSpace(c)) {
        const start = this.pos();
        while (!this.atEnd() && isHorizSpace(this.peek())) this.bumpChar();
        const end = this.pos();
        trivia.push({ kind: 'Whitespace', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      // Newline (\n, \r\n, \r)
      if (c === 10 || c === 13) {
        const start = this.pos();
        this.advance();
        const end = this.pos();
        hasNewline = true;
        trivia.push({ kind: 'Newline', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      // Line comment //
      if (c === 47 && this.peek(1) === 47) {
        const start = this.pos();
        this.bumpChar();
        this.bumpChar();
        while (!this.atEnd() && this.peek() !== 10 && this.peek() !== 13) this.bumpChar();
        const end = this.pos();
        trivia.push({ kind: 'LineComment', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      // Block comment /* ... */ (supports nesting)
      if (c === 47 && this.peek(1) === 42) {
        const start = this.pos();
        const startLine = this.line;
        const closed = this.scanBlockCommentBody();
        const end = this.pos();
        const span = makeSpan(start, end);
        if (this.line > startLine) hasNewline = true;
        if (!closed) {
          this.addDiag('E0001', `unterminated block comment opened at ${formatPos(span)}`, span);
        }
        trivia.push({ kind: 'BlockComment', text: this.src.slice(start.offset, end.offset), span });
        continue;
      }

      break;
    }

    return { trivia, hasNewline };
  }

  /**
   * Scan same-line trailing trivia up to (not including) newline or EOF.
   * Only commits if the line actually ends here (newline or EOF); if another
   * token or multiline block comment follows on the same line, rewinds so the
   * trivia attaches to the next token's `leadingTrivia` instead.
   */
  private scanTrailingTrivia(): Trivia[] {
    const savedOffset = this.offset;
    const savedLine = this.line;
    const savedCol = this.col;
    const trivia: Trivia[] = [];

    while (!this.atEnd()) {
      const c = this.peek();

      if (isHorizSpace(c)) {
        const start = this.pos();
        while (!this.atEnd() && isHorizSpace(this.peek())) this.bumpChar();
        const end = this.pos();
        trivia.push({ kind: 'Whitespace', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      if (c === 47 && this.peek(1) === 47) {
        const start = this.pos();
        this.bumpChar();
        this.bumpChar();
        while (!this.atEnd() && this.peek() !== 10 && this.peek() !== 13) this.bumpChar();
        const end = this.pos();
        trivia.push({ kind: 'LineComment', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      if (c === 47 && this.peek(1) === 42) {
        const start = this.pos();
        const startLine = this.line;
        const closed = this.scanBlockCommentBody();
        if (!closed || this.line > startLine) {
          // Multiline or unterminated: let scanLeadingTrivia handle it cleanly.
          this.offset = savedOffset;
          this.line = savedLine;
          this.col = savedCol;
          return [];
        }
        const end = this.pos();
        trivia.push({ kind: 'BlockComment', text: this.src.slice(start.offset, end.offset), span: makeSpan(start, end) });
        continue;
      }

      // If we hit a newline or EOF, this trailing trivia terminates the line.
      if (c === 10 || c === 13) {
        return trivia;
      }

      // Another token appears later on the same line -> rewind.
      this.offset = savedOffset;
      this.line = savedLine;
      this.col = savedCol;
      return [];
    }

    // Reached EOF: keep trailing trivia.
    return trivia;
  }

  /** Consumes `/* ... * /` with nesting. Returns true if properly terminated. */
  private scanBlockCommentBody(): boolean {
    this.bumpChar(); // /
    this.bumpChar(); // *
    let depth = 1;
    while (!this.atEnd() && depth > 0) {
      const c = this.peek();
      if (c === 47 && this.peek(1) === 42) {
        this.bumpChar();
        this.bumpChar();
        depth++;
      } else if (c === 42 && this.peek(1) === 47) {
        this.bumpChar();
        this.bumpChar();
        depth--;
      } else {
        this.advance();
      }
    }
    return depth === 0;
  }

  // -------------------------------------------------------------- tokens

  private scanToken(leadingTrivia: Trivia[], hasLeadingNewline: boolean): Token {
    const start = this.pos();
    const c = this.peek();

    // Closing brace of an active string interpolation resumes the string.
    if (c === 125 /* } */ && this.interpStack.length > 0) {
      const top = this.interpStack[this.interpStack.length - 1]!;
      if (top.braceDepth === 0) {
        this.interpStack.pop();
        return this.scanString(false, start, leadingTrivia, hasLeadingNewline);
      }
      top.braceDepth--;
      this.bumpChar();
      return this.makeToken('RBrace', start, leadingTrivia, hasLeadingNewline);
    }

    if (c === 123 /* { */) {
      if (this.interpStack.length > 0) {
        this.interpStack[this.interpStack.length - 1]!.braceDepth++;
      }
      this.bumpChar();
      return this.makeToken('LBrace', start, leadingTrivia, hasLeadingNewline);
    }

    if (c === 125 /* } */) {
      this.bumpChar();
      return this.makeToken('RBrace', start, leadingTrivia, hasLeadingNewline);
    }

    // String literal
    if (c === 34 /* " */) {
      return this.scanString(true, start, leadingTrivia, hasLeadingNewline);
    }

    // Identifier or keyword
    if (isIdentStart(c)) {
      return this.scanIdent(start, leadingTrivia, hasLeadingNewline);
    }

    // Number literal
    if (isDigit(c)) {
      return this.scanNumber(start, leadingTrivia, hasLeadingNewline);
    }

    // Operators & punctuation
    this.bumpChar();
    switch (c) {
      case 40: return this.makeToken('LParen', start, leadingTrivia, hasLeadingNewline);
      case 41: return this.makeToken('RParen', start, leadingTrivia, hasLeadingNewline);
      case 91: return this.makeToken('LBracket', start, leadingTrivia, hasLeadingNewline);
      case 93: return this.makeToken('RBracket', start, leadingTrivia, hasLeadingNewline);
      case 44: return this.makeToken('Comma', start, leadingTrivia, hasLeadingNewline);
      case 58: return this.makeToken('Colon', start, leadingTrivia, hasLeadingNewline);
      case 59: return this.makeToken('Semi', start, leadingTrivia, hasLeadingNewline);
      case 42: return this.makeToken('Star', start, leadingTrivia, hasLeadingNewline);
      case 47: return this.makeToken('Slash', start, leadingTrivia, hasLeadingNewline);
      case 37: return this.makeToken('Percent', start, leadingTrivia, hasLeadingNewline);
      case 46: // . or ..
        if (this.peek() === 46) {
          this.bumpChar();
          return this.makeToken('DotDot', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Dot', start, leadingTrivia, hasLeadingNewline);
      case 43: // + or ++
        if (this.peek() === 43) {
          this.bumpChar();
          return this.makeToken('PlusPlus', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Plus', start, leadingTrivia, hasLeadingNewline);
      case 45: // - or ->
        if (this.peek() === 62) {
          this.bumpChar();
          return this.makeToken('Arrow', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Minus', start, leadingTrivia, hasLeadingNewline);
      case 61: // =, ==, =>
        if (this.peek() === 61) {
          this.bumpChar();
          return this.makeToken('EqEq', start, leadingTrivia, hasLeadingNewline);
        }
        if (this.peek() === 62) {
          this.bumpChar();
          return this.makeToken('FatArrow', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Eq', start, leadingTrivia, hasLeadingNewline);
      case 33: // ! or !=
        if (this.peek() === 61) {
          this.bumpChar();
          return this.makeToken('BangEq', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Bang', start, leadingTrivia, hasLeadingNewline);
      case 60: // < or <=
        if (this.peek() === 61) {
          this.bumpChar();
          return this.makeToken('LtEq', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Lt', start, leadingTrivia, hasLeadingNewline);
      case 62: // > or >=
        if (this.peek() === 61) {
          this.bumpChar();
          return this.makeToken('GtEq', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Gt', start, leadingTrivia, hasLeadingNewline);
      case 38: // &&
        if (this.peek() === 38) {
          this.bumpChar();
          return this.makeToken('AmpAmp', start, leadingTrivia, hasLeadingNewline);
        }
        {
          const tok = this.makeToken('Error', start, leadingTrivia, hasLeadingNewline);
          this.addDiag('E0005', "unexpected character '&'", tok.span, {
            hint: "logical AND uses '&&'",
          });
          return tok;
        }
      case 124: // |, ||, |>
        if (this.peek() === 124) {
          this.bumpChar();
          return this.makeToken('PipePipe', start, leadingTrivia, hasLeadingNewline);
        }
        if (this.peek() === 62) {
          this.bumpChar();
          return this.makeToken('PipeGt', start, leadingTrivia, hasLeadingNewline);
        }
        return this.makeToken('Pipe', start, leadingTrivia, hasLeadingNewline);
      default: {
        // Consume full surrogate pair if present so we don't split UTF-16 pairs.
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = this.peek();
          if (next >= 0xdc00 && next <= 0xdfff) this.bumpChar();
        }
        const tok = this.makeToken('Error', start, leadingTrivia, hasLeadingNewline);
        const hint = c === 39 ? 'FORGE strings use double quotes "..."' : undefined;
        this.addDiag('E0005', `unexpected character ${JSON.stringify(tok.text)}`, tok.span, hint ? { hint } : undefined);
        return tok;
      }
    }
  }

  private scanIdent(start: Position, leadingTrivia: Trivia[], hasLeadingNewline: boolean): Token {
    while (!this.atEnd() && isIdentContinue(this.peek())) this.bumpChar();
    const end = this.pos();
    const text = this.src.slice(start.offset, end.offset);
    const kind: TokenKind = KEYWORDS.get(text) ?? 'Ident';
    return {
      kind,
      text,
      span: makeSpan(start, end),
      leadingTrivia,
      trailingTrivia: [],
      hasLeadingNewline,
    };
  }

  private scanNumber(start: Position, leadingTrivia: Trivia[], hasLeadingNewline: boolean): Token {
    // Check radix prefix: 0x, 0b, 0o
    if (this.peek() === 48 /* 0 */) {
      const next = this.peek(1);
      if (next === 120 || next === 88) {
        return this.scanRadixInt(start, 16, isHexDigit, 'hexadecimal', leadingTrivia, hasLeadingNewline);
      }
      if (next === 98 || next === 66) {
        return this.scanRadixInt(start, 2, isBinDigit, 'binary', leadingTrivia, hasLeadingNewline);
      }
      if (next === 111 || next === 79) {
        return this.scanRadixInt(start, 8, isOctDigit, 'octal', leadingTrivia, hasLeadingNewline);
      }
    }

    // Decimal digits
    this.consumeDigits(isDigit);
    let isFloat = false;
    let malformed = false;

    // Fractional part: only if '.' is followed by a digit (so `1.abs()` and `1..2` stay intact).
    if (this.peek() === 46 /* . */ && isDigit(this.peek(1))) {
      isFloat = true;
      if (this.src.charCodeAt(this.offset - 1) === 95 /* _ */) {
        malformed = true;
      }
      this.bumpChar(); // .
      this.consumeDigits(isDigit);
    }

    // Exponent part: e/E [+-]? digits
    if (this.peek() === 101 || this.peek() === 69) {
      isFloat = true;
      if (this.src.charCodeAt(this.offset - 1) === 95 /* _ */) {
        malformed = true;
      }
      this.bumpChar(); // e/E
      if (this.peek() === 43 || this.peek() === 45) this.bumpChar();
      const expStart = this.offset;
      this.consumeDigits(isDigit);
      if (this.offset === expStart || this.src.charCodeAt(expStart) === 95) {
        malformed = true;
      }
    }

    const end = this.pos();
    const span = makeSpan(start, end);
    const text = this.src.slice(start.offset, end.offset);

    if (text.endsWith('_') || text.includes('__')) {
      malformed = true;
    }

    if (malformed) {
      this.addDiag('E0003', `malformed number literal '${text}'`, span);
      return {
        kind: isFloat ? 'Float' : 'Int',
        text,
        span,
        leadingTrivia,
        trailingTrivia: [],
        hasLeadingNewline,
      };
    }

    if (!isFloat) {
      const clean = text.replace(/_/g, '');
      try {
        if (BigInt(clean) > MAX_SAFE_INT_BIGINT) {
          this.addDiag('E0004', `integer literal '${text}' exceeds safe 53-bit integer range`, span);
        }
      } catch {
        this.addDiag('E0003', `malformed integer literal '${text}'`, span);
      }
    }

    return {
      kind: isFloat ? 'Float' : 'Int',
      text,
      span,
      leadingTrivia,
      trailingTrivia: [],
      hasLeadingNewline,
    };
  }

  private scanRadixInt(
    start: Position,
    radix: number,
    pred: (c: number) => boolean,
    label: string,
    leadingTrivia: Trivia[],
    hasLeadingNewline: boolean,
  ): Token {
    this.bumpChar(); // 0
    this.bumpChar(); // x/b/o
    const digitsStart = this.offset;
    let digitCount = 0;
    while (!this.atEnd()) {
      const c = this.peek();
      if (pred(c)) {
        this.bumpChar();
        digitCount++;
      } else if (c === 95 /* _ */) {
        this.bumpChar();
      } else {
        break;
      }
    }
    const end = this.pos();
    const span = makeSpan(start, end);
    const text = this.src.slice(start.offset, end.offset);
    const digitsText = this.src.slice(digitsStart, end.offset);

    if (digitCount === 0 || digitsText.endsWith('_') || digitsText.includes('__')) {
      this.addDiag('E0003', `malformed ${label} integer literal '${text}'`, span);
    } else {
      const clean = digitsText.replace(/_/g, '');
      const prefix = radix === 16 ? '0x' : radix === 8 ? '0o' : '0b';
      try {
        if (BigInt(prefix + clean) > MAX_SAFE_INT_BIGINT) {
          this.addDiag('E0004', `integer literal '${text}' exceeds safe 53-bit integer range`, span);
        }
      } catch {
        this.addDiag('E0003', `malformed ${label} integer literal '${text}'`, span);
      }
    }

    return {
      kind: 'Int',
      text,
      span,
      leadingTrivia,
      trailingTrivia: [],
      hasLeadingNewline,
    };
  }

  private consumeDigits(pred: (c: number) => boolean): void {
    while (!this.atEnd()) {
      const c = this.peek();
      if (pred(c) || c === 95 /* _ */) this.bumpChar();
      else break;
    }
  }

  /**
   * Scan either the opening of a string (`isStart = true`, starts at `"`) or
   * the continuation after an interpolation expression (`isStart = false`, starts at `}`).
   */
  private scanString(
    isStart: boolean,
    start: Position,
    leadingTrivia: Trivia[],
    hasLeadingNewline: boolean,
  ): Token {
    this.bumpChar(); // consume opening `"` or closing `}` of interpolation
    let value = '';

    while (!this.atEnd()) {
      const c = this.peek();

      // Closing quote
      if (c === 34 /* " */) {
        this.bumpChar();
        const end = this.pos();
        const kind: TokenKind = isStart ? 'String' : 'StringEnd';
        return {
          kind,
          text: this.src.slice(start.offset, end.offset),
          value,
          span: makeSpan(start, end),
          leadingTrivia,
          trailingTrivia: [],
          hasLeadingNewline,
        };
      }

      // Interpolation start `{`
      if (c === 123 /* { */) {
        this.bumpChar();
        const end = this.pos();
        const span = makeSpan(start, end);
        this.interpStack.push({ braceDepth: 0, openSpan: span });
        const kind: TokenKind = isStart ? 'StringStart' : 'StringMid';
        return {
          kind,
          text: this.src.slice(start.offset, end.offset),
          value,
          span,
          leadingTrivia,
          trailingTrivia: [],
          hasLeadingNewline,
        };
      }

      // Unescaped newline terminates the string with an error so recovery stays on track.
      if (c === 10 || c === 13) {
        const end = this.pos();
        const span = makeSpan(start, end);
        this.addDiag('E0001', 'unterminated string literal', span, {
          hint: 'use `\\n` for a newline inside a string',
        });
        return {
          kind: isStart ? 'String' : 'StringEnd',
          text: this.src.slice(start.offset, end.offset),
          value,
          span,
          leadingTrivia,
          trailingTrivia: [],
          hasLeadingNewline,
        };
      }

      // Escape sequence
      if (c === 92 /* \ */) {
        value += this.scanEscape();
        continue;
      }

      this.bumpChar();
      value += String.fromCharCode(c);
    }

    // Reached EOF without closing quote.
    const end = this.pos();
    const span = makeSpan(start, end);
    this.addDiag('E0001', 'unterminated string literal', span);
    return {
      kind: isStart ? 'String' : 'StringEnd',
      text: this.src.slice(start.offset, end.offset),
      value,
      span,
      leadingTrivia,
      trailingTrivia: [],
      hasLeadingNewline,
    };
  }

  private scanEscape(): string {
    const escStart = this.pos();
    this.bumpChar(); // \
    if (this.atEnd() || this.peek() === 10 || this.peek() === 13) {
      const end = this.pos();
      this.addDiag('E0002', 'incomplete escape sequence at end of string', makeSpan(escStart, end));
      return '\\';
    }
    const ch = this.peek();
    this.bumpChar();
    switch (ch) {
      case 110: return '\n'; // \n
      case 114: return '\r'; // \r
      case 116: return '\t'; // \t
      case 92: return '\\';  // \\
      case 34: return '"';   // \"
      case 123: return '{';  // \{
      case 125: return '}';  // \}
      case 48: return '\0';  // \0
      case 117: {            // \u{XXXX}
        if (this.peek() !== 123 /* { */) {
          const end = this.pos();
          this.addDiag('E0002', 'expected `{` after `\\u` in unicode escape', makeSpan(escStart, end), {
            hint: 'write unicode escapes as `\\u{1F525}`',
          });
          return 'u';
        }
        this.bumpChar(); // {
        const hexStart = this.offset;
        while (!this.atEnd() && isHexDigit(this.peek())) this.bumpChar();
        const hex = this.src.slice(hexStart, this.offset);
        if (this.peek() === 125 /* } */) {
          this.bumpChar();
        } else {
          const end = this.pos();
          this.addDiag('E0002', 'unterminated unicode escape sequence', makeSpan(escStart, end));
          return '';
        }
        if (hex.length === 0 || hex.length > 6) {
          const end = this.pos();
          this.addDiag('E0002', `invalid unicode escape \`\\u{${hex}}\``, makeSpan(escStart, end));
          return '';
        }
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          const end = this.pos();
          this.addDiag('E0002', `unicode code point U+${hex.toUpperCase()} is out of range`, makeSpan(escStart, end));
          return '';
        }
        return String.fromCodePoint(cp);
      }
      default: {
        const end = this.pos();
        const escaped = String.fromCharCode(ch);
        this.addDiag('E0002', `unknown escape sequence \`\\${escaped}\``, makeSpan(escStart, end), {
          hint: 'valid escapes are \\n, \\r, \\t, \\\\, \\", \\{, \\}, \\0, and \\u{...}',
        });
        return escaped;
      }
    }
  }

  private makeToken(
    kind: TokenKind,
    start: Position,
    leadingTrivia: Trivia[],
    hasLeadingNewline: boolean,
  ): Token {
    const end = this.pos();
    return {
      kind,
      text: this.src.slice(start.offset, end.offset),
      span: makeSpan(start, end),
      leadingTrivia,
      trailingTrivia: [],
      hasLeadingNewline,
    };
  }
}

function isHorizSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 12 || c === 11;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isHexDigit(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function isBinDigit(c: number): boolean {
  return c === 48 || c === 49;
}

function isOctDigit(c: number): boolean {
  return c >= 48 && c <= 55;
}

function isIdentStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isIdentContinue(c: number): boolean {
  return isIdentStart(c) || isDigit(c);
}

/** Parse a FORGE integer token text (decimal, 0x, 0b, 0o with optional `_`) to a JS number. */
export function parseIntLiteralValue(raw: string): number {
  const clean = raw.replace(/_/g, '');
  if (clean.startsWith('0x') || clean.startsWith('0X')) return Number.parseInt(clean.slice(2), 16);
  if (clean.startsWith('0b') || clean.startsWith('0B')) return Number.parseInt(clean.slice(2), 2);
  if (clean.startsWith('0o') || clean.startsWith('0O')) return Number.parseInt(clean.slice(2), 8);
  return Number(clean);
}

/** Parse a FORGE float token text (with optional `_`) to a JS number. */
export function parseFloatLiteralValue(raw: string): number {
  return Number(raw.replace(/_/g, ''));
}
