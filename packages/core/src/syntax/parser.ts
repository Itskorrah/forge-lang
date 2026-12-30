// FORGE parser — hand-written recursive descent + Pratt expression parser.
//
// Expression Precedence Table (lowest to highest):
// ┌───────┬──────────────────────────────────┬───────────────┬────────────────────────────┐
// │ Prec  │ Operators                        │ Associativity │ Category                   │
// ├───────┼──────────────────────────────────┼───────────────┼────────────────────────────┤
// │   1   │ |>                               │ left          │ pipeline                   │
// │   2   │ ||                               │ left          │ logical OR                 │
// │   3   │ &&                               │ left          │ logical AND                │
// │   4   │ ==  !=                           │ left          │ equality                   │
// │   5   │ <   <=  >   >=                   │ left          │ comparison                 │
// │   6   │ ++                               │ left          │ concatenation (String/List)│
// │   7   │ +   -                            │ left          │ additive                   │
// │   8   │ *   /   %                        │ left          │ multiplicative             │
// │   9   │ -   !                            │ prefix (right)│ unary negation / NOT       │
// │  10   │ f(…)  e.field  Type { … }        │ postfix (left)│ call, field, record lit    │
// │  11   │ literals, idents, (), [], {},    │ atom          │ primary expressions        │
// │       │ if, match, fn, perform, handle,  │               │                            │
// │       │ try, while, for                  │               │                            │
// └───────┴──────────────────────────────────┴───────────────┴────────────────────────────┘
//
// Newline sensitivity rules:
// - Statements in blocks and top-level items are separated by newlines or `;`.
// - Postfix `(` (call) and `{` (record literal) NEVER cross a newline, so
//   `let a = f(x)\n(a + 1)` parses as two statements, not `(f(x))(a + 1)`.
// - Binary `-` does NOT cross a newline outside `(...)` / `[...]`, so
//   `let x = 1\n-y` parses as `let x = 1` followed by `-y`.
// - `|>`, `.`, and all other binary operators (`||`, `&&`, `==`, `!=`, `<`,
//   `<=`, `>`, `>=`, `++`, `+`, `*`, `/`, `%`) DO continue across newlines, so
//   multiline pipelines (`xs\n  |> map(f)\n  |> sum`) work naturally.
// - Inside `if`/`while`/`for`/`match`/`handle` headers, record literals are
//   disabled (`allowRecordLit = false`) so `if Ready { ... }` parses `{ ... }`
//   as the body block rather than a record literal.
//
// Guarantees:
// - Never throws on any input; recovers at sync points and emits multiple
//   diagnostics with contextual open-delimiter locations.
// - Depth-limited against adversarial nesting (`maxDepth`, default 256).
// - Every AST node gets a unique integer `id` starting at `opts.idBase ?? 1`.

import type { Diagnostic, DiagnosticLabel } from '../diagnostics.js';
import { makeDiagnostic } from '../diagnostics.js';
import type { Span } from '../span.js';
import { formatPos, joinSpans, spanEnd } from '../span.js';
import type {
  AssignStmt,
  BinaryOp,
  Block,
  EffectDecl,
  EffectOp,
  EffectOpParam,
  ErrorNode,
  Expr,
  FieldDef,
  FieldInit,
  FieldPat,
  FnDecl,
  FnType,
  For,
  Handle,
  HandlerClause,
  If,
  Item,
  Lambda,
  LetStmt,
  Match,
  MatchArm,
  Module,
  Name,
  Param,
  Pattern,
  Perform,
  RecordDef,
  ReturnClause,
  Stmt,
  Try,
  TypeDecl,
  TypeExpr,
  UseDecl,
  Variant,
  VariantsDef,
  While,
} from './ast.js';
import { lex, parseFloatLiteralValue, parseIntLiteralValue } from './lexer.js';
import type { Token, TokenKind } from './tokens.js';
import { tokenLabel } from './tokens.js';

export interface ParseOptions {
  /** Starting node id (default 1). Pass `prev.nextId` for multi-file uniqueness. */
  idBase?: number;
  /** Maximum recursive nesting depth (default 256). */
  maxDepth?: number;
}

export interface ParseResult {
  ast: Module;
  diagnostics: Diagnostic[];
  tokens: Token[];
  nextId: number;
}

export interface ParseTypeExprResult {
  type: TypeExpr;
  diagnostics: Diagnostic[];
  tokens: Token[];
  nextId: number;
}

const DEFAULT_MAX_DEPTH = 256;
const MAX_DIAGNOSTICS = 200;

export function parse(source: string, file = '<input>', opts: ParseOptions = {}): ParseResult {
  const { tokens, diagnostics } = lex(source, file);
  const parser = new Parser(tokens, file, diagnostics, opts.idBase ?? 1, opts.maxDepth ?? DEFAULT_MAX_DEPTH);
  const ast = parser.parseModule();
  return { ast, diagnostics: parser.diagnostics, tokens, nextId: parser.currentNextId() };
}

/**
 * Parse a standalone FORGE type expression (e.g. `fn[T](List[T], fn(T) -> Bool) -> List[T]`).
 * Used for native signatures and type queries.
 */
export function parseTypeExpr(
  source: string,
  file = '<type>',
  opts: ParseOptions = {},
): ParseTypeExprResult {
  const { tokens, diagnostics } = lex(source, file);
  const parser = new Parser(tokens, file, diagnostics, opts.idBase ?? 1, opts.maxDepth ?? DEFAULT_MAX_DEPTH);
  const type = parser.parseStandaloneTypeExpr();
  return { type, diagnostics: parser.diagnostics, tokens, nextId: parser.currentNextId() };
}

function infixBindingPower(kind: TokenKind): { prec: number; op?: BinaryOp; isPipe?: boolean } | null {
  switch (kind) {
    case 'PipeGt': return { prec: 1, isPipe: true };
    case 'PipePipe': return { prec: 2, op: '||' };
    case 'AmpAmp': return { prec: 3, op: '&&' };
    case 'EqEq': return { prec: 4, op: '==' };
    case 'BangEq': return { prec: 4, op: '!=' };
    case 'Lt': return { prec: 5, op: '<' };
    case 'LtEq': return { prec: 5, op: '<=' };
    case 'Gt': return { prec: 5, op: '>' };
    case 'GtEq': return { prec: 5, op: '>=' };
    case 'PlusPlus': return { prec: 6, op: '++' };
    case 'Plus': return { prec: 7, op: '+' };
    case 'Minus': return { prec: 7, op: '-' };
    case 'Star': return { prec: 8, op: '*' };
    case 'Slash': return { prec: 8, op: '/' };
    case 'Percent': return { prec: 8, op: '%' };
    default: return null;
  }
}

const UNARY_PREC = 9;

function isUpperIdent(name: string): boolean {
  if (name.length === 0) return false;
  const c = name.charCodeAt(0);
  return c >= 65 && c <= 90;
}

class Parser {
  private pos = 0;
  private idCounter: number;
  private depth = 0;
  private groupingDepth = 0;
  private lastErrorPos = -1;
  private depthOverflowReported = false;
  readonly diagnostics: Diagnostic[];

  constructor(
    private readonly tokens: Token[],
    private readonly file: string,
    lexDiagnostics: Diagnostic[],
    idBase: number,
    private readonly maxDepth: number,
  ) {
    this.idCounter = idBase;
    this.diagnostics = [...lexDiagnostics];
  }

  currentNextId(): number {
    return this.idCounter;
  }

  private nextId(): number {
    return this.idCounter++;
  }

  private get cur(): Token {
    return this.tokens[this.pos] ?? this.tokens[this.tokens.length - 1]!;
  }

  private prev(): Token {
    return this.tokens[Math.max(0, this.pos - 1)]!;
  }

  private peek(delta = 1): Token {
    const idx = Math.min(this.pos + delta, this.tokens.length - 1);
    return this.tokens[idx]!;
  }

  private at(kind: TokenKind): boolean {
    return this.cur.kind === kind;
  }

  private atAny(...kinds: TokenKind[]): boolean {
    return kinds.includes(this.cur.kind);
  }

