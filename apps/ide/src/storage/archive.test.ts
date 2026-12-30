import { describe, expect, it } from 'vitest';
import {
  buildProjectJson,
  buildProjectZip,
  normalizeFilePath,
  parseProjectJson,
  parseProjectZip,
} from './archive.js';

describe('archive import/export', () => {
  it('normalizes file paths safely and ensures .fg suffix', () => {
    expect(normalizeFilePath('/foo/../bar/baz')).toBe('foo/bar/baz.fg');
    expect(normalizeFilePath('geometry.fg')).toBe('geometry.fg');
    expect(normalizeFilePath('')).toBe('untitled.fg');
  });

  it('round-trips project JSON manifest', () => {
    const files = { 'main.fg': 'print(1)', 'util.fg': 'fn id(x) = x' };
    const json = buildProjectJson(files, 'main.fg', 'hello\n');
    const parsed = parseProjectJson(json);
    expect(parsed.files).toEqual(files);
    expect(parsed.entry).toBe('main.fg');
    expect(parsed.stdin).toBe('hello\n');
  });

  it('round-trips project ZIP archive via fflate', () => {
    const files = { 'main.fg': 'use util\nprint(util.n)', 'util.fg': 'let n = 42' };
    const zipBytes = buildProjectZip(files, 'main.fg', '42\n');
    const parsed = parseProjectZip(zipBytes);
    expect(parsed.files).toEqual(files);
    expect(parsed.entry).toBe('main.fg');
    expect(parsed.stdin).toBe('42\n');
  });
});
