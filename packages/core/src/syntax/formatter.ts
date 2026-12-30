// Canonical, comment-preserving, idempotent FORGE source formatter.
//
// Properties:
// - Refuses unparsable input (never silently mangles broken syntax).
// - Preserves all line and block comments (including nested block comments).
// - Idempotent: `format(format(x)) === format(x)` for all valid programs.
// - Pure AST + token trivia formatting (no DOM or Node APIs).

import type { Diagnostic } from '../diagnostics.js';
import { hasErrors } from '../diagnostics.js';
import type {
  BinaryOp,
  Block,
  EffectDecl,
  EffectOp,
  Expr,
  FieldDef,
  FieldInit,
  FieldPat,
  FnDecl,
  Handle,
  HandlerClause,
  If,
  Item,
  Lambda,
  LetStmt,
  Match,
  MatchArm,
  Module,
  Param,
  Pattern,
  RecordDef,
  RecordLit,
  RecordUpdate,
  ReturnClause,
  Stmt,
  TypeDecl,
  TypeExpr,
  UseDecl,
  Variant,
  VariantsDef,
} from './ast.js';
import { parse } from './parser.js';
import type { Token } from './tokens.js';

const MAX_WIDTH = 80;
const INDENT = '  ';

export interface FormatResult {
  ok: boolean;
  formatted: string | null;
  diagnostics: Diagnostic[];
}

export class FormatError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(
      diagnostics.length > 0
        ? `Cannot format source with syntax errors: ${diagnostics[0]!.message}`
        : 'Cannot format source with syntax errors',
    );
    this.name = 'FormatError';
  }
}

/**
 * Format FORGE source, returning `{ ok, formatted, diagnostics }`.
 * Refuses to format if lexing or parsing produces any error diagnostics.
 */
export function formatSource(source: string, file = '<input>'): FormatResult {
  const { ast, diagnostics, tokens } = parse(source, file);
  if (hasErrors(diagnostics)) {
    return { ok: false, formatted: null, diagnostics };
  }
  const formatter = new Formatter(tokens);
  const formatted = formatter.formatModule(ast);
  return { ok: true, formatted, diagnostics };
}

/**
 * Format FORGE source into canonical form.
 * Throws `FormatError` (with `.diagnostics`) if the source cannot be parsed cleanly.
 */
export function format(source: string, file = '<input>'): string {
  const res = formatSource(source, file);
  if (!res.ok || res.formatted === null) {
    throw new FormatError(res.diagnostics);
  }
  return res.formatted;
}

interface Comment {
  kind: 'LineComment' | 'BlockComment';
  text: string;
  start: number;
  end: number;
  line: number;
  endLine: number;
  trailing: boolean;
}

function extractComments(tokens: readonly Token[]): Comment[] {
  const out: Comment[] = [];
  for (const tok of tokens) {
    for (const tr of tok.leadingTrivia) {
      if (tr.kind === 'LineComment' || tr.kind === 'BlockComment') {
        out.push({
          kind: tr.kind,
          text: tr.text,
          start: tr.span.start,
          end: tr.span.end,
          line: tr.span.line,
          endLine: tr.span.endLine,
          trailing: false,
        });
      }
    }
    for (const tr of tok.trailingTrivia) {
      if (tr.kind === 'LineComment' || tr.kind === 'BlockComment') {
        out.push({
          kind: tr.kind,
          text: tr.text,
          start: tr.span.start,
          end: tr.span.end,
          line: tr.span.line,
          endLine: tr.span.endLine,
          trailing: true,
        });
      }
    }
  }
  return out;
}

function binaryPrec(op: BinaryOp): number {
  switch (op) {
    case '||': return 2;
    case '&&': return 3;
    case '==':
    case '!=': return 4;
    case '<':
    case '<=':
    case '>':
    case '>=': return 5;
    case '++': return 6;
    case '+':
    case '-': return 7;
    case '*':
    case '/':
    case '%': return 8;
  }
}

function exprPrec(e: Expr): number {
  switch (e.kind) {
    case 'Lambda': return e.exprBody ? 0 : 11;
    case 'Try': return 0;
    case 'Pipe': return 1;
    case 'Binary': return binaryPrec(e.op);
    case 'Unary': return 9;
    case 'Call':
    case 'Field':
    case 'RecordLit': return 10;
    default: return 11;
  }
}

function escapeString(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    switch (ch) {
      case 92: out += '\\\\'; break;
      case 34: out += '\\"'; break;
      case 123: out += '\\{'; break;
      case 10: out += '\\n'; break;
      case 13: out += '\\r'; break;
      case 9: out += '\\t'; break;
      case 0: out += '\\0'; break;
      default:
        if (ch < 0x20 || ch === 0x7f) {
          out += `\\u{${ch.toString(16).toUpperCase()}}`;
        } else {
          out += s[i]!;
        }
    }
  }
  return out;
}

class Formatter {
  private readonly comments: Comment[];
  private commentIdx = 0;

  constructor(tokens: readonly Token[]) {
    this.comments = extractComments(tokens);
  }

  private ind(level: number): string {
    return INDENT.repeat(level);
  }