  private bump(): Token {
    const tok = this.cur;
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  private eat(kind: TokenKind): Token | null {
    if (this.cur.kind === kind) return this.bump();
    return null;
  }

  private error(
    code: string,
    message: string,
    span: Span = this.cur.span,
    extra: { labels?: DiagnosticLabel[]; notes?: string[]; hint?: string } = {},
  ): void {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) return;
    // Suppress cascading duplicate diagnostics at the exact same token position.
    if (this.lastErrorPos === this.pos && code !== 'E0102' && code !== 'E0199') return;
    this.lastErrorPos = this.pos;
    this.diagnostics.push(makeDiagnostic('error', code, message, this.file, span, extra));
  }

  private errorNode(span: Span = this.cur.span): ErrorNode {
    return { kind: 'Error', id: this.nextId(), span };
  }

  private expect(kind: TokenKind, context?: string): Token | null {
    if (this.cur.kind === kind) return this.bump();
    const expected = tokenLabel(kind);
    const got = tokenLabel(this.cur.kind);
    const suffix = context ? ` ${context}` : '';
    this.error('E0107', `expected ${expected}${suffix}, found ${got}`, this.cur.span);
    return null;
  }

  private expectClose(closeKind: TokenKind, what: string, openTok: Token): Token | null {
    if (this.cur.kind === closeKind) return this.bump();
    const expected = tokenLabel(closeKind);
    const got = tokenLabel(this.cur.kind);
    this.error(
      'E0102',
      `expected ${expected} to close ${what} opened at ${formatPos(openTok.span)}, found ${got}`,
      this.cur.span,
      { labels: [{ span: openTok.span, message: `${what} opened here` }] },
    );
    return null;
  }

  private expectName(what = 'identifier'): Name {
    if (this.cur.kind === 'Ident') {
      const tok = this.bump();
      return { kind: 'Name', id: this.nextId(), span: tok.span, name: tok.text };
    }
    if (this.cur.kind === 'Error') {
      const tok = this.bump();
      return { kind: 'Name', id: this.nextId(), span: tok.span, name: '' };
    }
    this.error('E0104', `expected ${what}, found ${tokenLabel(this.cur.kind)}`, this.cur.span);
    return { kind: 'Name', id: this.nextId(), span: this.cur.span, name: '' };
  }

  private enterDepth(): boolean {
    this.depth++;
    if (this.depth > this.maxDepth) {
      if (!this.depthOverflowReported) {
        this.depthOverflowReported = true;
        this.error('E0199', `maximum nesting depth (${this.maxDepth}) exceeded`, this.cur.span);
      }
      return false;
    }
    return true;
  }

  private leaveDepth(): void {
    this.depth--;
  }

  private withGrouping<T>(fn: () => T): T {
    this.groupingDepth++;
    try {
      return fn();
    } finally {
      this.groupingDepth--;
    }
  }

  /** Reset groupingDepth inside brace-delimited statement/clause containers (fixes F-001). */
  private withResetGrouping<T>(fn: () => T): T {
    const saved = this.groupingDepth;
    this.groupingDepth = 0;
    try {
      return fn();
    } finally {
      this.groupingDepth = saved;
    }
  }

  // -------------------------------------------------------------- module

  parseModule(): Module {
    const startSpan = this.cur.span;
    const items: Item[] = [];

    while (!this.at('Eof')) {
      while (this.eat('Semi')) {
        /* skip stray semicolons */
      }
      if (this.at('Eof')) break;

      const before = this.pos;
      const item = this.parseItem();
      items.push(item);

      if (this.pos === before && !this.at('Eof')) {
        if (!this.at('Error')) {
          this.error('E0101', `unexpected ${tokenLabel(this.cur.kind)}`, this.cur.span);
        }
        this.bump();
        continue;
      }

      // Consume optional statement separator(s)
      if (this.at('Semi')) {
        while (this.eat('Semi')) {
          /* allow multiple */
        }
      } else if (!this.at('Eof') && !this.cur.hasLeadingNewline && !itemEndsWithBrace(item)) {
        // Recover cleanly when two items appear on the same line without `;`
        this.error('E0107', `expected newline or \`;\` after item, found ${tokenLabel(this.cur.kind)}`, this.cur.span);
        this.syncTopLevel();
      }
    }

    const endSpan = items.length > 0 ? items[items.length - 1]!.span : startSpan;
    const span = items.length > 0 ? joinSpans(items[0]!.span, endSpan) : startSpan;
    return { kind: 'Module', id: this.nextId(), span, file: this.file, items };
  }

  parseStandaloneTypeExpr(): TypeExpr {
    const ty = this.parseTypeExpr();
    if (!this.at('Eof')) {
      this.error(
        'E0114',
        `unexpected trailing ${tokenLabel(this.cur.kind)} after type expression`,
        this.cur.span,
      );
    }
    return ty;
  }

  private parseItem(): Item {
    switch (this.cur.kind) {
      case 'KwUse':
        return this.parseUseDecl();
      case 'KwType':
        return this.parseTypeDecl();
      case 'KwEffect':
        return this.parseEffectDecl();
      case 'KwFn':
        if (this.peek(1).kind !== 'LParen') {
          return this.parseFnDecl();
        }
        return this.parseStmt();
      default:
        return this.parseStmt();
    }
  }

  private syncTopLevel(): void {
    while (!this.at('Eof')) {
      if (this.cur.hasLeadingNewline) return;
      if (this.eat('Semi')) return;
      if (this.atAny('KwFn', 'KwType', 'KwEffect', 'KwUse', 'KwLet', 'KwVar')) return;
      this.bump();
    }
  }

  private syncStmt(): void {
    let braceDepth = 0;
    while (!this.at('Eof')) {
      if (braceDepth === 0) {
        if (this.cur.hasLeadingNewline) return;
        if (this.eat('Semi')) return;
        if (this.at('RBrace')) return;
        if (this.atAny('KwLet', 'KwVar', 'KwFn', 'KwType', 'KwEffect', 'KwUse')) return;
      }
      if (this.at('LBrace')) braceDepth++;
      else if (this.at('RBrace') && braceDepth > 0) braceDepth--;
      this.bump();
    }
  }

  // -------------------------------------------------------------- declarations

  private parseUseDecl(): UseDecl {
    const startTok = this.bump(); // `use`
    const path: Name[] = [this.expectName('module name')];
    let imports: Name[] | null = null;
    let endSpan = path[0]!.span;

    while (this.eat('Dot')) {
      if (this.at('LBrace')) {
        const openBrace = this.bump();
        imports = [];
        while (!this.at('RBrace') && !this.at('Eof')) {
          const before = this.pos;
          imports.push(this.expectName('imported name'));
          if (this.pos === before) {
            this.bump();
            continue;
          }
          if (this.eat('Comma')) continue;
          if (this.at('RBrace') || this.at('Eof')) break;
          if (this.cur.hasLeadingNewline) continue;
          this.error('E0107', `expected \`,\` or \`}\` in import list, found ${tokenLabel(this.cur.kind)}`);
        }
        const closeBrace = this.expectClose('RBrace', 'import list', openBrace);
        endSpan = closeBrace ? closeBrace.span : this.prev().span;
        break;
      }
      const seg = this.expectName('module segment');
      path.push(seg);
      endSpan = seg.span;
    }

    return { kind: 'UseDecl', id: this.nextId(), span: joinSpans(startTok.span, endSpan), path, imports };
  }

  private parseTypeParams(): Name[] {
    if (!this.at('LBracket')) return [];
    const open = this.bump();
    const params: Name[] = [];
    while (!this.at('RBracket') && !this.at('Eof')) {
      const before = this.pos;
      params.push(this.expectName('type parameter'));
      if (this.eat('Comma')) continue;
      if (this.at('RBracket') || this.at('Eof')) break;
      this.error('E0107', `expected \`,\` or \`]\` in type parameter list, found ${tokenLabel(this.cur.kind)}`);
      if (this.pos === before) this.bump();
    }
    this.expectClose('RBracket', 'type parameter list', open);
    return params;
  }

  private parseParamList(context = 'parameter list'): Param[] {
    const open = this.expect('LParen', `to start ${context}`);
    if (!open) return [];
    const params: Param[] = [];
    this.withGrouping(() => {
      while (!this.at('RParen') && !this.at('Eof')) {
        const before = this.pos;
        const name = this.expectName('parameter name');
        let type: TypeExpr | null = null;
        if (this.eat('Colon')) {
          type = this.parseTypeExpr();
        }
        const span = type ? joinSpans(name.span, type.span) : name.span;
        params.push({ kind: 'Param', id: this.nextId(), span, name, type });
        if (this.eat('Comma')) continue;
        if (this.at('RParen') || this.at('Eof')) break;
        this.error('E0107', `expected \`,\` or \`)\` in ${context}, found ${tokenLabel(this.cur.kind)}`);
        if (this.pos === before) this.bump();
      }
      this.expectClose('RParen', context, open);
    });
    return params;
  }

