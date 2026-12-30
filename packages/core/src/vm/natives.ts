// Native stdlib implementations executed by the FORGE VM.
//
// All natives are pure, deterministic, heap-accounted, and free of host I/O or ambient state.
// Every entry corresponds 1-to-1 with `NATIVE_SIGNATURES` in `src/stdlib/signatures.ts`.

import { NATIVE_SIGNATURES } from '../stdlib/signatures.js';
import { VMTrap } from './errors.js';
import type {
  HeapAllocator,
  IntVal,
  ListVal,
  MapEntry,
  MapVal,
  Value,
} from './values.js';
import {
  compareValues,
  deepEqual,
  listAt,
  listToArray,
  makeBool,
  makeFloat,
  makeInt,
  mapBinarySearch,
  showValue,
  validateMapKey,
} from './values.js';

export type NativeImpl = (args: Value[], heap: HeapAllocator) => Value;

function expectInt(v: Value, fn: string, argIdx: number): number {
  if (v.kind !== 'int') {
    throw new VMTrap('TypeError', `${fn}: expected Int for argument ${argIdx + 1}, got ${v.kind}`);
  }
  return v.value;
}

function expectFloat(v: Value, fn: string, argIdx: number): number {
  if (v.kind !== 'float') {
    throw new VMTrap('TypeError', `${fn}: expected Float for argument ${argIdx + 1}, got ${v.kind}`);
  }
  return v.value;
}

function expectString(v: Value, fn: string, argIdx: number): string {
  if (v.kind !== 'string') {
    throw new VMTrap('TypeError', `${fn}: expected String for argument ${argIdx + 1}, got ${v.kind}`);
  }
  return v.value;
}

function expectList(v: Value, fn: string, argIdx: number): ListVal {
  if (v.kind !== 'list') {
    throw new VMTrap('TypeError', `${fn}: expected List for argument ${argIdx + 1}, got ${v.kind}`);
  }
  return v;
}

function expectMap(v: Value, fn: string, argIdx: number): MapVal {
  if (v.kind !== 'map') {
    throw new VMTrap('TypeError', `${fn}: expected Map for argument ${argIdx + 1}, got ${v.kind}`);
  }
  return v;
}

function makeSome(heap: HeapAllocator, v: Value): Value {
  return heap.makeAdt('Option', 'Some', [v]);
}

function makeNone(heap: HeapAllocator): Value {
  return heap.makeAdt('Option', 'None', []);
}

function floatToSafeInt(n: number, fn: string): IntVal {
  if (!Number.isFinite(n)) {
    throw new VMTrap('InvalidOperation', `${fn}: cannot convert ${n} to Int`);
  }
  return makeInt(n);
}