  private peekComment(): Comment | undefined {
    return this.comments[this.commentIdx];
  }

  private hasCommentsInRange(start: number, end: number): boolean {
    for (let i = this.commentIdx; i < this.comments.length; i++) {
      const c = this.comments[i]!;
      if (c.start >= end) return false;
      if (c.end > start) return true;
    }
    return false;
  }

  private takeCommentsBefore(offset: number): Comment[] {
    const res: Comment[] = [];
    while (this.commentIdx < this.comments.length) {
      const c = this.comments[this.commentIdx]!;
      if (c.end <= offset) {
        res.push(c);
        this.commentIdx++;
      } else {
        break;
      }
    }
    return res;
  }

  private takeTrailingLineComments(endLine: number, limitOffset?: number): Comment[] {
    const res: Comment[] = [];
    while (this.commentIdx < this.comments.length) {
      const c = this.comments[this.commentIdx]!;
      if (c.line === endLine && (limitOffset === undefined || c.end <= limitOffset)) {
        res.push(c);
        this.commentIdx++;
      } else {
        break;
      }
    }
    return res;
  }

  /** Format leading block-level comments (e.g. before a statement, item, or arm). */
  private renderLeadingComments(
    comments: Comment[],
    level: number,
    prevEndLine: number | null,
    nextStartLine: number,
  ): { lines: string[]; lastLine: number | null; blankBeforeNext: boolean } {
    const lines: string[] = [];
    let last = prevEndLine;
    for (const c of comments) {
      if (last !== null && c.line - last >= 2) {
        lines.push('');
      }
      lines.push(this.ind(level) + c.text);
      last = c.endLine;
    }
    const blankBeforeNext = last !== null && nextStartLine - last >= 2;
    return { lines, lastLine: last, blankBeforeNext };
  }

  /** Flush any inline comments occurring right before an expression/token at `offset`. */
  private consumeInlineCommentsBefore(offset: number, level: number): string {
    const cs = this.takeCommentsBefore(offset);
    if (cs.length === 0) return '';
    let out = '';
    for (const c of cs) {
      if (c.kind === 'LineComment') {
        out += `${c.text}\n${this.ind(level)}`;
      } else {
        out += `${c.text} `;
      }
    }
    return out;
  }

  /** Format same-line trailing comments after a line-ending construct. */
  private consumeTrailingSuffix(endLine: number, limitOffset?: number): string {
    const cs = this.takeTrailingLineComments(endLine, limitOffset);
    if (cs.length === 0) return '';
    return ' ' + cs.map((c) => c.text).join(' ');
  }

  // -------------------------------------------------------------- module

  formatModule(mod: Module): string {
    const lines: string[] = [];
    let prevEndLine: number | null = null;
    let prevItem: Item | null = null;

    for (const item of mod.items) {
      const leading = this.takeCommentsBefore(item.span.start);

      // Decide blank line before this item (or before its leading comments).
      const firstLine = leading.length > 0 ? leading[0]!.line : item.span.line;
      const hadBlank = prevEndLine !== null && firstLine - prevEndLine >= 2;
      const forceBlank = prevItem !== null && needsBlankBetweenItems(prevItem, item);

      if (prevEndLine !== null && (hadBlank || forceBlank)) {
        lines.push('');
      }

      if (leading.length > 0) {
        let last = leading[0]!.endLine;
        lines.push(leading[0]!.text);
        for (let i = 1; i < leading.length; i++) {
          const c = leading[i]!;
          if (c.line - last >= 2) lines.push('');
          lines.push(c.text);
          last = c.endLine;
        }
        if (item.span.line - last >= 2) lines.push('');
      }

      const itemText = this.fmtItem(item, 0);
      const trailing = this.consumeTrailingSuffix(item.span.endLine);
      lines.push(itemText + trailing);

      const lastTrailing = trailing ? item.span.endLine : item.span.endLine;
      prevEndLine = lastTrailing;
      prevItem = item;
    }

    // Flush any remaining trailing/EOF comments.
    while (this.commentIdx < this.comments.length) {
      const c = this.comments[this.commentIdx++]!;
      if (prevEndLine !== null && c.line - prevEndLine >= 2) {
        lines.push('');
      }
      lines.push(c.text);
      prevEndLine = c.endLine;
    }

    if (lines.length === 0) return '';
    return lines.join('\n') + '\n';
  }

  // -------------------------------------------------------------- items & decls

  private fmtItem(item: Item, level: number): string {
    switch (item.kind) {
      case 'UseDecl': return this.fmtUseDecl(item, level);
      case 'FnDecl': return this.fmtFnDecl(item, level);
      case 'TypeDecl': return this.fmtTypeDecl(item, level);
      case 'EffectDecl': return this.fmtEffectDecl(item, level);
      default: return this.fmtStmt(item, level);
    }
  }

  private fmtUseDecl(u: UseDecl, level: number): string {
    const path = u.path.map((n) => n.name).join('.');
    if (!u.imports) return `${this.ind(level)}use ${path}`;
    const names = u.imports.map((n) => n.name).join(', ');
    return `${this.ind(level)}use ${path}.{${names}}`;
  }