  private parseFnDecl(): FnDecl {
    const startTok = this.bump(); // `fn`
    const name = this.expectName('function name');
    const typeParams = this.parseTypeParams();
    const params = this.parseParamList('function parameter list');
    let returnType: TypeExpr | null = null;
    if (this.eat('Arrow')) {
      returnType = this.parseTypeExpr();
    }

    let body: Expr;
    let exprBody: boolean;
    if (this.eat('Eq')) {
      exprBody = true;
      body = this.parseExpr(0, true);
    } else if (this.at('LBrace')) {
      exprBody = false;
      body = this.parseBlock();
    } else {
      exprBody = true;
      this.error('E0112', `expected \`=\` or \`{\` for function body, found ${tokenLabel(this.cur.kind)}`);
      body = this.errorNode(this.cur.span);
    }

    return {
      kind: 'FnDecl',
      id: this.nextId(),
      span: joinSpans(startTok.span, body.span),
      name,
      typeParams,
      params,
      returnType,
      body,
      exprBody,
    };
  }

  private parseTypeDecl(): TypeDecl {
    const startTok = this.bump(); // `type`
    const name = this.expectName('type name');
    const typeParams = this.parseTypeParams();
    this.expect('Eq', 'in type declaration');

    let def: VariantsDef | RecordDef | ErrorNode;
    if (this.at('LBrace')) {
      def = this.parseRecordDef();
    } else {
      def = this.parseVariantsDef();
    }

    return {
      kind: 'TypeDecl',
      id: this.nextId(),
      span: joinSpans(startTok.span, def.span),
      name,
      typeParams,
      def,
    };
  }

  private parseRecordDef(): RecordDef {
    const open = this.bump(); // `{`
    const fields: FieldDef[] = [];
    while (!this.at('RBrace') && !this.at('Eof')) {
      const before = this.pos;
      const fname = this.expectName('field name');
      this.expect('Colon', 'after record field name');
      const ftype = this.parseTypeExpr();
      fields.push({ kind: 'FieldDef', id: this.nextId(), span: joinSpans(fname.span, ftype.span), name: fname, type: ftype });
      if (this.pos === before) {
        this.bump();
        continue;
      }
      if (this.eat('Comma')) continue;
      if (this.at('RBrace') || this.at('Eof')) break;
      if (this.cur.hasLeadingNewline) continue;
      this.error('E0107', `expected \`,\` or newline between record fields, found ${tokenLabel(this.cur.kind)}`);
    }
    const close = this.expectClose('RBrace', 'record type', open);
    const endSpan = close ? close.span : this.prev().span;
    return { kind: 'RecordDef', id: this.nextId(), span: joinSpans(open.span, endSpan), fields };
  }

  private parseVariantsDef(): VariantsDef | ErrorNode {
    const leadingPipe = this.eat('Pipe');
    if (!this.at('Ident')) {
      this.error('E0104', `expected variant name or \`{\` in type declaration, found ${tokenLabel(this.cur.kind)}`);
      return this.errorNode(leadingPipe ? leadingPipe.span : this.cur.span);
    }

    const variants: Variant[] = [this.parseVariant()];
    while (this.eat('Pipe')) {
      variants.push(this.parseVariant());
    }

    const startSpan = leadingPipe ? leadingPipe.span : variants[0]!.span;
    const endSpan = variants[variants.length - 1]!.span;
    return { kind: 'VariantsDef', id: this.nextId(), span: joinSpans(startSpan, endSpan), variants };
  }

  private parseVariant(): Variant {
    const name = this.expectName('variant name');
    const fields: TypeExpr[] = [];
    let endSpan = name.span;

    // Only treat `(` as variant payload when on the same line, so a following
    // top-level parenthesized expression isn't swallowed.
    if (this.at('LParen') && !this.cur.hasLeadingNewline) {
      const open = this.bump();
      this.withGrouping(() => {
        while (!this.at('RParen') && !this.at('Eof')) {
          const before = this.pos;
          fields.push(this.parseTypeExpr());
          if (this.eat('Comma')) continue;
          if (this.at('RParen') || this.at('Eof')) break;
          this.error('E0107', `expected \`,\` or \`)\` in variant fields, found ${tokenLabel(this.cur.kind)}`);
          if (this.pos === before) this.bump();
        }
        const close = this.expectClose('RParen', 'variant payload', open);
        endSpan = close ? close.span : this.prev().span;
      });
    }

    return { kind: 'Variant', id: this.nextId(), span: joinSpans(name.span, endSpan), name, fields };
  }

  private parseEffectDecl(): EffectDecl {
    const startTok = this.bump(); // `effect`
    const name = this.expectName('effect name');
    const typeParams = this.parseTypeParams();
    const open = this.expect('LBrace', 'to start effect body');
    const ops: EffectOp[] = [];
    let endSpan = name.span;

    if (open) {
      while (!this.at('RBrace') && !this.at('Eof')) {
        const before = this.pos;
        ops.push(this.parseEffectOp());
        if (this.pos === before) {
          this.bump();
          continue;
        }
        if (this.eat('Comma') || this.eat('Semi')) continue;
        if (this.at('RBrace') || this.at('Eof')) break;
        if (this.cur.hasLeadingNewline) continue;
        this.error('E0107', `expected \`,\` or newline between effect operations, found ${tokenLabel(this.cur.kind)}`);
      }
      const close = this.expectClose('RBrace', 'effect declaration', open);
      endSpan = close ? close.span : this.prev().span;
    }

    return {
      kind: 'EffectDecl',
      id: this.nextId(),
      span: joinSpans(startTok.span, endSpan),
      name,
      typeParams,
      ops,
    };
  }

  private parseEffectOp(): EffectOp {
    const name = this.expectName('effect operation name');
    const typeParams = this.parseTypeParams();
    const open = this.expect('LParen', 'for effect operation parameters');
    const params: EffectOpParam[] = [];
    if (open) {
      this.withGrouping(() => {
        while (!this.at('RParen') && !this.at('Eof')) {
          const before = this.pos;
          let pname: Name | null = null;
          if (this.at('Ident') && this.peek(1).kind === 'Colon') {
            pname = this.expectName('parameter name');
            this.bump(); // `:`
          }
          const ptype = this.parseTypeExpr();
          const span = pname ? joinSpans(pname.span, ptype.span) : ptype.span;
          params.push({ kind: 'EffectOpParam', id: this.nextId(), span, name: pname, type: ptype });
          if (this.eat('Comma')) continue;
          if (this.at('RParen') || this.at('Eof')) break;
          this.error('E0107', `expected \`,\` or \`)\` in effect operation parameters, found ${tokenLabel(this.cur.kind)}`);
          if (this.pos === before) this.bump();
        }
        this.expectClose('RParen', 'effect operation parameters', open);
      });
    }
    this.expect('Arrow', 'before effect operation return type');
    const returnType = this.parseTypeExpr();
    return {
      kind: 'EffectOp',
      id: this.nextId(),
      span: joinSpans(name.span, returnType.span),
      name,
      typeParams,
      params,
      returnType,
    };
  }

  // -------------------------------------------------------------- statements

  private parseStmt(): Stmt {
    if (this.at('KwLet') || this.at('KwVar')) {
      return this.parseLetStmt();
    }
    if (this.at('KwFn') && this.peek(1).kind !== 'LParen') {
      return this.parseFnDecl();
    }
    if (this.at('Error')) {
      const tok = this.bump();
      return this.errorNode(tok.span);
    }

    const expr = this.parseExpr(0, true);
    if (this.at('Eq') && !this.cur.hasLeadingNewline) {
      return this.finishAssignStmt(expr);
    }
    return { kind: 'ExprStmt', id: this.nextId(), span: expr.span, expr };
  }