export const NATIVE_IMPLS: Readonly<Record<string, NativeImpl>> = {
  // ---- general ----
  show(args, heap) {
    const maxChars = Math.max(1024, heap.remainingHeapUnits() * 8);
    const text = showValue(args[0]!, false, maxChars);
    return heap.makeString(text);
  },

  // ---- list ----
  len(args) {
    const list = expectList(args[0]!, 'len', 0);
    return makeInt(list.len);
  },

  list_get(args) {
    const list = expectList(args[0]!, 'list_get', 0);
    const idx = expectInt(args[1]!, 'list_get', 1);
    if (idx < 0 || idx >= list.len) {
      throw new VMTrap(
        'IndexOutOfBounds',
        `list index ${idx} out of bounds for list of length ${list.len}`,
      );
    }
    return listAt(list, idx);
  },

  nth(args, heap) {
    const list = expectList(args[0]!, 'nth', 0);
    const idx = expectInt(args[1]!, 'nth', 1);
    if (idx < 0 || idx >= list.len) {
      return makeNone(heap);
    }
    return makeSome(heap, listAt(list, idx));
  },

  push(args, heap) {
    const list = expectList(args[0]!, 'push', 0);
    return heap.pushList(list, args[1]!);
  },

  range(args, heap) {
    const start = expectInt(args[0]!, 'range', 0);
    const end = expectInt(args[1]!, 'range', 1);
    if (start >= end) {
      return heap.makeList([]);
    }
    const count = end - start;
    if (!Number.isSafeInteger(count) || count > heap.remainingHeapUnits() + 16) {
      throw new VMTrap('HeapLimit', `range(${start}, ${end}) exceeds heap limit`);
    }
    const elems: Value[] = new Array<Value>(count);
    for (let i = 0; i < count; i++) {
      elems[i] = makeInt(start + i);
    }
    return heap.makeList(elems);
  },

  reverse(args, heap) {
    const list = expectList(args[0]!, 'reverse', 0);
    const elems: Value[] = new Array<Value>(list.len);
    for (let i = 0; i < list.len; i++) {
      elems[i] = listAt(list, list.len - 1 - i);
    }
    return heap.makeList(elems);
  },

  sort(args, heap) {
    const list = expectList(args[0]!, 'sort', 0);
    if (list.len <= 1) return list;
    const copy = listToArray(list);
    copy.sort((a, b) => compareValues(a, b));
    return heap.makeList(copy);
  },

  __sort_keyed(args, heap) {
    const list = expectList(args[0]!, '__sort_keyed', 0);
    const pairs: { key: Value; val: Value; idx: number }[] = new Array(list.len);
    for (let i = 0; i < list.len; i++) {
      const item = listAt(list, i);
      if (item.kind !== 'tuple' || item.elements.length !== 2) {
        throw new VMTrap('TypeError', `__sort_keyed: expected (key, value) pair`);
      }
      pairs[i] = { key: item.elements[0]!, val: item.elements[1]!, idx: i };
    }
    pairs.sort((a, b) => compareValues(a.key, b.key) || a.idx - b.idx);
    const out: Value[] = new Array<Value>(pairs.length);
    for (let i = 0; i < pairs.length; i++) {
      out[i] = pairs[i]!.val;
    }
    return heap.makeList(out);
  },

  concat(args, heap) {
    const outer = expectList(args[0]!, 'concat', 0);
    let total = 0;
    for (let i = 0; i < outer.len; i++) {
      const sub = expectList(listAt(outer, i), 'concat', 0);
      total += sub.len;
      if (total > heap.remainingHeapUnits() + 16) {
        throw new VMTrap('HeapLimit', `concat result exceeds heap limit`);
      }
    }
    const elems: Value[] = new Array<Value>(total);
    let pos = 0;
    for (let i = 0; i < outer.len; i++) {
      const sub = listAt(outer, i) as ListVal;
      for (let j = 0; j < sub.len; j++) {
        elems[pos++] = listAt(sub, j);
      }
    }
    return heap.makeList(elems);
  },

  take(args, heap) {
    const list = expectList(args[0]!, 'take', 0);
    const n = expectInt(args[1]!, 'take', 1);
    const count = Math.max(0, Math.min(n, list.len));
    return heap.makeListView(list.buf, list.start, count, 2);
  },

  drop(args, heap) {
    const list = expectList(args[0]!, 'drop', 0);
    const n = expectInt(args[1]!, 'drop', 1);
    const skip = Math.max(0, Math.min(n, list.len));
    return heap.makeListView(list.buf, list.start + skip, list.len - skip, 2);
  },

  list_slice(args, heap) {
    const list = expectList(args[0]!, 'list_slice', 0);
    const rawStart = expectInt(args[1]!, 'list_slice', 1);
    const rawEnd = expectInt(args[2]!, 'list_slice', 2);
    const s = Math.max(0, Math.min(rawStart, list.len));
    const e = Math.max(s, Math.min(rawEnd, list.len));
    return heap.makeListView(list.buf, list.start + s, e - s, 2);
  },

  head(args, heap) {
    const list = expectList(args[0]!, 'head', 0);
    if (list.len === 0) return makeNone(heap);
    return makeSome(heap, listAt(list, 0));
  },

  tail(args, heap) {
    const list = expectList(args[0]!, 'tail', 0);
    if (list.len <= 1) return heap.makeList([]);
    return heap.makeListView(list.buf, list.start + 1, list.len - 1, 2);
  },

  contains(args) {
    const list = expectList(args[0]!, 'contains', 0);
    const target = args[1]!;
    for (let i = 0; i < list.len; i++) {
      if (deepEqual(listAt(list, i), target)) return makeBool(true);
    }
    return makeBool(false);
  },

  zip(args, heap) {
    const a = expectList(args[0]!, 'zip', 0);
    const b = expectList(args[1]!, 'zip', 1);
    const n = Math.min(a.len, b.len);
    const out: Value[] = new Array<Value>(n);
    for (let i = 0; i < n; i++) {
      out[i] = heap.makeTuple([listAt(a, i), listAt(b, i)]);
    }
    return heap.makeList(out);
  },

  enumerate(args, heap) {
    const list = expectList(args[0]!, 'enumerate', 0);
    const out: Value[] = new Array<Value>(list.len);
    for (let i = 0; i < list.len; i++) {
      out[i] = heap.makeTuple([makeInt(i), listAt(list, i)]);
    }
    return heap.makeList(out);
  },

  // ---- string ----
  str_len(args) {
    const s = expectString(args[0]!, 'str_len', 0);
    let count = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i++;
      }
      count++;
    }
    return makeInt(count);
  },

  join(args, heap) {
    const list = expectList(args[0]!, 'join', 0);
    const sep = expectString(args[1]!, 'join', 1);
    const parts: string[] = new Array<string>(list.len);
    let totalChars = 0;
    const maxChars = Math.max(1024, heap.remainingHeapUnits() * 8);
    for (let i = 0; i < list.len; i++) {
      const item = expectString(listAt(list, i), 'join', 0);
      totalChars += item.length + (i > 0 ? sep.length : 0);
      if (totalChars > maxChars) {
        throw new VMTrap('HeapLimit', `join result exceeds heap limit`);
      }
      parts[i] = item;
    }
    return heap.makeString(parts.join(sep));
  },

  split(args, heap) {
    const s = expectString(args[0]!, 'split', 0);
    const sep = expectString(args[1]!, 'split', 1);
    const raw = sep === '' ? [...s] : s.split(sep);
    const out: Value[] = new Array<Value>(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = heap.makeString(raw[i]!);
    }
    return heap.makeList(out);
  },

  chars(args, heap) {
    const s = expectString(args[0]!, 'chars', 0);
    const cps = [...s];
    const out: Value[] = new Array<Value>(cps.length);
    for (let i = 0; i < cps.length; i++) {
      out[i] = heap.makeString(cps[i]!);
    }
    return heap.makeList(out);
  },

  substring(args, heap) {
    const s = expectString(args[0]!, 'substring', 0);
    const rawStart = expectInt(args[1]!, 'substring', 1);
    const rawEnd = expectInt(args[2]!, 'substring', 2);
    const cps = [...s];
    const start = Math.max(0, Math.min(rawStart, cps.length));
    const end = Math.max(start, Math.min(rawEnd, cps.length));
    return heap.makeString(cps.slice(start, end).join(''));
  },

  trim(args, heap) {
    const s = expectString(args[0]!, 'trim', 0);
    return heap.makeString(s.trim());
  },

  upper(args, heap) {
    const s = expectString(args[0]!, 'upper', 0);
    return heap.makeString(s.toUpperCase());
  },

  lower(args, heap) {
    const s = expectString(args[0]!, 'lower', 0);
    return heap.makeString(s.toLowerCase());
  },

  starts_with(args) {
    const s = expectString(args[0]!, 'starts_with', 0);
    const prefix = expectString(args[1]!, 'starts_with', 1);
    return makeBool(s.startsWith(prefix));
  },

  ends_with(args) {
    const s = expectString(args[0]!, 'ends_with', 0);
    const suffix = expectString(args[1]!, 'ends_with', 1);
    return makeBool(s.endsWith(suffix));
  },

  str_contains(args) {
    const s = expectString(args[0]!, 'str_contains', 0);
    const needle = expectString(args[1]!, 'str_contains', 1);
    return makeBool(s.includes(needle));
  },

  replace(args, heap) {
    const s = expectString(args[0]!, 'replace', 0);
    const from = expectString(args[1]!, 'replace', 1);
    const to = expectString(args[2]!, 'replace', 2);
    if (from === '') {
      // Guard against blowing heap with empty-pattern replacement
      const est = s.length + (s.length + 1) * to.length;
      if (est > Math.max(1024, heap.remainingHeapUnits() * 8)) {
        throw new VMTrap('HeapLimit', `replace result exceeds heap limit`);
      }
      return heap.makeString(s.split('').join(to));
    }
    const parts = s.split(from);
    const est = s.length + (parts.length - 1) * Math.max(0, to.length - from.length);
    if (est > Math.max(1024, heap.remainingHeapUnits() * 8)) {
      throw new VMTrap('HeapLimit', `replace result exceeds heap limit`);
    }
    return heap.makeString(parts.join(to));
  },

  parse_int(args, heap) {
    const s = expectString(args[0]!, 'parse_int', 0).trim();
    if (!/^[+-]?\d+$/.test(s)) return makeNone(heap);
    const n = Number(s);
    if (!Number.isSafeInteger(n)) return makeNone(heap);
    return makeSome(heap, makeInt(n));
  },

  parse_float(args, heap) {
    const s = expectString(args[0]!, 'parse_float', 0).trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) {
      return makeNone(heap);
    }
    const n = Number(s);
    if (!Number.isFinite(n)) return makeNone(heap);
    return makeSome(heap, makeFloat(n));
  },

  // ---- math ----
  to_float(args) {
    return makeFloat(expectInt(args[0]!, 'to_float', 0));
  },

  floor(args) {
    return floatToSafeInt(Math.floor(expectFloat(args[0]!, 'floor', 0)), 'floor');
  },

  ceil(args) {
    return floatToSafeInt(Math.ceil(expectFloat(args[0]!, 'ceil', 0)), 'ceil');
  },

  round(args) {
    return floatToSafeInt(Math.round(expectFloat(args[0]!, 'round', 0)), 'round');
  },

  trunc(args) {
    return floatToSafeInt(Math.trunc(expectFloat(args[0]!, 'trunc', 0)), 'trunc');
  },

  sqrt(args) {
    const x = expectFloat(args[0]!, 'sqrt', 0);
    return makeFloat(Math.sqrt(x));
  },

  abs(args) {
    const n = expectInt(args[0]!, 'abs', 0);
    return makeInt(Math.abs(n));
  },

  fabs(args) {
    const x = expectFloat(args[0]!, 'fabs', 0);
    return makeFloat(Math.abs(x));
  },

  min(args) {
    const a = expectInt(args[0]!, 'min', 0);
    const b = expectInt(args[1]!, 'min', 1);
    return makeInt(a <= b ? a : b);
  },

  max(args) {
    const a = expectInt(args[0]!, 'max', 0);
    const b = expectInt(args[1]!, 'max', 1);
    return makeInt(a >= b ? a : b);
  },

  fmin(args) {
    const a = expectFloat(args[0]!, 'fmin', 0);
    const b = expectFloat(args[1]!, 'fmin', 1);
    return makeFloat(Math.min(a, b));
  },

  fmax(args) {
    const a = expectFloat(args[0]!, 'fmax', 0);
    const b = expectFloat(args[1]!, 'fmax', 1);
    return makeFloat(Math.max(a, b));
  },

  pow(args) {
    const a = expectFloat(args[0]!, 'pow', 0);
    const b = expectFloat(args[1]!, 'pow', 1);
    return makeFloat(Math.pow(a, b));
  },

  // ---- persistent map ----
  map_empty(_args, heap) {
    return heap.makeMap([]);
  },

  map_insert(args, heap) {
    const m = expectMap(args[0]!, 'map_insert', 0);
    const key = args[1]!;
    const value = args[2]!;
    validateMapKey(key);
    const idx = mapBinarySearch(m.entries, key);
    if (idx >= 0) {
      const next = m.entries.slice();
      next[idx] = { key, value };
      return heap.makeMap(next);
    }
    const insertAt = -(idx + 1);
    const next: MapEntry[] = new Array<MapEntry>(m.entries.length + 1);
    for (let i = 0; i < insertAt; i++) next[i] = m.entries[i]!;
    next[insertAt] = { key, value };
    for (let i = insertAt; i < m.entries.length; i++) next[i + 1] = m.entries[i]!;
    return heap.makeMap(next);
  },

  map_get(args, heap) {
    const m = expectMap(args[0]!, 'map_get', 0);
    const key = args[1]!;
    validateMapKey(key);
    const idx = mapBinarySearch(m.entries, key);
    if (idx < 0) return makeNone(heap);
    return makeSome(heap, m.entries[idx]!.value);
  },

  map_remove(args, heap) {
    const m = expectMap(args[0]!, 'map_remove', 0);
    const key = args[1]!;
    validateMapKey(key);
    const idx = mapBinarySearch(m.entries, key);
    if (idx < 0) return m;
    const next: MapEntry[] = new Array<MapEntry>(m.entries.length - 1);
    for (let i = 0; i < idx; i++) next[i] = m.entries[i]!;
    for (let i = idx + 1; i < m.entries.length; i++) next[i - 1] = m.entries[i]!;
    return heap.makeMap(next);
  },

  map_has(args) {
    const m = expectMap(args[0]!, 'map_has', 0);
    const key = args[1]!;
    validateMapKey(key);
    return makeBool(mapBinarySearch(m.entries, key) >= 0);
  },

  map_keys(args, heap) {
    const m = expectMap(args[0]!, 'map_keys', 0);
    const out: Value[] = new Array<Value>(m.entries.length);
    for (let i = 0; i < m.entries.length; i++) out[i] = m.entries[i]!.key;
    return heap.makeList(out);
  },

  map_values(args, heap) {
    const m = expectMap(args[0]!, 'map_values', 0);
    const out: Value[] = new Array<Value>(m.entries.length);
    for (let i = 0; i < m.entries.length; i++) out[i] = m.entries[i]!.value;
    return heap.makeList(out);
  },

  map_size(args) {
    const m = expectMap(args[0]!, 'map_size', 0);
    return makeInt(m.entries.length);
  },

  map_from_list(args, heap) {
    const list = expectList(args[0]!, 'map_from_list', 0);
    const raw: { key: Value; value: Value; idx: number }[] = new Array(list.len);
    for (let i = 0; i < list.len; i++) {
      const item = listAt(list, i);
      if (item.kind !== 'tuple' || item.elements.length !== 2) {
        throw new VMTrap('TypeError', `map_from_list: expected (key, value) tuple`);
      }
      const key = item.elements[0]!;
      validateMapKey(key);
      raw[i] = { key, value: item.elements[1]!, idx: i };
    }
    raw.sort((a, b) => compareValues(a.key, b.key) || a.idx - b.idx);
    const entries: MapEntry[] = [];
    for (let i = 0; i < raw.length; i++) {
      const cur = raw[i]!;
      if (entries.length > 0 && compareValues(entries[entries.length - 1]!.key, cur.key) === 0) {
        // Later duplicate wins
        entries[entries.length - 1] = { key: cur.key, value: cur.value };
      } else {
        entries.push({ key: cur.key, value: cur.value });
      }
    }
    return heap.makeMap(entries);
  },

  map_to_list(args, heap) {
    const m = expectMap(args[0]!, 'map_to_list', 0);
    const out: Value[] = new Array<Value>(m.entries.length);
    for (let i = 0; i < m.entries.length; i++) {
      const e = m.entries[i]!;
      out[i] = heap.makeTuple([e.key, e.value]);
    }
    return heap.makeList(out);
  },
};

export function getNativeImpl(name: string): NativeImpl | undefined {
  return NATIVE_IMPLS[name];
}

export function verifyNativeCompleteness(): { missing: string[]; extra: string[] } {
  const sigNames = new Set(NATIVE_SIGNATURES.map((s) => s.name));
  const implNames = new Set(Object.keys(NATIVE_IMPLS));
  const missing = [...sigNames].filter((n) => !implNames.has(n));
  const extra = [...implNames].filter((n) => !sigNames.has(n));
  return { missing, extra };
}
