// Source spans shared by every compiler stage.
//
// Offsets are 0-based UTF-16 code-unit offsets into the source string
// (`end` is exclusive). Lines and columns are 1-based; columns count UTF-16
// code units. `endLine`/`endCol` describe the position of `end`.

export interface Span {
  start: number;
  end: number;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
}

export interface Position {
  offset: number;
  line: number;
  col: number;
}

export const DUMMY_SPAN: Span = Object.freeze({ start: 0, end: 0, line: 1, col: 1, endLine: 1, endCol: 1 });

export function makeSpan(start: Position, end: Position): Span {
  return { start: start.offset, end: end.offset, line: start.line, col: start.col, endLine: end.line, endCol: end.col };
}

/** Smallest span covering both `a` and `b`. */
export function joinSpans(a: Span, b: Span): Span {
  const first = a.start <= b.start ? a : b;
  const last = a.end >= b.end ? a : b;
  return { start: first.start, end: last.end, line: first.line, col: first.col, endLine: last.endLine, endCol: last.endCol };
}

/** Zero-width span at the end of `s`. */
export function spanEnd(s: Span): Span {
  return { start: s.end, end: s.end, line: s.endLine, col: s.endCol, endLine: s.endLine, endCol: s.endCol };
}

/** Zero-width span at the start of `s`. */
export function spanStart(s: Span): Span {
  return { start: s.start, end: s.start, line: s.line, col: s.col, endLine: s.line, endCol: s.col };
}

export function spanContains(s: Span, offset: number): boolean {
  return offset >= s.start && offset < s.end;
}

/** Maps offsets to line/column positions for a given source text. */
export class LineMap {
  /** Offsets at which each line starts. */
  readonly lineStarts: number[];
  constructor(readonly source: string) {
    const starts = [0];
    for (let i = 0; i < source.length; i++) {
      const c = source.charCodeAt(i);
      if (c === 10) starts.push(i + 1);
      else if (c === 13) {
        if (source.charCodeAt(i + 1) === 10) i++;
        starts.push(i + 1);
      }
    }
    this.lineStarts = starts;
  }
  position(offset: number): Position {
    const o = Math.max(0, Math.min(offset, this.source.length));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= o) lo = mid;
      else hi = mid - 1;
    }
    return { offset: o, line: lo + 1, col: o - this.lineStarts[lo]! + 1 };
  }
  span(start: number, end: number): Span {
    return makeSpan(this.position(start), this.position(end));
  }
  /** Offset of 1-based line/col. */
  offset(line: number, col: number): number {
    const ls = this.lineStarts[Math.max(0, Math.min(line - 1, this.lineStarts.length - 1))]!;
    return Math.min(this.source.length, ls + col - 1);
  }
  lineText(line: number): string {
    const s = this.lineStarts[line - 1];
    if (s === undefined) return '';
    const e = this.lineStarts[line] ?? this.source.length;
    return this.source.slice(s, e).replace(/\r?\n$|\r$/, '');
  }
}

export function formatPos(s: Span): string {
  return `${s.line}:${s.col}`;
}