  private finishAssignStmt(lhs: Expr): AssignStmt | ErrorNode {
    this.bump(); // `=`
    const value = this.parseExpr(0, true);
    const fullSpan = joinSpans(lhs.span, value.span);
    if (lhs.kind === 'Ident') {
      return { kind: 'AssignStmt', id: this.nextId(), span: fullSpan, target: lhs, value };
    }
    const hint =
      lhs.kind === 'Field'
        ? 'records are immutable; use functional update `{ rec with field: value }`'
        : undefined;
    this.error(
      'E0108',
      'invalid assignment target; only mutable `var` variables can be assigned',
      lhs.span,
      hint ? { hint } : {},
    );
    return this.errorNode(fullSpan);
  }

  private parseLetStmt(): LetStmt {
    const kw = this.bump(); // `let` or `var`
    const mutable = kw.kind === 'KwVar';
    const pattern = this.parsePattern();
    if (mutable && pattern.kind !== 'BindPat' && pattern.kind !== 'Error') {
      this.error('E0109', 'mutable `var` binding requires a simple variable name', pattern.span);
    }
    let type: TypeExpr | null = null;
    if (this.eat('Colon')) {
      type = this.parseTypeExpr();
    }
    this.expect('Eq', `in \`${kw.text}\` binding`);
    const value = this.parseExpr(0, true);
    return {
      kind: 'LetStmt',
      id: this.nextId(),
      span: joinSpans(kw.span, value.span),
      mutable,
      pattern,
      type,
      value,
    };
  }

  // -------------------------------------------------------------- blocks

  private parseBlock(): Block {
    if (!this.at('LBrace')) {
      this.error('E0113', `expected \`{\` to start block, found ${tokenLabel(this.cur.kind)}`);
      return { kind: 'Block', id: this.nextId(), span: this.cur.span, stmts: [], tail: null };
    }
    const open = this.bump();
    if (!this.enterDepth()) {
      const close = this.eat('RBrace');
      return { kind: 'Block', id: this.nextId(), span: close ? joinSpans(open.span, close.span) : open.span, stmts: [], tail: null };
    }
    try {
      return this.withResetGrouping(() => this.finishBlock(open, []));
    } finally {
      this.leaveDepth();
    }
  }

  /**
   * Parse either `{ stmts... tail }` (Block) or `{ base with f: v, ... }` (RecordUpdate).
   */
  private parseBlockOrRecordUpdate(): Expr {
    const open = this.bump(); // `{`
    if (!this.enterDepth()) {
      return this.errorNode(open.span);
    }
    try {
      return this.withResetGrouping(() => {
        if (this.at('RBrace')) {
          const close = this.bump();
          return { kind: 'Block', id: this.nextId(), span: joinSpans(open.span, close.span), stmts: [], tail: null };
        }

        // Statements that cannot start a RecordUpdate base expression:
        if (
          this.atAny('KwLet', 'KwVar', 'Semi') ||
          (this.at('KwFn') && this.peek(1).kind !== 'LParen')
        ) {
          return this.finishBlock(open, []);
        }

        const firstExpr = this.parseExpr(0, true);

        // `{ base with field: val, ... }`
        if (this.eat('KwWith')) {
          const fields = this.parseFieldInitList(open, 'record update');
          if (fields.fields.length === 0) {
            this.error('E0104', 'expected at least one field in record update', open.span);
          }
          return {
            kind: 'RecordUpdate',
            id: this.nextId(),
            span: joinSpans(open.span, fields.endSpan),
            base: firstExpr,
            fields: fields.fields,
          };
        }

        // Otherwise it's a Block whose first item is either AssignStmt or ExprStmt/tail.
        let firstStmt: Stmt;
        if (this.at('Eq') && !this.cur.hasLeadingNewline) {
          firstStmt = this.finishAssignStmt(firstExpr);
        } else {
          firstStmt = { kind: 'ExprStmt', id: this.nextId(), span: firstExpr.span, expr: firstExpr };
        }

        const hadSemi = this.eat('Semi') !== null;
        if (hadSemi) {
          while (this.eat('Semi')) {
            /* skip extra semis */
          }
          return this.finishBlock(open, [firstStmt]);
        }

        if (this.at('RBrace')) {
          const close = this.bump();
          if (firstStmt.kind === 'ExprStmt') {
            return { kind: 'Block', id: this.nextId(), span: joinSpans(open.span, close.span), stmts: [], tail: firstStmt.expr };
          }
          return { kind: 'Block', id: this.nextId(), span: joinSpans(open.span, close.span), stmts: [firstStmt], tail: null };
        }

        if (!this.at('Eof') && !this.cur.hasLeadingNewline && !itemEndsWithBrace(firstStmt)) {
          this.error('E0107', `expected newline, \`;\`, or \`}\` in block, found ${tokenLabel(this.cur.kind)}`);
          this.syncStmt();
        }
        return this.finishBlock(open, [firstStmt]);
      });
    } finally {
      this.leaveDepth();
    }
  }

  private finishBlock(open: Token, initialStmts: Stmt[]): Block {
    const stmts: Stmt[] = [...initialStmts];
    let tail: Expr | null = null;

    while (!this.at('RBrace') && !this.at('Eof')) {
      while (this.eat('Semi')) {
        /* skip empty semicolons */
      }
      if (this.at('RBrace') || this.at('Eof')) break;

      const before = this.pos;
      const stmt = this.parseStmt();

      if (this.pos === before && !this.at('Eof')) {
        if (!this.at('Error')) {
          this.error('E0101', `unexpected ${tokenLabel(this.cur.kind)} in block`, this.cur.span);
        }
        this.bump();
        continue;
      }

      if (this.at('Semi')) {
        while (this.eat('Semi')) {
          /* explicit `;` keeps stmt as statement (tail stays null if closing next) */
        }
        stmts.push(stmt);
        continue;
      }

      if (this.at('RBrace')) {
        if (stmt.kind === 'ExprStmt') {
          tail = stmt.expr;
        } else {
          stmts.push(stmt);
        }
        break;
      }

      stmts.push(stmt);
      if (!this.at('Eof') && !this.cur.hasLeadingNewline && !itemEndsWithBrace(stmt)) {
        this.error('E0107', `expected newline, \`;\`, or \`}\` in block, found ${tokenLabel(this.cur.kind)}`);
        this.syncStmt();
      }
    }

    const close = this.expectClose('RBrace', 'block', open);
    const endSpan = close ? close.span : this.prev().span;
    return { kind: 'Block', id: this.nextId(), span: joinSpans(open.span, endSpan), stmts, tail };
  }

  // -------------------------------------------------------------- expressions (Pratt)

  private parseExpr(minPrec = 0, allowRecordLit = true): Expr {
    if (!this.enterDepth()) {
      return this.errorNode(this.cur.span);
    }
    try {
      let left = this.parsePrefix(allowRecordLit);
      left = this.parsePostfix(left, allowRecordLit);

      while (true) {
        const info = infixBindingPower(this.cur.kind);
        if (!info || info.prec < minPrec) break;

        // Binary `-` must not cross a newline outside grouping delimiters, so
        // `let x = 1\n-y` is two statements.
        if (this.cur.kind === 'Minus' && this.cur.hasLeadingNewline && this.groupingDepth === 0) {
          break;
        }

        this.bump(); // operator
        const right = this.parseExpr(info.prec + 1, allowRecordLit);

        if (info.isPipe) {
          left = {
            kind: 'Pipe',
            id: this.nextId(),
            span: joinSpans(left.span, right.span),
            value: left,
            target: right,
          };
        } else {
          left = {
            kind: 'Binary',
            id: this.nextId(),
            span: joinSpans(left.span, right.span),
            op: info.op!,
            left,
            right,
          };
        }
      }

      return left;
    } finally {
      this.leaveDepth();
    }
  }

  private parsePrefix(allowRecordLit: boolean): Expr {
    if (this.at('Minus') || this.at('Bang')) {
      const opTok = this.bump();
      const op = opTok.kind === 'Minus' ? '-' : '!';
      const operand = this.parseExpr(UNARY_PREC, allowRecordLit);
      return {
        kind: 'Unary',
        id: this.nextId(),
        span: joinSpans(opTok.span, operand.span),
        op,
        operand,
      };
    }
    return this.parseAtom();
  }