  private fmtTypeParams(tps: readonly { name: string }[]): string {
    return tps.length > 0 ? `[${tps.map((t) => t.name).join(', ')}]` : '';
  }

  private fmtParam(p: Param): string {
    return p.type ? `${p.name.name}: ${this.fmtType(p.type)}` : p.name.name;
  }

  private fmtFnDecl(fn: FnDecl, level: number): string {
    const head =
      `${this.ind(level)}fn ${fn.name.name}${this.fmtTypeParams(fn.typeParams)}` +
      `(${fn.params.map((p) => this.fmtParam(p)).join(', ')})` +
      (fn.returnType ? ` -> ${this.fmtType(fn.returnType)}` : '');

    if (fn.exprBody) {
      const pre = this.consumeInlineCommentsBefore(fn.body.span.start, level + 1);
      const bodyStr = this.fmtExpr(fn.body, level, false);
      if (pre.includes('\n')) {
        return `${head} = ${pre}${bodyStr}`;
      }
      return `${head} = ${pre}${bodyStr}`;
    }

    const block = fn.body as Block;
    return `${head} ${this.fmtBlock(block, level, false)}`;
  }

  private fmtTypeDecl(td: TypeDecl, level: number): string {
    const head = `${this.ind(level)}type ${td.name.name}${this.fmtTypeParams(td.typeParams)} =`;
    if (td.def.kind === 'RecordDef') {
      return `${head} ${this.fmtRecordDef(td.def, level, head.length + 1)}`;
    }
    if (td.def.kind === 'VariantsDef') {
      return this.fmtVariantsDef(head, td.def, level);
    }
    return head;
  }

