import { describe, expect, it } from 'vitest';
import {
  formatDiagnostic,
  formatDiagnosticShort,
  hasErrors,
  makeDiagnostic,
  sortDiagnostics,
} from '../../src/diagnostics.js';
import {
  DUMMY_SPAN,
  formatPos,
  joinSpans,
  LineMap,
  makeSpan,
  spanContains,
  spanEnd,
  spanStart,
} from '../../src/span.js';

describe('span utilities', () => {
  it('maps offsets and line/col accurately across LF, CRLF, and CR', () => {
    const src = 'abc\ndef\r\nghi\rjkl';
    const lm = new LineMap(src);
    expect(lm.lineStarts).toEqual([0, 4, 9, 13]);
    expect(lm.lineText(1)).toBe('abc');
    expect(lm.lineText(2)).toBe('def');
    expect(lm.lineText(3)).toBe('ghi');
    expect(lm.lineText(4)).toBe('jkl');
    expect(lm.lineText(99)).toBe('');

    expect(lm.position(0)).toEqual({ offset: 0, line: 1, col: 1 });
    expect(lm.position(4)).toEqual({ offset: 4, line: 2, col: 1 });
    expect(lm.position(10)).toEqual({ offset: 10, line: 3, col: 2 });
    expect(lm.offset(3, 2)).toBe(10);

    const s1 = lm.span(0, 3);
    const s2 = lm.span(9, 12);
    const joined = joinSpans(s1, s2);
    expect(joined).toEqual(makeSpan({ offset: 0, line: 1, col: 1 }, { offset: 12, line: 3, col: 4 }));
    expect(spanContains(s1, 0)).toBe(true);
    expect(spanContains(s1, 3)).toBe(false);
    expect(spanStart(s2)).toEqual({ start: 9, end: 9, line: 3, col: 1, endLine: 3, endCol: 1 });
    expect(spanEnd(s1)).toEqual({ start: 3, end: 3, line: 1, col: 4, endLine: 1, endCol: 4 });
    expect(formatPos(DUMMY_SPAN)).toBe('1:1');
  });
});

describe('diagnostic utilities', () => {
  it('sorts, filters, and renders diagnostics with source excerpts, labels, notes, and hints', () => {
    const src = 'let x = 1\nlet y = x + true\n';
    const lm = new LineMap(src);
    const dWarn = makeDiagnostic('warning', 'W0301', 'unused variable `x`', 'a.fg', lm.span(4, 5));
    const dErr = makeDiagnostic('error', 'E0301', 'cannot add Int and Bool', 'a.fg', lm.span(22, 26), {
      labels: [{ span: lm.span(18, 19), message: 'this has type Int' }],
      notes: ['`+` requires matching Num operands'],
      hint: 'convert or remove the Bool operand',
    });
    const dFileB = makeDiagnostic('info', 'I0001', 'note in b', 'b.fg', lm.span(0, 1));

    expect(hasErrors([dWarn, dFileB])).toBe(false);
    expect(hasErrors([dWarn, dErr])).toBe(true);

    const sorted = sortDiagnostics([dFileB, dErr, dWarn]);
    expect(sorted.map((d) => d.code)).toEqual(['W0301', 'E0301', 'I0001']);

    expect(formatDiagnosticShort(dErr)).toBe('a.fg:2:13: error[E0301]: cannot add Int and Bool');

    const pretty = formatDiagnostic(dErr, src);
    expect(pretty).toContain('error[E0301]: cannot add Int and Bool');
    expect(pretty).toContain('--> a.fg:2:13');
    expect(pretty).toContain('^^^^');
    expect(pretty).toContain('this has type Int');
    expect(pretty).toContain('= note: `+` requires matching Num operands');
    expect(pretty).toContain('= hint: convert or remove the Bool operand');
  });
});