  private parsePostfix(expr: Expr, allowRecordLit: boolean): Expr {
    let left = expr;

    while (true) {
      // Call `f(a, b)` — `(` must be on the same line as callee.
      if (this.at('LParen') && !this.cur.hasLeadingNewline) {
        const open = this.bump();
        const args: Expr[] = [];
        let endSpan = open.span;
        this.withGrouping(() => {
          while (!this.at('RParen') && !this.at('Eof')) {
            const before = this.pos;
            args.push(this.parseExpr(0, true));
            if (this.eat('Comma')) continue;
            if (this.at('RParen') || this.at('Eof')) break;
            this.error('E0107', `expected \`,\` or \`)\` in argument list, found ${tokenLabel(this.cur.kind)}`);
            if (this.pos === before) this.bump();
          }
          const close = this.expectClose('RParen', 'argument list', open);
          endSpan = close ? close.span : this.prev().span;
        });
        left = { kind: 'Call', id: this.nextId(), span: joinSpans(left.span, endSpan), callee: left, args };
        continue;
      }

      // Field access `e.field` (allowed across newlines for chaining).
      if (this.eat('Dot')) {
        const name = this.expectName('field name');
        left = { kind: 'Field', id: this.nextId(), span: joinSpans(left.span, name.span), target: left, name };
        continue;
      }

      // Record literal `Point { x: 1.0, y: 2.0 }` or `geometry.Point { ... }`.
      if (allowRecordLit && this.at('LBrace') && !this.cur.hasLeadingNewline) {
        let qualifier: Name | null = null;
        let typeName: Name | null = null;
        if (left.kind === 'Ident' && isUpperIdent(left.name)) {
          typeName = { kind: 'Name', id: left.id, span: left.span, name: left.name };
        } else if (left.kind === 'Field' && left.target.kind === 'Ident' && isUpperIdent(left.name.name)) {
          qualifier = { kind: 'Name', id: left.target.id, span: left.target.span, name: left.target.name };
          typeName = left.name;
        }
        if (typeName) {
          const open = this.bump(); // `{`
          const { fields, endSpan } = this.parseFieldInitList(open, 'record literal');
          left = {
            kind: 'RecordLit',
            id: this.nextId(),
            span: joinSpans(left.span, endSpan),
            qualifier,
            typeName,
            fields,
          };
          continue;
        }
      }

      break;
    }

    return left;
  }

  private parseFieldInitList(open: Token, what: string): { fields: FieldInit[]; endSpan: Span } {
    const fields: FieldInit[] = [];
    while (!this.at('RBrace') && !this.at('Eof')) {
      const before = this.pos;
      const fname = this.expectName('field name');
      let value: Expr;
      let shorthand: boolean;
      if (this.eat('Colon')) {
        shorthand = false;
        value = this.parseExpr(0, true);
      } else {
        shorthand = true;
        value = { kind: 'Ident', id: this.nextId(), span: fname.span, name: fname.name };
      }
      fields.push({
        kind: 'FieldInit',
        id: this.nextId(),
        span: joinSpans(fname.span, value.span),
        name: fname,
        value,
        shorthand,
      });
      if (this.pos === before) {
        this.bump();
        continue;
      }
      if (this.eat('Comma')) continue;
      if (this.at('RBrace') || this.at('Eof')) break;
      if (this.cur.hasLeadingNewline) continue;
      this.error('E0107', `expected \`,\` or \`}\` in ${what}, found ${tokenLabel(this.cur.kind)}`);
    }
    const close = this.expectClose('RBrace', what, open);
    return { fields, endSpan: close ? close.span : this.prev().span };
  }

  private parseAtom(): Expr {
    const tok = this.cur;

    switch (tok.kind) {
      case 'Int': {
        this.bump();
        return { kind: 'IntLit', id: this.nextId(), span: tok.span, value: parseIntLiteralValue(tok.text), raw: tok.text };
      }
      case 'Float': {
        this.bump();
        return { kind: 'FloatLit', id: this.nextId(), span: tok.span, value: parseFloatLiteralValue(tok.text), raw: tok.text };
      }
      case 'String': {
        this.bump();
        return { kind: 'StringLit', id: this.nextId(), span: tok.span, value: tok.value ?? '' };
      }
      case 'StringStart':
        return this.parseInterpString();
      case 'KwTrue':
      case 'KwFalse': {
        this.bump();
        return { kind: 'BoolLit', id: this.nextId(), span: tok.span, value: tok.kind === 'KwTrue' };
      }
      case 'Ident': {
        this.bump();
        return { kind: 'Ident', id: this.nextId(), span: tok.span, name: tok.text };
      }
      case 'LParen':
        return this.parseParenOrTuple();
      case 'LBracket':
        return this.parseListLit();
      case 'LBrace':
        return this.parseBlockOrRecordUpdate();
      case 'KwIf':
        return this.parseIf();
      case 'KwMatch':
        return this.parseMatch();
      case 'KwFn':
        return this.parseLambda();
      case 'KwPerform':
        return this.parsePerform();
      case 'KwHandle':
        return this.parseHandle();
      case 'KwTry':
        return this.parseTry();
      case 'KwWhile':
        return this.parseWhile();
      case 'KwFor':
        return this.parseFor();
      case 'Error': {
        this.bump();
        return this.errorNode(tok.span);
      }
      default: {
        this.error('E0103', `expected expression, found ${tokenLabel(tok.kind)}`, tok.span);
        return this.errorNode(tok.span);
      }
    }
  }

  private parseInterpString(): Expr {
    const startTok = this.bump(); // `StringStart`
    const strings: string[] = [startTok.value ?? ''];
    const exprs: Expr[] = [];
    let endSpan = startTok.span;

    while (true) {
      if (this.at('StringMid') || this.at('StringEnd')) {
        this.error('E0103', 'expected expression inside string interpolation', this.cur.span);
        exprs.push(this.errorNode(this.cur.span));
      } else if (this.at('Eof')) {
        exprs.push(this.errorNode(this.cur.span));
        strings.push('');
        endSpan = this.cur.span;
        break;
      } else {
        exprs.push(this.withGrouping(() => this.parseExpr(0, true)));
      }

      if (this.at('StringMid')) {
        const mid = this.bump();
        strings.push(mid.value ?? '');
        endSpan = mid.span;
        continue;
      }
      if (this.at('StringEnd')) {
        const end = this.bump();
        strings.push(end.value ?? '');
        endSpan = end.span;
        break;
      }

      // Stray tokens before closing `}` of interpolation.
      this.error(
        'E0102',
        `expected \`}\` to close string interpolation opened at ${formatPos(startTok.span)}, found ${tokenLabel(this.cur.kind)}`,
        this.cur.span,
        { labels: [{ span: startTok.span, message: 'interpolation opened here' }] },
      );
      while (!this.at('StringMid') && !this.at('StringEnd') && !this.at('Eof')) {
        this.bump();
      }
      if (this.at('StringMid')) {
        const mid = this.bump();
        strings.push(mid.value ?? '');
        endSpan = mid.span;
        continue;
      }
      if (this.at('StringEnd')) {
        const end = this.bump();
        strings.push(end.value ?? '');
        endSpan = end.span;
      } else {
        strings.push('');
        endSpan = this.cur.span;
      }
      break;
    }

    return {
      kind: 'InterpString',
      id: this.nextId(),
      span: joinSpans(startTok.span, endSpan),
      strings,
      exprs,
    };
  }

  private parseParenOrTuple(): Expr {
    const open = this.bump(); // `(`
    if (this.at('RParen')) {
      const close = this.bump();
      return { kind: 'UnitLit', id: this.nextId(), span: joinSpans(open.span, close.span) };
    }

    return this.withGrouping(() => {
      const first = this.parseExpr(0, true);
      if (this.eat('Comma')) {
        const elements: Expr[] = [first];
        while (!this.at('RParen') && !this.at('Eof')) {
          const before = this.pos;
          elements.push(this.parseExpr(0, true));
          if (this.eat('Comma')) continue;
          if (this.at('RParen') || this.at('Eof')) break;
          this.error('E0107', `expected \`,\` or \`)\` in tuple, found ${tokenLabel(this.cur.kind)}`);
          if (this.pos === before) this.bump();
        }
        const close = this.expectClose('RParen', 'tuple', open);
        const endSpan = close ? close.span : this.prev().span;
        if (elements.length < 2) {
          this.error('E0110', '1-element tuples are not supported', joinSpans(open.span, endSpan));
          return first;
        }
        return { kind: 'TupleLit', id: this.nextId(), span: joinSpans(open.span, endSpan), elements };
      }

      this.expectClose('RParen', 'parenthesized expression', open);
      return first;
    });
  }