  private fmtRecordDef(rec: RecordDef, level: number, prefixLen: number): string {
    if (rec.fields.length === 0) {
      return this.fmtEmptyBraces(rec.span.end, level);
    }
    const hasComments = this.hasCommentsInRange(rec.span.start, rec.span.end);
    if (!hasComments) {
      const parts = rec.fields.map((f) => this.fmtFieldDef(f));
      const single = `{ ${parts.join(', ')} }`;
      if (prefixLen + single.length <= MAX_WIDTH) {
        return single;
      }
    }
    const lines: string[] = ['{'];
    let prevEndLine: number | null = rec.span.line;
    for (const f of rec.fields) {
      const leading = this.takeCommentsBefore(f.span.start);
      const r = this.renderLeadingComments(leading, level + 1, prevEndLine, f.span.line);
      lines.push(...r.lines);
      if (r.blankBeforeNext) lines.push('');
      const suffix = this.consumeTrailingSuffix(f.span.endLine, rec.span.end);
      lines.push(`${this.ind(level + 1)}${this.fmtFieldDef(f)},${suffix}`);
      prevEndLine = f.span.endLine;
    }
    const dangling = this.takeCommentsBefore(rec.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  private fmtFieldDef(f: FieldDef): string {
    return `${f.name.name}: ${this.fmtType(f.type)}`;
  }

  private fmtVariantsDef(head: string, def: VariantsDef, level: number): string {
    const hasComments = this.hasCommentsInRange(def.span.start, def.span.end);
    if (!hasComments && def.variants.length <= 2) {
      const single = `${head} ${def.variants.map((v) => this.fmtVariant(v)).join(' | ')}`;
      if (single.length <= MAX_WIDTH) return single;
    }
    const lines: string[] = [head];
    let prevEndLine: number | null = null;
    for (const v of def.variants) {
      const leading = this.takeCommentsBefore(v.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, v.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      }
      const suffix = this.consumeTrailingSuffix(v.span.endLine);
      lines.push(`${this.ind(level + 1)}| ${this.fmtVariant(v)}${suffix}`);
      prevEndLine = v.span.endLine;
    }
    return lines.join('\n');
  }

  private fmtVariant(v: Variant): string {
    if (v.fields.length === 0) return v.name.name;
    return `${v.name.name}(${v.fields.map((t) => this.fmtType(t)).join(', ')})`;
  }

  private fmtEffectDecl(ed: EffectDecl, level: number): string {
    const head = `${this.ind(level)}effect ${ed.name.name}${this.fmtTypeParams(ed.typeParams)}`;
    if (ed.ops.length === 0) {
      return `${head} ${this.fmtEmptyBraces(ed.span.end, level)}`;
    }
    const lines: string[] = [`${head} {`];
    let prevEndLine: number | null = ed.span.line;
    for (const op of ed.ops) {
      const leading = this.takeCommentsBefore(op.span.start);
      const r = this.renderLeadingComments(leading, level + 1, prevEndLine, op.span.line);
      lines.push(...r.lines);
      if (r.blankBeforeNext) lines.push('');
      const suffix = this.consumeTrailingSuffix(op.span.endLine, ed.span.end);
      lines.push(`${this.ind(level + 1)}${this.fmtEffectOp(op)}${suffix}`);
      prevEndLine = op.span.endLine;
    }
    const dangling = this.takeCommentsBefore(ed.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  private fmtEffectOp(op: EffectOp): string {
    const params = op.params
      .map((p) => (p.name ? `${p.name.name}: ${this.fmtType(p.type)}` : this.fmtType(p.type)))
      .join(', ');
    return `${op.name.name}${this.fmtTypeParams(op.typeParams)}(${params}) -> ${this.fmtType(op.returnType)}`;
  }

  // -------------------------------------------------------------- statements

  private fmtStmt(stmt: Stmt, level: number, forceTrailingSemi = false): string {
    const semi = forceTrailingSemi ? ';' : '';
    switch (stmt.kind) {
      case 'LetStmt':
        return this.fmtLetStmt(stmt, level);
      case 'AssignStmt': {
        const pre = this.consumeInlineCommentsBefore(stmt.value.span.start, level + 1);
        return `${this.ind(level)}${stmt.target.name} = ${pre}${this.fmtExpr(stmt.value, level, false)}`;
      }
      case 'ExprStmt':
        return `${this.ind(level)}${this.fmtExpr(stmt.expr, level, false)}${semi}`;
      case 'FnDecl':
        return this.fmtFnDecl(stmt, level);
      case 'Error':
        return `${this.ind(level)}`;
    }
  }

  private fmtLetStmt(stmt: LetStmt, level: number): string {
    const kw = stmt.mutable ? 'var' : 'let';
    const pat = this.fmtPattern(stmt.pattern);
    const ty = stmt.type ? `: ${this.fmtType(stmt.type)}` : '';
    const pre = this.consumeInlineCommentsBefore(stmt.value.span.start, level + 1);
    const val = this.fmtExpr(stmt.value, level, false);
    return `${this.ind(level)}${kw} ${pat}${ty} = ${pre}${val}`;
  }

  // -------------------------------------------------------------- blocks

  private fmtEmptyBraces(closeEndOffset: number, level: number): string {
    const dangling = this.takeCommentsBefore(closeEndOffset);
    if (dangling.length === 0) return '{}';
    const lines = ['{'];
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  private fmtBlock(block: Block, level: number, allowInline: boolean): string {
    if (block.stmts.length === 0 && !block.tail) {
      return this.fmtEmptyBraces(block.span.end, level);
    }

    const hasComments = this.hasCommentsInRange(block.span.start, block.span.end);
    if (allowInline && !hasComments) {
      if (block.stmts.length === 0 && block.tail) {
        const snap = this.commentIdx;
        const inner = this.fmtExpr(block.tail, level, false);
        if (!inner.includes('\n') && inner.length + 4 + level * 2 <= MAX_WIDTH) {
          return `{ ${inner} }`;
        }
        this.commentIdx = snap;
      } else if (block.stmts.length === 1 && !block.tail && block.stmts[0]!.kind !== 'FnDecl') {
        const s0 = block.stmts[0]!;
        if (s0.kind !== 'ExprStmt') {
          const snap = this.commentIdx;
          const inner = this.fmtStmt(s0, 0);
          if (!inner.includes('\n') && inner.length + 4 + level * 2 <= MAX_WIDTH) {
            return `{ ${inner} }`;
          }
          this.commentIdx = snap;
        }
      }
    }

    const lines: string[] = ['{'];
    let prevEndLine: number | null = block.span.line;

    for (let i = 0; i < block.stmts.length; i++) {
      const s = block.stmts[i]!;
      const leading = this.takeCommentsBefore(s.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, s.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      } else if (prevEndLine !== null && i > 0 && s.span.line - prevEndLine >= 2) {
        lines.push('');
      }
      // Preserve explicit `;` on the final ExprStmt when block has no tail, so it stays Unit-valued.
      const needsSemi = block.tail === null && i === block.stmts.length - 1 && s.kind === 'ExprStmt';
      const formatted = this.fmtStmt(s, level + 1, needsSemi);
      const suffix = this.consumeTrailingSuffix(s.span.endLine, block.span.end);
      lines.push(formatted + suffix);
      prevEndLine = s.span.endLine;
    }

    if (block.tail) {
      const leading = this.takeCommentsBefore(block.tail.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, block.tail.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      } else if (prevEndLine !== null && block.stmts.length > 0 && block.tail.span.line - prevEndLine >= 2) {
        lines.push('');
      }
      const tailStr = `${this.ind(level + 1)}${this.fmtExpr(block.tail, level + 1, false)}`;
      const suffix = this.consumeTrailingSuffix(block.tail.span.endLine, block.span.end);
      lines.push(tailStr + suffix);
      prevEndLine = block.tail.span.endLine;
    }

    const dangling = this.takeCommentsBefore(block.span.end);
    for (const c of dangling) {
      if (prevEndLine !== null && c.line - prevEndLine >= 2) lines.push('');
      lines.push(`${this.ind(level + 1)}${c.text}`);
      prevEndLine = c.endLine;
    }

    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  // -------------------------------------------------------------- expressions

  private fmtExpr(e: Expr, level: number, inHeader: boolean): string {
    switch (e.kind) {
      case 'IntLit':
        return e.raw;
      case 'FloatLit':
        return e.raw;
      case 'StringLit':
        return `"${escapeString(e.value)}"`;
      case 'InterpString': {
        let out = `"${escapeString(e.strings[0] ?? '')}`;
        for (let i = 0; i < e.exprs.length; i++) {
          out += `{${this.fmtExpr(e.exprs[i]!, level, false)}}${escapeString(e.strings[i + 1] ?? '')}`;
        }
        return out + '"';
      }
      case 'BoolLit':
        return e.value ? 'true' : 'false';
      case 'UnitLit':
        return '()';
      case 'Ident':
        return e.name;
      case 'ListLit':
        return this.fmtListLit(e.elements, e.span.start, e.span.end, e.span.line, level);
      case 'TupleLit':
        return `(${e.elements.map((el) => this.fmtExpr(el, level, false)).join(', ')})`;
      case 'RecordLit': {
        const str = this.fmtRecordLit(e, level);
        return inHeader ? `(${str})` : str;
      }
      case 'RecordUpdate':
        return this.fmtRecordUpdate(e, level);
      case 'Field':
      case 'Call':
        return this.fmtPostfix(e, level, inHeader);
      case 'Unary': {
        const needParen =
          exprPrec(e.operand) < 9 || (e.op === '-' && e.operand.kind === 'Unary' && e.operand.op === '-');
        const inner = this.fmtExpr(e.operand, level, inHeader && !needParen);
        return needParen ? `${e.op}(${inner})` : `${e.op}${inner}`;
      }
      case 'Binary':
        return this.fmtBinary(e, level, inHeader);
      case 'Pipe':
        return this.fmtPipe(e, level, inHeader);
      case 'If':
        return this.fmtIf(e, level);
      case 'Match':
        return this.fmtMatch(e, level);
      case 'Block':
        return this.fmtBlock(e, level, false);
      case 'Lambda':
        return this.fmtLambda(e, level);
      case 'Perform':
        return `perform ${e.effect.name}.${e.op.name}(${e.args.map((a) => this.fmtExpr(a, level, false)).join(', ')})`;
      case 'Handle':
        return this.fmtHandle(e, level);
      case 'Try': {
        const body = this.fmtBlock(e.body, level, true);
        const handler = this.fmtExpr(e.handler, level, false);
        return `try ${body} catch ${e.catchName.name} => ${handler}`;
      }
      case 'While': {
        const cond = this.fmtExpr(e.cond, level, true);
        const body = this.fmtBlock(e.body, level, true);
        return `while ${cond} ${body}`;
      }
      case 'For': {
        const pat = this.fmtPattern(e.pattern);
        const iter = this.fmtExpr(e.iterable, level, true);
        const body = this.fmtBlock(e.body, level, true);
        return `for ${pat} in ${iter} ${body}`;
      }
      case 'Error':
        return '';
    }
  }

  private fmtChild(
    child: Expr,
    parentPrec: number,
    isRight: boolean,
    level: number,
    inHeader: boolean,
  ): string {
    const p = exprPrec(child);
    const needParen = isRight ? p <= parentPrec : p < parentPrec;
    const inner = this.fmtExpr(child, level, inHeader && !needParen);
    return needParen ? `(${inner})` : inner;
  }

  /** Iterative formatter for arbitrarily long Field/Call postfix chains (fixes F-002). */
  private fmtPostfix(
    e: Extract<Expr, { kind: 'Field' | 'Call' }>,
    level: number,
    inHeader: boolean,
  ): string {
    const chain: Extract<Expr, { kind: 'Field' | 'Call' }>[] = [];
    let cur: Expr = e;
    while (cur.kind === 'Field' || cur.kind === 'Call') {
      chain.push(cur);
      cur = cur.kind === 'Field' ? cur.target : cur.callee;
    }
    chain.reverse();

    let acc = this.fmtChild(cur, 10, false, level, inHeader);
    for (const step of chain) {
      if (step.kind === 'Field') {
        acc = `${acc}.${step.name.name}`;
      } else {
        const argsStr = step.args.map((a) => {
          const pre = this.consumeInlineCommentsBefore(a.span.start, level + 1);
          return pre + this.fmtExpr(a, level, false);
        });
        const single = `${acc}(${argsStr.join(', ')})`;
        if (
          step.args.length >= 2 &&
          single.length + level * 2 > MAX_WIDTH &&
          !argsStr.some((s) => s.includes('\n')) &&
          !acc.includes('\n')
        ) {
          const multi = argsStr.map((s) => `${this.ind(level + 1)}${s},`).join('\n');
          acc = `${acc}(\n${multi}\n${this.ind(level)})`;
        } else {
          acc = single;
        }
      }
    }
    return acc;
  }

  /** Iterative formatter for arbitrarily long left-nested Binary chains (fixes F-002). */
  private fmtBinary(
    e: Extract<Expr, { kind: 'Binary' }>,
    level: number,
    inHeader: boolean,
  ): string {
    const steps: { op: BinaryOp; prec: number; right: Expr }[] = [];
    let cur: Expr = e;
    while (cur.kind === 'Binary') {
      steps.push({ op: cur.op, prec: binaryPrec(cur.op), right: cur.right });
      cur = cur.left;
    }
    steps.reverse();

    let accPrec = exprPrec(cur);
    const firstStep = steps[0]!;
    const baseNeedParen = accPrec < firstStep.prec;
    let acc = this.fmtExpr(cur, level, inHeader && !baseNeedParen);
    if (baseNeedParen) {
      acc = `(${acc})`;
      accPrec = 11;
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      if (accPrec < step.prec) {
        acc = `(${acc})`;
      }
      const pre = this.consumeInlineCommentsBefore(step.right.span.start, level + 1);
      const rightStr = this.fmtChild(step.right, step.prec, true, level, inHeader);
      acc = `${acc} ${step.op} ${pre}${rightStr}`;
      accPrec = step.prec;
    }
    return acc;
  }

  private fmtPipe(e: Extract<Expr, { kind: 'Pipe' }>, level: number, inHeader: boolean): string {
    const steps: Expr[] = [];
    let cur: Expr = e;
    while (cur.kind === 'Pipe') {
      steps.push(cur.target);
      cur = cur.value;
    }
    const base = cur;
    steps.reverse();

    const hasComments = this.hasCommentsInRange(e.span.start, e.span.end);
    if (!hasComments && steps.length === 1) {
      const snap = this.commentIdx;
      const baseStr = this.fmtChild(base, 1, false, level, inHeader);
      const stepStr = this.fmtChild(steps[0]!, 1, true, level, inHeader);
      const single = `${baseStr} |> ${stepStr}`;
      if (!single.includes('\n') && single.length + level * 2 <= MAX_WIDTH) {
        return single;
      }
      this.commentIdx = snap;
    }

    const lines: string[] = [];
    const baseStr = this.fmtChild(base, 1, false, level, inHeader);
    const baseSuffix = this.consumeTrailingSuffix(base.span.endLine, e.span.end);
    lines.push(baseStr + baseSuffix);

    let prevEndLine = base.span.endLine;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const leading = this.takeCommentsBefore(step.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, step.span.line);
        lines.push(...r.lines);
      }
      const stepStr = this.fmtChild(step, 1, true, level + 1, inHeader);
      // Do not consume trailing comment of the final step here — let the enclosing statement handle it.
      const suffix = i < steps.length - 1 ? this.consumeTrailingSuffix(step.span.endLine, e.span.end) : '';
      lines.push(`${this.ind(level + 1)}|> ${stepStr}${suffix}`);
      prevEndLine = step.span.endLine;
    }

    return lines.join('\n');
  }

  private fmtListLit(elements: Expr[], start: number, end: number, startLine: number, level: number): string {
    if (elements.length === 0) {
      const dangling = this.takeCommentsBefore(end);
      if (dangling.length === 0) return '[]';
      return `[\n${dangling.map((c) => `${this.ind(level + 1)}${c.text}`).join('\n')}\n${this.ind(level)}]`;
    }
    const hasComments = this.hasCommentsInRange(start, end);
    if (!hasComments) {
      const snap = this.commentIdx;
      const parts = elements.map((el) => this.fmtExpr(el, level, false));
      const single = `[${parts.join(', ')}]`;
      if (!single.includes('\n') && single.length + level * 2 <= MAX_WIDTH) {
        return single;
      }
      this.commentIdx = snap;
    }

    const lines: string[] = ['['];
    let prevEndLine: number | null = startLine;
    for (const el of elements) {
      const leading = this.takeCommentsBefore(el.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, el.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      }
      const elStr = this.fmtExpr(el, level + 1, false);
      const suffix = this.consumeTrailingSuffix(el.span.endLine, end);
      lines.push(`${this.ind(level + 1)}${elStr},${suffix}`);
      prevEndLine = el.span.endLine;
    }
    const dangling = this.takeCommentsBefore(end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}]`);
    return lines.join('\n');
  }

  private fmtFieldInit(f: FieldInit, level: number): string {
    if (f.shorthand) return f.name.name;
    const pre = this.consumeInlineCommentsBefore(f.value.span.start, level + 1);
    return `${f.name.name}: ${pre}${this.fmtExpr(f.value, level, false)}`;
  }

  private fmtRecordLit(r: RecordLit, level: number): string {
    const typeName = r.qualifier ? `${r.qualifier.name}.${r.typeName.name}` : r.typeName.name;
    if (r.fields.length === 0) return `${typeName} {}`;
    const hasComments = this.hasCommentsInRange(r.span.start, r.span.end);
    if (!hasComments) {
      const snap = this.commentIdx;
      const single = `${typeName} { ${r.fields.map((f) => this.fmtFieldInit(f, level)).join(', ')} }`;
      if (!single.includes('\n') && single.length + level * 2 <= MAX_WIDTH) {
        return single;
      }
      this.commentIdx = snap;
    }
    const lines: string[] = [`${typeName} {`];
    let prevEndLine: number | null = r.span.line;
    for (const f of r.fields) {
      const leading = this.takeCommentsBefore(f.span.start);
      if (leading.length > 0) {
        const res = this.renderLeadingComments(leading, level + 1, prevEndLine, f.span.line);
        lines.push(...res.lines);
      }
      const suffix = this.consumeTrailingSuffix(f.span.endLine, r.span.end);
      lines.push(`${this.ind(level + 1)}${this.fmtFieldInit(f, level + 1)},${suffix}`);
      prevEndLine = f.span.endLine;
    }
    const dangling = this.takeCommentsBefore(r.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  private fmtRecordUpdate(u: RecordUpdate, level: number): string {
    const hasComments = this.hasCommentsInRange(u.span.start, u.span.end);
    if (!hasComments) {
      const snap = this.commentIdx;
      const base = this.fmtExpr(u.base, level, false);
      const single = `{ ${base} with ${u.fields.map((f) => this.fmtFieldInit(f, level)).join(', ')} }`;
      if (!single.includes('\n') && single.length + level * 2 <= MAX_WIDTH) {
        return single;
      }
      this.commentIdx = snap;
    }
    const base = this.fmtExpr(u.base, level, false);
    const lines: string[] = [`{ ${base} with`];
    let prevEndLine: number | null = u.base.span.endLine;
    for (const f of u.fields) {
      const leading = this.takeCommentsBefore(f.span.start);
      if (leading.length > 0) {
        const res = this.renderLeadingComments(leading, level + 1, prevEndLine, f.span.line);
        lines.push(...res.lines);
      }
      const suffix = this.consumeTrailingSuffix(f.span.endLine, u.span.end);
      lines.push(`${this.ind(level + 1)}${this.fmtFieldInit(f, level + 1)},${suffix}`);
      prevEndLine = f.span.endLine;
    }
    const dangling = this.takeCommentsBefore(u.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  /** Iterative formatter for `if` / `else if` / `else` chains. */
  private fmtIf(node: If, level: number): string {
    const hasComments = this.hasCommentsInRange(node.span.start, node.span.end);
    if (!hasComments && node.elseBranch?.kind !== 'If') {
      const snap = this.commentIdx;
      const cond = this.fmtExpr(node.cond, level, true);
      const thenSingle = this.fmtBlock(node.then, level, true);
      if (!thenSingle.includes('\n')) {
        if (!node.elseBranch) {
          const single = `if ${cond} ${thenSingle}`;
          if (single.length + level * 2 <= MAX_WIDTH) return single;
        } else {
          const elseSingle = this.fmtBlock(node.elseBranch, level, true);
          const single = `if ${cond} ${thenSingle} else ${elseSingle}`;
          if (!elseSingle.includes('\n') && single.length + level * 2 <= MAX_WIDTH) {
            return single;
          }
        }
      }
      this.commentIdx = snap;
    }

    const parts: string[] = [];
    let cur: If | Block | null = node;
    while (cur && cur.kind === 'If') {
      const cond = this.fmtExpr(cur.cond, level, true);
      const thenStr = this.fmtBlock(cur.then, level, false);
      parts.push(`if ${cond} ${thenStr}`);
      cur = cur.elseBranch;
    }
    if (cur) {
      parts.push(this.fmtBlock(cur, level, false));
    }
    return parts.join(' else ');
  }

  private fmtMatch(m: Match, level: number): string {
    const scrut = this.fmtExpr(m.scrutinee, level, true);
    if (m.arms.length === 0) {
      return `match ${scrut} ${this.fmtEmptyBraces(m.span.end, level)}`;
    }
    const lines: string[] = [`match ${scrut} {`];
    let prevEndLine: number | null = m.scrutinee.span.endLine;
    for (const arm of m.arms) {
      const leading = this.takeCommentsBefore(arm.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, arm.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      }
      const armStr = this.fmtMatchArm(arm, level + 1);
      const suffix = this.consumeTrailingSuffix(arm.span.endLine, m.span.end);
      lines.push(`${this.ind(level + 1)}${armStr},${suffix}`);
      prevEndLine = arm.span.endLine;
    }
    const dangling = this.takeCommentsBefore(m.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  private fmtMatchArm(arm: MatchArm, level: number): string {
    const pat = this.fmtPattern(arm.pattern);
    const guard = arm.guard ? ` if ${this.fmtExpr(arm.guard, level, false)}` : '';
    const pre = this.consumeInlineCommentsBefore(arm.body.span.start, level + 1);
    const body = this.fmtExpr(arm.body, level, false);
    return `${pat}${guard} => ${pre}${body}`;
  }

  private fmtLambda(lam: Lambda, level: number): string {
    const head =
      `fn(${lam.params.map((p) => this.fmtParam(p)).join(', ')})` +
      (lam.returnType ? ` -> ${this.fmtType(lam.returnType)}` : '');
    if (lam.exprBody) {
      const pre = this.consumeInlineCommentsBefore(lam.body.span.start, level + 1);
      return `${head} => ${pre}${this.fmtExpr(lam.body, level, false)}`;
    }
    return `${head} ${this.fmtBlock(lam.body as Block, level, true)}`;
  }

  private fmtHandle(h: Handle, level: number): string {
    const body = this.fmtExpr(h.body, level, true);
    const allClauses: (HandlerClause | ReturnClause)[] = [...h.clauses];
    if (h.returnClause) allClauses.push(h.returnClause);
    // Keep source order so comment attachment stays strictly monotonic.
    allClauses.sort((a, b) => a.span.start - b.span.start);

    if (allClauses.length === 0) {
      return `handle ${body} ${this.fmtEmptyBraces(h.span.end, level)}`;
    }

    const lines: string[] = [`handle ${body} {`];
    let prevEndLine: number | null = h.body.span.endLine;
    for (const c of allClauses) {
      const leading = this.takeCommentsBefore(c.span.start);
      if (leading.length > 0) {
        const r = this.renderLeadingComments(leading, level + 1, prevEndLine, c.span.line);
        lines.push(...r.lines);
        if (r.blankBeforeNext) lines.push('');
      }
      const clauseStr =
        c.kind === 'ReturnClause'
          ? `return(${this.fmtParam(c.param)}) => ${this.consumeInlineCommentsBefore(c.body.span.start, level + 2)}${this.fmtExpr(c.body, level + 1, false)}`
          : `${c.effect.name}.${c.op.name}(${c.params.map((p) => this.fmtParam(p)).join(', ')}) => ${this.consumeInlineCommentsBefore(c.body.span.start, level + 2)}${this.fmtExpr(c.body, level + 1, false)}`;
      const suffix = this.consumeTrailingSuffix(c.span.endLine, h.span.end);
      lines.push(`${this.ind(level + 1)}${clauseStr},${suffix}`);
      prevEndLine = c.span.endLine;
    }
    const dangling = this.takeCommentsBefore(h.span.end);
    for (const c of dangling) lines.push(`${this.ind(level + 1)}${c.text}`);
    lines.push(`${this.ind(level)}}`);
    return lines.join('\n');
  }

  // -------------------------------------------------------------- patterns

  private fmtPattern(pat: Pattern): string {
    switch (pat.kind) {
      case 'WildcardPat':
        return '_';
      case 'BindPat':
        return pat.name;
      case 'LitPat': {
        const v = pat.value;
        switch (v.kind) {
          case 'IntLit': return v.raw;
          case 'FloatLit': return v.raw;
          case 'StringLit': return `"${escapeString(v.value)}"`;
          case 'BoolLit': return v.value ? 'true' : 'false';
          case 'UnitLit': return '()';
        }
      }
      case 'CtorPat': {
        const name = pat.qualifier ? `${pat.qualifier.name}.${pat.name.name}` : pat.name.name;
        if (pat.args.length === 0) return name;
        return `${name}(${pat.args.map((a) => this.fmtPattern(a)).join(', ')})`;
      }
      case 'TuplePat':
        return `(${pat.elements.map((e) => this.fmtPattern(e)).join(', ')})`;
      case 'ListPat': {
        const items = pat.elements.map((e) => this.fmtPattern(e));
        if (pat.rest) {
          items.push(pat.rest.kind === 'BindPat' ? `..${pat.rest.name}` : '..');
        }
        return `[${items.join(', ')}]`;
      }
      case 'RecordPat': {
        const name = pat.qualifier ? `${pat.qualifier.name}.${pat.typeName.name}` : pat.typeName.name;
        const items = pat.fields.map((f) => this.fmtFieldPat(f));
        if (pat.open) items.push('..');
        if (items.length === 0) return `${name} {}`;
        return `${name} { ${items.join(', ')} }`;
      }
      case 'Error':
        return '';
    }
  }

  private fmtFieldPat(f: FieldPat): string {
    return f.shorthand ? f.name.name : `${f.name.name}: ${this.fmtPattern(f.pattern)}`;
  }

  // -------------------------------------------------------------- types

  private fmtType(t: TypeExpr): string {
    switch (t.kind) {
      case 'NamedType': {
        const base = t.qualifier ? `${t.qualifier.name}.${t.name.name}` : t.name.name;
        if (t.args.length === 0) return base;
        return `${base}[${t.args.map((a) => this.fmtType(a)).join(', ')}]`;
      }
      case 'FnType': {
        const tps = this.fmtTypeParams(t.typeParams);
        const params = t.params.map((p) => this.fmtType(p)).join(', ');
        return `fn${tps}(${params}) -> ${this.fmtType(t.ret)}`;
      }
      case 'TupleType':
        return `(${t.elements.map((e) => this.fmtType(e)).join(', ')})`;
      case 'UnitType':
        return '()';
      case 'Error':
        return '';
    }
  }
}

function isMajorDecl(item: Item): boolean {
  return item.kind === 'FnDecl' || item.kind === 'TypeDecl' || item.kind === 'EffectDecl';
}

function needsBlankBetweenItems(prev: Item, cur: Item): boolean {
  // Always separate `use` block from following declarations/statements.
  if (prev.kind === 'UseDecl' && cur.kind !== 'UseDecl') return true;
  // Separate multi-line declarations cleanly.
  if (prev.kind === 'EffectDecl' || cur.kind === 'EffectDecl') return true;
  if (prev.kind === 'FnDecl' && !prev.exprBody) return true;
  if (cur.kind === 'FnDecl' && !cur.exprBody) return true;
  if (prev.kind === 'TypeDecl' && cur.kind !== 'TypeDecl') return true;
  if (isMajorDecl(prev) && !isMajorDecl(cur)) return true;
  return false;
}
