// Shared diagnostic type used by every stage (lexer, parser, checker, compiler, VM).
//
// Code ranges (each owner allocates within its range):
//   E00xx  lexer                     (frontend)
//   E01xx  parser / formatter        (frontend)
//   E02xx  name resolution / modules (checker)
//   E03xx  types                     (checker)
//   E04xx  compiler                  (runtime)
//   E05xx  runtime errors            (runtime)
//   W0xxx  warnings (any stage, same sub-ranges as above, e.g. W0301)

import type { Span } from './span.js';
import { formatPos, LineMap } from './span.js';

export type Severity = 'error' | 'warning' | 'info';

export interface DiagnosticLabel {
  span: Span;
  message: string;
  /** Defaults to the diagnostic's own file. */
  file?: string;
}

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file: string;
  span: Span;
  labels?: DiagnosticLabel[];
  notes?: string[];
  hint?: string;
}

export function makeDiagnostic(
  severity: Severity,
  code: string,
  message: string,
  file: string,
  span: Span,
  extra: Partial<Pick<Diagnostic, 'labels' | 'notes' | 'hint'>> = {},
): Diagnostic {
  const d: Diagnostic = { severity, code, message, file, span };
  if (extra.labels && extra.labels.length) d.labels = extra.labels;
  if (extra.notes && extra.notes.length) d.notes = extra.notes;
  if (extra.hint) d.hint = extra.hint;
  return d;
}

export function hasErrors(diags: readonly Diagnostic[]): boolean {
  return diags.some((d) => d.severity === 'error');
}

/** Sort by file, then offset, then severity (errors first). Stable. */
export function sortDiagnostics(diags: readonly Diagnostic[]): Diagnostic[] {
  const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return diags
    .map((d, i) => ({ d, i }))
    .sort(
      (a, b) =>
        (a.d.file < b.d.file ? -1 : a.d.file > b.d.file ? 1 : 0) ||
        a.d.span.start - b.d.span.start ||
        rank[a.d.severity] - rank[b.d.severity] ||
        a.i - b.i,
    )
    .map((x) => x.d);
}

/** One-line rendering: `file:line:col: error[E0101]: message`. */
export function formatDiagnosticShort(d: Diagnostic): string {
  return `${d.file}:${formatPos(d.span)}: ${d.severity}[${d.code}]: ${d.message}`;
}

/**
 * Multi-line rendering with a source excerpt and caret underline, e.g.
 *
 *   error[E0102]: expected `}` to close block opened at 3:5
 *    --> main.fg:7:1
 *     |
 *   7 | let y = 2
 *     | ^
 *     = hint: ...
 */
export function formatDiagnostic(d: Diagnostic, source?: string): string {
  const out: string[] = [];
  out.push(`${d.severity}[${d.code}]: ${d.message}`);
  out.push(` --> ${d.file}:${formatPos(d.span)}`);
  if (source !== undefined) {
    const lm = new LineMap(source);
    const excerpt = (span: Span, msg: string) => {
      const text = lm.lineText(span.line);
      const gutter = String(span.line);
      const pad = ' '.repeat(gutter.length);
      const width = span.endLine === span.line ? Math.max(1, span.endCol - span.col) : Math.max(1, text.length - span.col + 1);
      out.push(`${pad} |`);
      out.push(`${gutter} | ${text}`);
      out.push(`${pad} | ${' '.repeat(Math.max(0, span.col - 1))}${'^'.repeat(width)}${msg ? ' ' + msg : ''}`);
    };
    excerpt(d.span, '');
    for (const l of d.labels ?? []) if (!l.file || l.file === d.file) excerpt(l.span, l.message);
  } else {
    for (const l of d.labels ?? []) out.push(`  - ${l.file ?? d.file}:${formatPos(l.span)}: ${l.message}`);
  }
  for (const n of d.notes ?? []) out.push(`  = note: ${n}`);
  if (d.hint) out.push(`  = hint: ${d.hint}`);
  return out.join('\n');
}