  private parseListLit(): Expr {
    const open = this.bump(); // `[`
    const elements: Expr[] = [];
    let endSpan = open.span;
    this.withGrouping(() => {
      while (!this.at('RBracket') && !this.at('Eof')) {
        const before = this.pos;
        elements.push(this.parseExpr(0, true));
        if (this.eat('Comma')) continue;
        if (this.at('RBracket') || this.at('Eof')) break;
        this.error('E0107', `expected \`,\` or \`]\` in list literal, found ${tokenLabel(this.cur.kind)}`);
        if (this.pos === before) this.bump();
      }
      const close = this.expectClose('RBracket', 'list literal', open);
      endSpan = close ? close.span : this.prev().span;
    });
    return { kind: 'ListLit', id: this.nextId(), span: joinSpans(open.span, endSpan), elements };
  }

  private parseIf(): If {
    interface IfPart {
      startSpan: Span;
      cond: Expr;
      then: Block;
    }
    const parts: IfPart[] = [];
    let finalElse: Block | null = null;

    while (true) {
      const startTok = this.bump(); // `if`
      const cond = this.parseExpr(0, false);
      const then = this.parseBlock();
      parts.push({ startSpan: startTok.span, cond, then });
      if (this.eat('KwElse')) {
        if (this.at('KwIf')) continue;
        finalElse = this.parseBlock();
      }
      break;
    }

    let node: If | Block | null = finalElse;
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]!;
      const endSpan: Span = node ? node.span : part.then.span;
      node = {
        kind: 'If',
        id: this.nextId(),
        span: joinSpans(part.startSpan, endSpan),
        cond: part.cond,
        then: part.then,
        elseBranch: node,
      };
    }
    return node as If;
  }

  private parseMatch(): Match {
    const startTok = this.bump(); // `match`
    const scrutinee = this.parseExpr(0, false);
    const open = this.expect('LBrace', 'to start match arms');
    const arms: MatchArm[] = [];
    let endSpan = scrutinee.span;

    if (open) {
      this.withResetGrouping(() => {
        while (!this.at('RBrace') && !this.at('Eof')) {
          const before = this.pos;
          this.eat('Pipe'); // optional leading `|`
          const pattern = this.parsePattern();
          let guard: Expr | null = null;
          if (this.eat('KwIf')) {
            guard = this.parseExpr(0, true);
          }
          if (!this.eat('FatArrow')) {
            if (this.at('Arrow')) {
              const arrow = this.bump();
              this.error('E0107', 'expected `=>` in match arm, found `->`', arrow.span, {
                hint: 'match arms use `=>`, not `->`',
              });
            } else {
              this.expect('FatArrow', 'in match arm');
            }
          }
          const body = this.parseExpr(0, true);
          arms.push({
            kind: 'MatchArm',
            id: this.nextId(),
            span: joinSpans(pattern.span, body.span),
            pattern,
            guard,
            body,
          });
          if (this.pos === before) {
            this.bump();
            continue;
          }
          if (this.eat('Comma')) continue;
          if (this.at('RBrace') || this.at('Eof')) break;
          if (this.cur.hasLeadingNewline || body.kind === 'Block') continue;
          this.error('E0107', `expected \`,\` or newline between match arms, found ${tokenLabel(this.cur.kind)}`);
        }
        const close = this.expectClose('RBrace', 'match expression', open);
        endSpan = close ? close.span : this.prev().span;
      });
    }

    return { kind: 'Match', id: this.nextId(), span: joinSpans(startTok.span, endSpan), scrutinee, arms };
  }

  private parseLambda(): Lambda {
    const startTok = this.bump(); // `fn`
    const params = this.parseParamList('lambda parameter list');
    let returnType: TypeExpr | null = null;
    if (this.eat('Arrow')) {
      returnType = this.parseTypeExpr();
    }

    let body: Expr;
    let exprBody: boolean;
    if (this.eat('FatArrow')) {
      exprBody = true;
      body = this.parseExpr(0, true);
    } else if (this.at('LBrace')) {
      exprBody = false;
      body = this.parseBlock();
    } else {
      exprBody = true;
      this.error('E0112', `expected \`=>\` or \`{\` for lambda body, found ${tokenLabel(this.cur.kind)}`);
      body = this.errorNode(this.cur.span);
    }

    return {
      kind: 'Lambda',
      id: this.nextId(),
      span: joinSpans(startTok.span, body.span),
      params,
      returnType,
      body,
      exprBody,
    };
  }

  private parsePerform(): Perform {
    const startTok = this.bump(); // `perform`
    const effect = this.expectName('effect name');
    this.expect('Dot', 'between effect name and operation name');
    const op = this.expectName('effect operation name');
    const open = this.expect('LParen', 'for effect operation arguments');
    const args: Expr[] = [];
    let endSpan = op.span;
    if (open) {
      this.withGrouping(() => {
        while (!this.at('RParen') && !this.at('Eof')) {
          const before = this.pos;
          args.push(this.parseExpr(0, true));
          if (this.eat('Comma')) continue;
          if (this.at('RParen') || this.at('Eof')) break;
          this.error('E0107', `expected \`,\` or \`)\` in \`perform\` arguments, found ${tokenLabel(this.cur.kind)}`);
          if (this.pos === before) this.bump();
        }
        const close = this.expectClose('RParen', '`perform` argument list', open);
        endSpan = close ? close.span : this.prev().span;
      });
    }
    return {
      kind: 'Perform',
      id: this.nextId(),
      span: joinSpans(startTok.span, endSpan),
      effect,
      op,
      args,
    };
  }

  private parseHandle(): Handle {
    const startTok = this.bump(); // `handle`
    const body = this.parseExpr(0, false);
    const open = this.expect('LBrace', 'to start handler clauses');
    const clauses: HandlerClause[] = [];
    let returnClause: ReturnClause | null = null;
    let endSpan = body.span;

    if (open) {
      this.withResetGrouping(() => {
        while (!this.at('RBrace') && !this.at('Eof')) {
          const before = this.pos;

          if (this.at('KwReturn')) {
            const retTok = this.bump();
            let param: Param;
            if (this.at('LParen')) {
              const pOpen = this.bump();
              const pname = this.expectName('return parameter name');
              let ptype: TypeExpr | null = null;
              if (this.eat('Colon')) ptype = this.parseTypeExpr();
              this.expectClose('RParen', '`return` clause parameter', pOpen);
              param = {
                kind: 'Param',
                id: this.nextId(),
                span: ptype ? joinSpans(pname.span, ptype.span) : pname.span,
                name: pname,
                type: ptype,
              };
            } else {
              const pname = this.expectName('return parameter name');
              param = { kind: 'Param', id: this.nextId(), span: pname.span, name: pname, type: null };
            }
            this.expect('FatArrow', 'in `return` handler clause');
            const rBody = this.parseExpr(0, true);
            const rc: ReturnClause = {
              kind: 'ReturnClause',
              id: this.nextId(),
              span: joinSpans(retTok.span, rBody.span),
              param,
              body: rBody,
            };
            if (returnClause) {
              this.error('E0111', 'duplicate `return` clause in `handle` expression', rc.span, {
                labels: [{ span: returnClause.span, message: 'previous `return` clause here' }],
              });
            } else {
              returnClause = rc;
            }
            if (this.eat('Comma')) continue;
            if (this.at('RBrace') || this.at('Eof')) break;
            if (this.cur.hasLeadingNewline || rBody.kind === 'Block') continue;
            this.error('E0107', `expected \`,\` or newline between handler clauses, found ${tokenLabel(this.cur.kind)}`);
            if (this.pos === before) this.bump();
            continue;
          }

          const effect = this.expectName('effect name or `return`');
          this.expect('Dot', 'between effect and operation in handler clause');
          const op = this.expectName('effect operation name');
          const params = this.parseParamList('handler clause parameter list');
          this.expect('FatArrow', 'in handler clause');
          const cBody = this.parseExpr(0, true);
          clauses.push({
            kind: 'HandlerClause',
            id: this.nextId(),
            span: joinSpans(effect.span, cBody.span),
            effect,
            op,
            params,
            body: cBody,
          });

          if (this.pos === before) {
            this.bump();
            continue;
          }
          if (this.eat('Comma')) continue;
          if (this.at('RBrace') || this.at('Eof')) break;
          if (this.cur.hasLeadingNewline || cBody.kind === 'Block') continue;
          this.error('E0107', `expected \`,\` or newline between handler clauses, found ${tokenLabel(this.cur.kind)}`);
        }
        const close = this.expectClose('RBrace', 'handle expression', open);
        endSpan = close ? close.span : this.prev().span;
      });
    }

    return {
      kind: 'Handle',
      id: this.nextId(),
      span: joinSpans(startTok.span, endSpan),
      body,
      clauses,
      returnClause,
    };
  }

  private parseTry(): Try {
    const startTok = this.bump(); // `try`
    const body = this.parseBlock();
    this.expect('KwCatch', 'after `try` block');
    const catchName = this.expectName('catch binding name');
    this.expect('FatArrow', 'after `catch` binding');
    const handler = this.parseExpr(0, true);
    return {
      kind: 'Try',
      id: this.nextId(),
      span: joinSpans(startTok.span, handler.span),
      body,
      catchName,
      handler,
    };
  }

  private parseWhile(): While {
    const startTok = this.bump(); // `while`
    const cond = this.parseExpr(0, false);
    const body = this.parseBlock();
    return { kind: 'While', id: this.nextId(), span: joinSpans(startTok.span, body.span), cond, body };
  }

  private parseFor(): For {
    const startTok = this.bump(); // `for`
    const pattern = this.parsePattern();
    this.expect('KwIn', 'in `for` loop');
    const iterable = this.parseExpr(0, false);
    const body = this.parseBlock();
    return { kind: 'For', id: this.nextId(), span: joinSpans(startTok.span, body.span), pattern, iterable, body };
  }

  // -------------------------------------------------------------- patterns

  private parsePattern(): Pattern {
    if (!this.enterDepth()) {
      return this.errorNode(this.cur.span);
    }
    try {
      const tok = this.cur;

      // Wildcard `_`, binding `x`, constructor `Circle(r)` / `None`, record `Point { x, y }`,
      // or qualified `geometry.Circle(r)` / `geometry.Point { x }`.
      if (tok.kind === 'Ident') {
        if (tok.text === '_') {
          this.bump();
          return { kind: 'WildcardPat', id: this.nextId(), span: tok.span };
        }
        return this.parseIdentPattern();
      }

      // Literals (including negative numbers)
      if (tok.kind === 'Int') {
        this.bump();
        const lit = { kind: 'IntLit' as const, id: this.nextId(), span: tok.span, value: parseIntLiteralValue(tok.text), raw: tok.text };
        return { kind: 'LitPat', id: this.nextId(), span: tok.span, value: lit };
      }
      if (tok.kind === 'Float') {
        this.bump();
        const lit = { kind: 'FloatLit' as const, id: this.nextId(), span: tok.span, value: parseFloatLiteralValue(tok.text), raw: tok.text };
        return { kind: 'LitPat', id: this.nextId(), span: tok.span, value: lit };
      }
      if (tok.kind === 'Minus') {
        const minus = this.bump();
        if (this.at('Int')) {
          const num = this.bump();
          const span = joinSpans(minus.span, num.span);
          const lit = {
            kind: 'IntLit' as const,
            id: this.nextId(),
            span,
            value: -parseIntLiteralValue(num.text),
            raw: '-' + num.text,
          };
          return { kind: 'LitPat', id: this.nextId(), span, value: lit };
        }
        if (this.at('Float')) {
          const num = this.bump();
          const span = joinSpans(minus.span, num.span);
          const lit = {
            kind: 'FloatLit' as const,
            id: this.nextId(),
            span,
            value: -parseFloatLiteralValue(num.text),
            raw: '-' + num.text,
          };
          return { kind: 'LitPat', id: this.nextId(), span, value: lit };
        }
        this.error('E0106', `expected number after \`-\` in pattern, found ${tokenLabel(this.cur.kind)}`);
        return this.errorNode(minus.span);
      }
      if (tok.kind === 'String') {
        this.bump();
        const lit = { kind: 'StringLit' as const, id: this.nextId(), span: tok.span, value: tok.value ?? '' };
        return { kind: 'LitPat', id: this.nextId(), span: tok.span, value: lit };
      }
      if (tok.kind === 'StringStart') {
        const errExpr = this.parseInterpString();
        this.error('E0110', 'string interpolation is not allowed in patterns', errExpr.span);
        return this.errorNode(errExpr.span);
      }
      if (tok.kind === 'KwTrue' || tok.kind === 'KwFalse') {
        this.bump();
        const lit = { kind: 'BoolLit' as const, id: this.nextId(), span: tok.span, value: tok.kind === 'KwTrue' };
        return { kind: 'LitPat', id: this.nextId(), span: tok.span, value: lit };
      }

      // `()` unit literal pattern, `(pat)` grouped pattern, or `(a, b)` tuple pattern.
      if (tok.kind === 'LParen') {
        const open = this.bump();
        if (this.at('RParen')) {
          const close = this.bump();
          const span = joinSpans(open.span, close.span);
          const lit = { kind: 'UnitLit' as const, id: this.nextId(), span };
          return { kind: 'LitPat', id: this.nextId(), span, value: lit };
        }
        const first = this.parsePattern();
        if (this.eat('Comma')) {
          const elements: Pattern[] = [first];
          while (!this.at('RParen') && !this.at('Eof')) {
            const before = this.pos;
            elements.push(this.parsePattern());
            if (this.eat('Comma')) continue;
            if (this.at('RParen') || this.at('Eof')) break;
            this.error('E0107', `expected \`,\` or \`)\` in tuple pattern, found ${tokenLabel(this.cur.kind)}`);
            if (this.pos === before) this.bump();
          }
          const close = this.expectClose('RParen', 'tuple pattern', open);
          const endSpan = close ? close.span : this.prev().span;
          if (elements.length < 2) {
            this.error('E0110', '1-element tuple patterns are not supported', joinSpans(open.span, endSpan));
            return first;
          }
          return { kind: 'TuplePat', id: this.nextId(), span: joinSpans(open.span, endSpan), elements };
        }
        this.expectClose('RParen', 'parenthesized pattern', open);
        return first;
      }

      // List pattern `[a, b, ..rest]`
      if (tok.kind === 'LBracket') {
        return this.parseListPattern();
      }

      if (tok.kind === 'Error') {
        this.bump();
        return this.errorNode(tok.span);
      }

      this.error('E0106', `expected pattern, found ${tokenLabel(tok.kind)}`, tok.span);
      return this.errorNode(tok.span);
    } finally {
      this.leaveDepth();
    }
  }

  private parseIdentPattern(): Pattern {
    const firstTok = this.bump();

    // Qualified constructor or record pattern: `geometry.Circle(r)` / `geometry.Point { x }`
    if (this.at('Dot') && this.peek(1).kind === 'Ident') {
      this.bump(); // `.`
      const secondTok = this.bump();
      const qualifier: Name = { kind: 'Name', id: this.nextId(), span: firstTok.span, name: firstTok.text };
      const name: Name = { kind: 'Name', id: this.nextId(), span: secondTok.span, name: secondTok.text };
      return this.finishCtorOrRecordPattern(qualifier, name);
    }

    // Uppercase identifier -> constructor or record pattern
    if (isUpperIdent(firstTok.text)) {
      const name: Name = { kind: 'Name', id: this.nextId(), span: firstTok.span, name: firstTok.text };
      return this.finishCtorOrRecordPattern(null, name);
    }

    // Lowercase identifier -> variable binding
    return { kind: 'BindPat', id: this.nextId(), span: firstTok.span, name: firstTok.text };
  }

  private finishCtorOrRecordPattern(qualifier: Name | null, name: Name): Pattern {
    const startSpan = qualifier ? qualifier.span : name.span;

    if (this.at('LBrace') && !this.cur.hasLeadingNewline) {
      const open = this.bump();
      const fields: FieldPat[] = [];
      let openRest = false;

      while (!this.at('RBrace') && !this.at('Eof')) {
        const before = this.pos;
        if (this.at('DotDot')) {
          const dd = this.bump();
          openRest = true;
          this.eat('Comma');
          if (!this.at('RBrace') && !this.at('Eof')) {
            this.error('E0110', '`..` must be the last item in a record pattern', dd.span);
          }
          continue;
        }
        const fname = this.expectName('field name');
        let pattern: Pattern;
        let shorthand: boolean;
        if (this.eat('Colon')) {
          shorthand = false;
          pattern = this.parsePattern();
        } else {
          shorthand = true;
          pattern = { kind: 'BindPat', id: this.nextId(), span: fname.span, name: fname.name };
        }
        fields.push({
          kind: 'FieldPat',
          id: this.nextId(),
          span: joinSpans(fname.span, pattern.span),
          name: fname,
          pattern,
          shorthand,
        });
        if (this.eat('Comma')) continue;
        if (this.at('RBrace') || this.at('Eof')) break;
        this.error('E0107', `expected \`,\` or \`}\` in record pattern, found ${tokenLabel(this.cur.kind)}`);
        if (this.pos === before) this.bump();
      }

      const close = this.expectClose('RBrace', 'record pattern', open);
      const endSpan = close ? close.span : this.prev().span;
      return {
        kind: 'RecordPat',
        id: this.nextId(),
        span: joinSpans(startSpan, endSpan),
        qualifier,
        typeName: name,
        fields,
        open: openRest,
      };
    }

    const args: Pattern[] = [];
    let endSpan = name.span;
    if (this.at('LParen') && !this.cur.hasLeadingNewline) {
      const open = this.bump();
      while (!this.at('RParen') && !this.at('Eof')) {
        const before = this.pos;
        args.push(this.parsePattern());
        if (this.eat('Comma')) continue;
        if (this.at('RParen') || this.at('Eof')) break;
        this.error('E0107', `expected \`,\` or \`)\` in constructor pattern, found ${tokenLabel(this.cur.kind)}`);
        if (this.pos === before) this.bump();
      }
      const close = this.expectClose('RParen', 'constructor pattern', open);
      endSpan = close ? close.span : this.prev().span;
    }

    return {
      kind: 'CtorPat',
      id: this.nextId(),
      span: joinSpans(startSpan, endSpan),
      qualifier,
      name,
      args,
    };
  }

  private parseListPattern(): Pattern {
    const open = this.bump(); // `[`
    const elements: Pattern[] = [];
    let rest: { kind: 'BindPat'; id: number; span: Span; name: string } | { kind: 'WildcardPat'; id: number; span: Span } | null = null;

    while (!this.at('RBracket') && !this.at('Eof')) {
      const before = this.pos;
      if (this.at('DotDot')) {
        const dd = this.bump();
        if (this.at('Ident') && !this.cur.hasLeadingNewline) {
          const rTok = this.bump();
          if (rTok.text === '_') {
            rest = { kind: 'WildcardPat', id: this.nextId(), span: joinSpans(dd.span, rTok.span) };
          } else {
            rest = { kind: 'BindPat', id: this.nextId(), span: joinSpans(dd.span, rTok.span), name: rTok.text };
          }
        } else {
          rest = { kind: 'WildcardPat', id: this.nextId(), span: dd.span };
        }
        this.eat('Comma');
        if (!this.at('RBracket') && !this.at('Eof')) {
          this.error('E0110', 'rest pattern `..` must be the last element in a list pattern', dd.span);
        }
        continue;
      }

      elements.push(this.parsePattern());
      if (this.eat('Comma')) continue;
      if (this.at('RBracket') || this.at('Eof')) break;
      this.error('E0107', `expected \`,\` or \`]\` in list pattern, found ${tokenLabel(this.cur.kind)}`);
      if (this.pos === before) this.bump();
    }

    const close = this.expectClose('RBracket', 'list pattern', open);
    const endSpan = close ? close.span : this.prev().span;
    return { kind: 'ListPat', id: this.nextId(), span: joinSpans(open.span, endSpan), elements, rest };
  }

  // -------------------------------------------------------------- type expressions

  private parseTypeExpr(): TypeExpr {
    if (!this.enterDepth()) {
      return this.errorNode(this.cur.span);
    }
    try {
      const tok = this.cur;

      // Function type: `fn(A, B) -> C` or `fn[T](List[T], fn(T) -> Bool) -> List[T]`
      if (tok.kind === 'KwFn') {
        return this.parseFnType();
      }

      // Unit `()`, grouped `(T)`, or tuple `(A, B)`
      if (tok.kind === 'LParen') {
        const open = this.bump();
        if (this.at('RParen')) {
          const close = this.bump();
          return { kind: 'UnitType', id: this.nextId(), span: joinSpans(open.span, close.span) };
        }
        const first = this.parseTypeExpr();
        if (this.eat('Comma')) {
          const elements: TypeExpr[] = [first];
          while (!this.at('RParen') && !this.at('Eof')) {
            const before = this.pos;
            elements.push(this.parseTypeExpr());
            if (this.eat('Comma')) continue;
            if (this.at('RParen') || this.at('Eof')) break;
            this.error('E0107', `expected \`,\` or \`)\` in tuple type, found ${tokenLabel(this.cur.kind)}`);
            if (this.pos === before) this.bump();
          }
          const close = this.expectClose('RParen', 'tuple type', open);
          const endSpan = close ? close.span : this.prev().span;
          if (elements.length < 2) {
            this.error('E0110', '1-element tuple types are not supported', joinSpans(open.span, endSpan));
            return first;
          }
          return { kind: 'TupleType', id: this.nextId(), span: joinSpans(open.span, endSpan), elements };
        }
        this.expectClose('RParen', 'parenthesized type', open);
        return first;
      }

      // Named type: `Int`, `List[T]`, `geometry.Shape`, `geometry.Box[Int]`
      if (tok.kind === 'Ident') {
        const first = this.expectName('type name');
        let qualifier: Name | null = null;
        let name: Name = first;
        if (this.eat('Dot')) {
          qualifier = first;
          name = this.expectName('type name');
        }
        const args: TypeExpr[] = [];
        let endSpan = name.span;
        if (this.at('LBracket') && !this.cur.hasLeadingNewline) {
          const open = this.bump();
          while (!this.at('RBracket') && !this.at('Eof')) {
            const before = this.pos;
            args.push(this.parseTypeExpr());
            if (this.eat('Comma')) continue;
            if (this.at('RBracket') || this.at('Eof')) break;
            this.error('E0107', `expected \`,\` or \`]\` in type arguments, found ${tokenLabel(this.cur.kind)}`);
            if (this.pos === before) this.bump();
          }
          const close = this.expectClose('RBracket', 'type argument list', open);
          endSpan = close ? close.span : this.prev().span;
        }
        return {
          kind: 'NamedType',
          id: this.nextId(),
          span: joinSpans(first.span, endSpan),
          qualifier,
          name,
          args,
        };
      }

      if (tok.kind === 'Error') {
        this.bump();
        return this.errorNode(tok.span);
      }

      this.error('E0105', `expected type expression, found ${tokenLabel(tok.kind)}`, tok.span);
      return this.errorNode(spanEnd(this.prev().span));
    } finally {
      this.leaveDepth();
    }
  }

  private parseFnType(): FnType {
    const startTok = this.bump(); // `fn`
    const typeParams = this.parseTypeParams();
    const open = this.expect('LParen', 'for function type parameters');
    const params: TypeExpr[] = [];
    if (open) {
      while (!this.at('RParen') && !this.at('Eof')) {
        const before = this.pos;
        params.push(this.parseTypeExpr());
        if (this.eat('Comma')) continue;
        if (this.at('RParen') || this.at('Eof')) break;
        this.error('E0107', `expected \`,\` or \`)\` in function type parameters, found ${tokenLabel(this.cur.kind)}`);
        if (this.pos === before) this.bump();
      }
      this.expectClose('RParen', 'function type parameter list', open);
    }
    this.expect('Arrow', 'in function type');
    const ret = this.parseTypeExpr();
    return {
      kind: 'FnType',
      id: this.nextId(),
      span: joinSpans(startTok.span, ret.span),
      typeParams,
      params,
      ret,
    };
  }
}

function itemEndsWithBrace(item: Item): boolean {
  switch (item.kind) {
    case 'EffectDecl':
      return true;
    case 'TypeDecl':
      return item.def.kind === 'RecordDef';
    case 'FnDecl':
      return !item.exprBody;
    case 'ExprStmt':
      return exprEndsWithBrace(item.expr);
    default:
      return false;
  }
}

function exprEndsWithBrace(e: Expr): boolean {
  switch (e.kind) {
    case 'Block':
    case 'If':
    case 'Match':
    case 'Handle':
    case 'While':
    case 'For':
    case 'RecordLit':
    case 'RecordUpdate':
      return true;
    case 'Lambda':
      return !e.exprBody;
    default:
      return false;
  }
}
