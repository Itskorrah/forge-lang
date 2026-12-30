// FORGE lexical tokens and trivia.
//
// Every source character belongs to either a Token (`text`) or a Trivia item
// attached to a Token (`leadingTrivia` / `trailingTrivia`). Concatenating
// `leadingTrivia + text + trailingTrivia` across all tokens (including `Eof`)
// reproduces the original source text verbatim.

import type { Span } from '../span.js';

export type TriviaKind = 'Whitespace' | 'Newline' | 'LineComment' | 'BlockComment';

export interface Trivia {
  kind: TriviaKind;
  text: string;
  span: Span;
}

export type KeywordKind =
  | 'KwLet'
  | 'KwVar'
  | 'KwFn'
  | 'KwType'
  | 'KwEffect'
  | 'KwPerform'
  | 'KwHandle'
  | 'KwReturn'
  | 'KwTry'
  | 'KwCatch'
  | 'KwIf'
  | 'KwElse'
  | 'KwMatch'
  | 'KwWhile'
  | 'KwFor'
  | 'KwIn'
  | 'KwUse'
  | 'KwWith'
  | 'KwTrue'
  | 'KwFalse';

export type TokenKind =
  | KeywordKind
  // Literals & identifiers
  | 'Ident'
  | 'Int'
  | 'Float'
  /** Complete string literal with no interpolation: `"hello"`. */
  | 'String'
  /** Opening segment of an interpolated string, including `{`: `"hello {`. */
  | 'StringStart'
  /** Middle segment of an interpolated string, `}...{`: `}, {`. */
  | 'StringMid'
  /** Closing segment of an interpolated string, `}...`: `}!"`. */
  | 'StringEnd'
  // Delimiters & punctuation
  | 'LParen'
  | 'RParen'
  | 'LBracket'
  | 'RBracket'
  | 'LBrace'
  | 'RBrace'
  | 'Comma'
  | 'Colon'
  | 'Semi'
  | 'Dot'
  | 'DotDot'
  // Operators
  | 'Plus'
  | 'PlusPlus'
  | 'Minus'
  | 'Star'
  | 'Slash'
  | 'Percent'
  | 'Eq'
  | 'EqEq'
  | 'Bang'
  | 'BangEq'
  | 'Lt'
  | 'LtEq'
  | 'Gt'
  | 'GtEq'
  | 'AmpAmp'
  | 'PipePipe'
  | 'Pipe'
  | 'PipeGt'
  | 'Arrow'
  | 'FatArrow'
  // Special
  | 'Error'
  | 'Eof';

export interface Token {
  kind: TokenKind;
  /** Exact source text of this token (empty for `Eof`). */
  text: string;
  /** Unescaped text for String / StringStart / StringMid / StringEnd tokens. */
  value?: string;
  span: Span;
  leadingTrivia: Trivia[];
  trailingTrivia: Trivia[];
  /** True if a newline (or multiline block comment) precedes this token. */
  hasLeadingNewline: boolean;
}

export const KEYWORDS: ReadonlyMap<string, KeywordKind> = new Map<string, KeywordKind>([
  ['let', 'KwLet'],
  ['var', 'KwVar'],
  ['fn', 'KwFn'],
  ['type', 'KwType'],
  ['effect', 'KwEffect'],
  ['perform', 'KwPerform'],
  ['handle', 'KwHandle'],
  ['return', 'KwReturn'],
  ['try', 'KwTry'],
  ['catch', 'KwCatch'],
  ['if', 'KwIf'],
  ['else', 'KwElse'],
  ['match', 'KwMatch'],
  ['while', 'KwWhile'],
  ['for', 'KwFor'],
  ['in', 'KwIn'],
  ['use', 'KwUse'],
  ['with', 'KwWith'],
  ['true', 'KwTrue'],
  ['false', 'KwFalse'],
]);

export function isKeyword(kind: TokenKind): kind is KeywordKind {
  return kind.startsWith('Kw');
}

export function tokenLabel(kind: TokenKind): string {
  switch (kind) {
    case 'KwLet': return '`let`';
    case 'KwVar': return '`var`';
    case 'KwFn': return '`fn`';
    case 'KwType': return '`type`';
    case 'KwEffect': return '`effect`';
    case 'KwPerform': return '`perform`';
    case 'KwHandle': return '`handle`';
    case 'KwReturn': return '`return`';
    case 'KwTry': return '`try`';
    case 'KwCatch': return '`catch`';
    case 'KwIf': return '`if`';
    case 'KwElse': return '`else`';
    case 'KwMatch': return '`match`';
    case 'KwWhile': return '`while`';
    case 'KwFor': return '`for`';
    case 'KwIn': return '`in`';
    case 'KwUse': return '`use`';
    case 'KwWith': return '`with`';
    case 'KwTrue': return '`true`';
    case 'KwFalse': return '`false`';
    case 'Ident': return 'identifier';
    case 'Int': return 'integer literal';
    case 'Float': return 'float literal';
    case 'String':
    case 'StringStart':
    case 'StringMid':
    case 'StringEnd': return 'string literal';
    case 'LParen': return '`(`';
    case 'RParen': return '`)`';
    case 'LBracket': return '`[`';
    case 'RBracket': return '`]`';
    case 'LBrace': return '`{`';
    case 'RBrace': return '`}`';
    case 'Comma': return '`,`';
    case 'Colon': return '`:`';
    case 'Semi': return '`;`';
    case 'Dot': return '`.`';
    case 'DotDot': return '`..`';
    case 'Plus': return '`+`';
    case 'PlusPlus': return '`++`';
    case 'Minus': return '`-`';
    case 'Star': return '`*`';
    case 'Slash': return '`/`';
    case 'Percent': return '`%`';
    case 'Eq': return '`=`';
    case 'EqEq': return '`==`';
    case 'Bang': return '`!`';
    case 'BangEq': return '`!=`';
    case 'Lt': return '`<`';
    case 'LtEq': return '`<=`';
    case 'Gt': return '`>`';
    case 'GtEq': return '`>=`';
    case 'AmpAmp': return '`&&`';
    case 'PipePipe': return '`||`';
    case 'Pipe': return '`|`';
    case 'PipeGt': return '`|>`';
    case 'Arrow': return '`->`';
    case 'FatArrow': return '`=>`';
    case 'Error': return 'invalid token';
    case 'Eof': return 'end of file';
  }
}

/** Reconstruct the exact original source text from a token stream. */
export function reconstructSource(tokens: readonly Token[]): string {
  let out = '';
  for (const t of tokens) {
    for (const tr of t.leadingTrivia) out += tr.text;
    out += t.text;
    for (const tr of t.trailingTrivia) out += tr.text;
  }
  return out;
}
