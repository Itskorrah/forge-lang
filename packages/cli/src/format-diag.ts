import { LineMap, formatPos } from '@forge/core';
import type { Diagnostic, Span } from '@forge/core';
import type { RuntimeErrorInfo } from './core-bridge.js';

export interface RenderOptions {
  color?: boolean;
}

interface Palette {
  red: (s: string) => string;
  yellow: (s: string) => string;
  cyan: (s: string) => string;
  blue: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
}

function makePalette(color: boolean): Palette {
  if (!color) {
    const id = (s: string) => s;
    return { red: id, yellow: id, cyan: id, blue: id, dim: id, bold: id };
  }
  const wrap = (code: string) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
  return {
    red: wrap('1;31'),
    yellow: wrap('1;33'),
    cyan: wrap('1;36'),
    blue: wrap('34'),
    dim: wrap('2'),
    bold: wrap('1'),
  };
}

export function shouldUseColor(streamIsTTY: boolean | undefined): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(streamIsTTY);
}

function renderSnippet(
  source: string,
  span: Span,
  caretLabel: string,
  severityColor: (s: string) => string,
  pal: Palette,
): string[] {
  const lm = new LineMap(source);
  const lineNum = Math.max(1, Math.min(span.line, lm.lineStarts.length));
  const text = lm.lineText(lineNum);
  const gutter = String(lineNum);
  const pad = ' '.repeat(gutter.length);
  const col = Math.max(1, span.col);
  const width =
    span.endLine === span.line
      ? Math.max(1, span.endCol - span.col)
      : Math.max(1, text.length - col + 1);
  const carets = '^'.repeat(width);
  const labelText = caretLabel ? ` ${caretLabel}` : '';
  const out: string[] = [];
  if (lineNum > 1) {
    const prev = lm.lineText(lineNum - 1);
    const prevGutter = String(lineNum - 1).padStart(gutter.length, ' ');
    out.push(`${pal.dim(`${prevGutter} | ${prev}`)}`);
  }
  out.push(`${pal.blue(gutter)} ${pal.blue('|')} ${text}`);
  out.push(
    `${pad} ${pal.blue('|')} ${' '.repeat(Math.max(0, col - 1))}${severityColor(carets + labelText)}`,
  );
  return out;
}

export function renderDiagnostic(
  d: Diagnostic,
  files: Record<string, string>,
  opts: RenderOptions = {},
): string {
  const pal = makePalette(Boolean(opts.color));
  const sevColor =
    d.severity === 'error' ? pal.red : d.severity === 'warning' ? pal.yellow : pal.cyan;

  const lines: string[] = [];
  lines.push(`${sevColor(`${d.severity}[${d.code}]`)}: ${pal.bold(d.message)}`);
  lines.push(` ${pal.blue('-->')} ${d.file}:${formatPos(d.span)}`);

  const src = files[d.file];
  if (src !== undefined) {
    const gutterLen = String(Math.max(1, d.span.line)).length;
    lines.push(`${' '.repeat(gutterLen)} ${pal.blue('|')}`);
    lines.push(...renderSnippet(src, d.span, '', sevColor, pal));
    for (const label of d.labels ?? []) {
      const targetFile = label.file ?? d.file;
      const targetSrc = files[targetFile];
      if (targetSrc !== undefined) {
        if (targetFile !== d.file) {
          lines.push(` ${pal.blue(':::')} ${targetFile}:${formatPos(label.span)}`);
        }
        lines.push(...renderSnippet(targetSrc, label.span, label.message, pal.cyan, pal));
      } else {
        lines.push(`  - ${targetFile}:${formatPos(label.span)}: ${label.message}`);
      }
    }
  } else {
    for (const label of d.labels ?? []) {
      lines.push(`  - ${label.file ?? d.file}:${formatPos(label.span)}: ${label.message}`);
    }
  }

  for (const note of d.notes ?? []) {
    lines.push(`  ${pal.cyan('= note:')} ${note}`);
  }
  if (d.hint) {
    lines.push(`  ${pal.cyan('= hint:')} ${d.hint}`);
  }
  return lines.join('\n');
}

export function renderDiagnostics(
  diagnostics: readonly Diagnostic[],
  files: Record<string, string>,
  opts: RenderOptions = {},
): string {
  return diagnostics.map((d) => renderDiagnostic(d, files, opts)).join('\n\n');
}

export function renderRuntimeError(
  err: RuntimeErrorInfo,
  files: Record<string, string>,
  opts: RenderOptions = {},
): string {
  const pal = makePalette(Boolean(opts.color));
  const lines: string[] = [];
  const codeTag = err.code ? `[${err.code}]` : '';
  lines.push(`${pal.red(`runtime error${codeTag} (${err.kind})`)}: ${pal.bold(err.message)}`);

  if (err.file && err.span) {
    lines.push(` ${pal.blue('-->')} ${err.file}:${formatPos(err.span)}`);
    const src = files[err.file];
    if (src !== undefined) {
      const gutterLen = String(Math.max(1, err.span.line)).length;
      lines.push(`${' '.repeat(gutterLen)} ${pal.blue('|')}`);
      lines.push(...renderSnippet(src, err.span, err.kind, pal.red, pal));
    }
  }

  if (err.trace && err.trace.length > 0) {
    lines.push(`${pal.dim('stack trace:')}`);
    for (const frame of err.trace) {
      const loc =
        frame.file && frame.span
          ? `${frame.file}:${formatPos(frame.span)}`
          : frame.file ?? '<unknown>';
      lines.push(`  at ${pal.bold(frame.fn)} ${pal.dim(`(${loc})`)}`);
    }
  }

  return lines.join('\n');
}
