// Runtime value representations, deterministic structural equality/ordering,
// canonical `show()` formatting, and JSON-serializable debugger rendering.

import type { Span } from '../span.js';
import { VMTrap } from './errors.js';

export interface IntVal {
  readonly kind: 'int';
  readonly value: number;
}

export interface FloatVal {
  readonly kind: 'float';
  readonly value: number;
}

export interface BoolVal {
  readonly kind: 'bool';
  readonly value: boolean;
}

export interface UnitVal {
  readonly kind: 'unit';
}

export interface StringVal {
  readonly kind: 'string';
  readonly id: number;
  readonly value: string;
}

/**
 * Persistent immutable list backed by an append-only slice buffer.
 *
 * Invariant: indices `0 .. buf.length - 1` of `buf` are never mutated once written.
 * - `tail`, `take`, `drop`, `slice`, and `[a, ..rest]` are O(1) time & heap.
 * - Linear `push` (when `start + len === buf.length`) is O(1) time & heap.
 * - Branching `push` (e.g., multi-shot continuations or shared prefixes) copies into a fresh buffer.
 */
export interface ListVal {
  readonly kind: 'list';
  readonly id: number;
  readonly buf: Value[];
  readonly start: number;
  readonly len: number;
}

export interface TupleVal {
  readonly kind: 'tuple';
  readonly id: number;
  readonly elements: readonly Value[];
}

export interface RecordVal {
  readonly kind: 'record';
  readonly id: number;
  readonly typeName: string;
  readonly fieldOrder: readonly string[];
  readonly fields: Readonly<Record<string, Value>>;
}

export interface AdtVal {
  readonly kind: 'adt';
  readonly id: number;
  readonly typeName: string;
  readonly tag: string;
  readonly fields: readonly Value[];
}

export interface MapEntry {
  readonly key: Value;
  readonly value: Value;
}

/** Persistent map with entries kept in deterministic sorted key order. */
export interface MapVal {
  readonly kind: 'map';
  readonly id: number;
  readonly entries: readonly MapEntry[];
}

export interface ClosureVal {
  readonly kind: 'closure';
  readonly id: number;
  readonly chunkId: number;
  readonly name: string;
  readonly arity: number;
  readonly upvalues: readonly Value[];
}

export interface NativeVal {
  readonly kind: 'native';
  readonly name: string;
  readonly arity: number;
}

export interface CtorVal {
  readonly kind: 'ctor';
  readonly typeName: string;
  readonly tag: string;
  readonly arity: number;
}

export interface CapturedFrame {
  readonly chunkId: number;
  readonly closure: ClosureVal;
  readonly pc: number;
  readonly locals: Value[];
  /** Stack base relative to the captured handler's `stackBase`. */
  readonly relStackBase: number;
  /** Index into `ContVal.handlers` if this frame is a handler's body frame, else -1. */
  readonly handlerSlot: number;
}

export interface CapturedHandler {
  readonly clauses: ReadonlyMap<string, ClosureVal>;
  readonly returnClause: ClosureVal | null;
  readonly relFrameIndex: number;
  readonly relStackBase: number;
  readonly effects: readonly string[];
  readonly ops: readonly string[];
  readonly file: string;
  readonly span: Span;
}

export interface ContVal {
  readonly kind: 'continuation';
  readonly id: number;
  readonly effect: string;
  readonly op: string;
  readonly frames: readonly CapturedFrame[];
  readonly stack: readonly Value[];
  readonly handlers: readonly CapturedHandler[];
}

export interface ModuleVal {
  readonly kind: 'module';
  readonly id: number;
  readonly name: string;
  readonly exports: Readonly<Record<string, Value>>;
}

export interface CellVal {
  readonly kind: 'cell';
  readonly id: number;
  value: Value;
}

export type Value =
  | IntVal
  | FloatVal
  | BoolVal
  | UnitVal
  | StringVal
  | ListVal
  | TupleVal
  | RecordVal
  | AdtVal
  | MapVal
  | ClosureVal
  | NativeVal
  | CtorVal
  | ContVal
  | ModuleVal
  | CellVal;

export interface RenderedValue {
  kind: Value['kind'];
  text: string;
  ref?: number;
}

/** Allocator interface implemented by the VM to enforce deterministic IDs and `maxHeap`. */
export interface HeapAllocator {
  allocId(units: number): number;
  remainingHeapUnits(): number;
  chargeSteps(n: number): void;
  makeString(s: string): StringVal;
  makeList(elements: Value[]): ListVal;
  makeListView(buf: Value[], start: number, len: number, units?: number): ListVal;
  pushList(list: ListVal, item: Value): ListVal;
  makeTuple(elements: Value[]): TupleVal;
  makeRecord(typeName: string, fieldOrder: readonly string[], fields: Record<string, Value>): RecordVal;
  makeAdt(typeName: string, tag: string, fields: Value[]): AdtVal;
  makeMap(entries: MapEntry[]): MapVal;
  makeClosure(chunkId: number, name: string, arity: number, upvalues: Value[]): ClosureVal;
  makeCell(initial: Value): CellVal;
  makeModule(name: string, exports: Record<string, Value>): ModuleVal;
  makeContinuation(
    effect: string,
    op: string,
    frames: CapturedFrame[],
    stack: Value[],
    handlers: CapturedHandler[],
  ): ContVal;
}

// ---- Singletons & small int cache ----

export const UNIT_VAL: UnitVal = Object.freeze({ kind: 'unit' });
export const TRUE_VAL: BoolVal = Object.freeze({ kind: 'bool', value: true });
export const FALSE_VAL: BoolVal = Object.freeze({ kind: 'bool', value: false });

const SMALL_INT_MIN = -128;
const SMALL_INT_MAX = 1024;
const SMALL_INTS: IntVal[] = [];
for (let i = SMALL_INT_MIN; i <= SMALL_INT_MAX; i++) {
  SMALL_INTS.push(Object.freeze({ kind: 'int', value: i }));
}

export function makeBool(b: boolean): BoolVal {
  return b ? TRUE_VAL : FALSE_VAL;
}

/** Construct an Int value, verifying it stays within ±(2^53 - 1). */
export function makeInt(n: number): IntVal {
  if (!Number.isSafeInteger(n)) {
    throw new VMTrap('IntOverflow', `integer overflow: value exceeds safe range ±(2^53 - 1)`);
  }
  const normalized = n === 0 ? 0 : n;
  if (normalized >= SMALL_INT_MIN && normalized <= SMALL_INT_MAX) {
    return SMALL_INTS[normalized - SMALL_INT_MIN]!;
  }
  return { kind: 'int', value: normalized };
}

export function makeFloat(n: number): FloatVal {
  return { kind: 'float', value: n };
}

// ---- List helpers ----

export function listAt(list: ListVal, index: number): Value {
  return list.buf[list.start + index]!;
}

export function listToArray(list: ListVal): Value[] {
  if (list.len === 0) return [];
  return list.buf.slice(list.start, list.start + list.len);
}

// ---- Heap unit sizing ----

export function stringHeapCost(s: string): number {
  return 1 + Math.ceil(s.length / 8);
}

export function heapSizeOf(v: Value): number {
  switch (v.kind) {
    case 'string':
      return stringHeapCost(v.value);
    case 'list':
      return 2 + v.len;
    case 'tuple':
      return 1 + v.elements.length;
    case 'record':
      return 2 + v.fieldOrder.length * 2;
    case 'adt':
      return 2 + v.fields.length;
    case 'map':
      return 2 + v.entries.length * 2;
    case 'closure':
      return 2 + v.upvalues.length;
    case 'continuation':
      return 4 + v.frames.length * 4 + v.stack.length + v.handlers.length * 2;
    case 'module':
      return 2 + Object.keys(v.exports).length;
    case 'cell':
      return 2;
    default:
      return 0;
  }
}

export function heapIdOf(v: Value): number | undefined {
  switch (v.kind) {
    case 'string':
    case 'list':
    case 'tuple':
    case 'record':
    case 'adt':
    case 'map':
    case 'closure':
    case 'continuation':
    case 'module':
    case 'cell':
      return v.id;
    default:
      return undefined;
  }
}

// ---- Canonical formatting (`show`) ----

function formatFloat(n: number): string {
  if (Number.isNaN(n)) return 'NaN';
  if (n === Infinity) return 'Infinity';
  if (n === -Infinity) return '-Infinity';
  const normalized = Object.is(n, -0) ? 0 : n;
  const s = String(normalized);
  if (s.includes('.') || s.includes('e') || s.includes('E')) return s;
  return `${s}.0`;
}

function escapeForgeString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    switch (ch) {
      case '\\':
        out += '\\\\';
        break;
      case '"':
        out += '\\"';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default:
        out += ch;
        break;
    }
  }
  out += '"';
  return out;
}

type ShowTask =
  | { kind: 'val'; value: Value; quoted: boolean }
  | { kind: 'lit'; text: string };

/**
 * Format a FORGE value to its canonical string representation.
 *
 * Uses an explicit stack (no JS recursion) and enforces `maxChars` so DAG-shared
 * exponential structures cannot crash or hang the host.
 */
export function showValue(root: Value, quoted = false, maxChars = 2_000_000): string {
  // Fast path for primitives
  if (root.kind === 'string') {
    const res = quoted ? escapeForgeString(root.value) : root.value;
    if (res.length > maxChars) {
      throw new VMTrap('HeapLimit', `string formatting exceeded limit (${maxChars} chars)`);
    }
    return res;
  }
  if (root.kind === 'int') return String(root.value);
  if (root.kind === 'float') return formatFloat(root.value);
  if (root.kind === 'bool') return root.value ? 'true' : 'false';
  if (root.kind === 'unit') return '()';

  const parts: string[] = [];
  let totalChars = 0;
  const append = (s: string) => {
    totalChars += s.length;
    if (totalChars > maxChars) {
      throw new VMTrap('HeapLimit', `formatted string exceeded heap limit (${maxChars} chars)`);
    }
    parts.push(s);
  };

  const stack: ShowTask[] = [{ kind: 'val', value: root, quoted }];
  while (stack.length > 0) {
    const task = stack.pop()!;
    if (task.kind === 'lit') {
      append(task.text);
      continue;
    }
    const v = task.value;
    switch (v.kind) {
      case 'int':
        append(String(v.value));
        break;
      case 'float':
        append(formatFloat(v.value));
        break;
      case 'bool':
        append(v.value ? 'true' : 'false');
        break;
      case 'unit':
        append('()');
        break;
      case 'string':
        append(task.quoted ? escapeForgeString(v.value) : v.value);
        break;
      case 'closure':
        append(v.name && !v.name.startsWith('<lambda') ? `<fn ${v.name}>` : '<fn>');
        break;
      case 'native':
        append(`<fn ${v.name}>`);
        break;
      case 'ctor':
        append(`<ctor ${v.tag}>`);
        break;
      case 'continuation':
        append(`<continuation ${v.effect}.${v.op}>`);
        break;
      case 'module':
        append(`<module ${v.name}>`);
        break;
      case 'cell':
        stack.push({ kind: 'lit', text: ')' });
        stack.push({ kind: 'val', value: v.value, quoted: true });
        stack.push({ kind: 'lit', text: 'Cell(' });
        break;
      case 'list':
        if (v.len === 0) {
          append('[]');
        } else {
          stack.push({ kind: 'lit', text: ']' });
          for (let i = v.len - 1; i >= 0; i--) {
            stack.push({ kind: 'val', value: v.buf[v.start + i]!, quoted: true });
            if (i > 0) stack.push({ kind: 'lit', text: ', ' });
          }
          stack.push({ kind: 'lit', text: '[' });
        }
        break;
      case 'tuple':
        stack.push({ kind: 'lit', text: ')' });
        for (let i = v.elements.length - 1; i >= 0; i--) {
          stack.push({ kind: 'val', value: v.elements[i]!, quoted: true });
          if (i > 0) stack.push({ kind: 'lit', text: ', ' });
        }
        stack.push({ kind: 'lit', text: '(' });
        break;
      case 'adt':
        if (v.fields.length === 0) {
          append(v.tag);
        } else {
          stack.push({ kind: 'lit', text: ')' });
          for (let i = v.fields.length - 1; i >= 0; i--) {
            stack.push({ kind: 'val', value: v.fields[i]!, quoted: true });
            if (i > 0) stack.push({ kind: 'lit', text: ', ' });
          }
          stack.push({ kind: 'lit', text: `${v.tag}(` });
        }
        break;
      case 'record':
        if (v.fieldOrder.length === 0) {
          append(`${v.typeName} {}`);
        } else {
          stack.push({ kind: 'lit', text: ' }' });
          for (let i = v.fieldOrder.length - 1; i >= 0; i--) {
            const fname = v.fieldOrder[i]!;
            stack.push({ kind: 'val', value: v.fields[fname]!, quoted: true });
            stack.push({ kind: 'lit', text: `${fname}: ` });
            if (i > 0) stack.push({ kind: 'lit', text: ', ' });
          }
          stack.push({ kind: 'lit', text: `${v.typeName} { ` });
        }
        break;
      case 'map':
        if (v.entries.length === 0) {
          append('{}');
        } else {
          stack.push({ kind: 'lit', text: '}' });
          for (let i = v.entries.length - 1; i >= 0; i--) {
            const entry = v.entries[i]!;
            stack.push({ kind: 'val', value: entry.value, quoted: true });
            stack.push({ kind: 'lit', text: ': ' });
            stack.push({ kind: 'val', value: entry.key, quoted: true });
            if (i > 0) stack.push({ kind: 'lit', text: ', ' });
          }
          stack.push({ kind: 'lit', text: '{' });
        }
        break;
    }
  }
  return parts.join('');
}

/** Render a value concisely for debugger snapshots (capped preview length). */
export function renderValue(v: Value, maxLen = 160): RenderedValue {
  let text: string;
  try {
    text = showValue(v, true, maxLen + 32);
    if (text.length > maxLen) {
      text = `${text.slice(0, maxLen - 1)}…`;
    }
  } catch {
    text = `<${v.kind} ...>`;
  }
  const ref = heapIdOf(v);
  return ref !== undefined ? { kind: v.kind, text, ref } : { kind: v.kind, text };
}

// ---- Structural equality (iterative, bounded) ----

export function deepEqual(a: Value, b: Value, maxComparisons = 1_000_000): boolean {
  const work: [Value, Value][] = [[a, b]];
  let ops = 0;

  while (work.length > 0) {
    if (++ops > maxComparisons) {
      throw new VMTrap('StepLimit', `structural equality exceeded comparison budget`);
    }
    const [x, y] = work.pop()!;
    if (x === y) continue;
    if (x.kind !== y.kind) return false;

    switch (x.kind) {
      case 'unit':
        continue;
      case 'int':
        if (x.value !== (y as IntVal).value) return false;
        continue;
      case 'float':
        if (x.value !== (y as FloatVal).value) return false;
        continue;
      case 'bool':
        if (x.value !== (y as BoolVal).value) return false;
        continue;
      case 'string':
        if (x.value !== (y as StringVal).value) return false;
        continue;
      case 'list': {
        const yl = y as ListVal;
        if (x.len !== yl.len) return false;
        for (let i = x.len - 1; i >= 0; i--) {
          work.push([x.buf[x.start + i]!, yl.buf[yl.start + i]!]);
        }
        continue;
      }
      case 'tuple': {
        const yt = y as TupleVal;
        if (x.elements.length !== yt.elements.length) return false;
        for (let i = x.elements.length - 1; i >= 0; i--) {
          work.push([x.elements[i]!, yt.elements[i]!]);
        }
        continue;
      }
      case 'adt': {
        const ya = y as AdtVal;
        if (x.tag !== ya.tag || x.typeName !== ya.typeName || x.fields.length !== ya.fields.length) {
          return false;
        }
        for (let i = x.fields.length - 1; i >= 0; i--) {
          work.push([x.fields[i]!, ya.fields[i]!]);
        }
        continue;
      }
      case 'record': {
        const yr = y as RecordVal;
        if (x.typeName !== yr.typeName || x.fieldOrder.length !== yr.fieldOrder.length) {
          return false;
        }
        for (let i = x.fieldOrder.length - 1; i >= 0; i--) {
          const fname = x.fieldOrder[i]!;
          const yv = yr.fields[fname];
          if (yv === undefined) return false;
          work.push([x.fields[fname]!, yv]);
        }
        continue;
      }
      case 'map': {
        const ym = y as MapVal;
        if (x.entries.length !== ym.entries.length) return false;
        for (let i = x.entries.length - 1; i >= 0; i--) {
          work.push([x.entries[i]!.value, ym.entries[i]!.value]);
          work.push([x.entries[i]!.key, ym.entries[i]!.key]);
        }
        continue;
      }
      case 'ctor': {
        const yc = y as CtorVal;
        if (x.typeName !== yc.typeName || x.tag !== yc.tag) return false;
        continue;
      }
      case 'native': {
        if (x.name !== (y as NativeVal).name) return false;
        continue;
      }
      case 'closure':
      case 'continuation':
      case 'module':
      case 'cell':
        return false;
    }
  }
  return true;
}

// ---- Deterministic ordering for `< <= > >=`, `sort`, `Map` keys ----

function keyTypeRank(k: Value['kind']): number {
  switch (k) {
    case 'bool':
      return 0;
    case 'int':
      return 1;
    case 'float':
      return 2;
    case 'string':
      return 3;
    case 'tuple':
      return 4;
    case 'list':
      return 5;
    case 'unit':
      return 6;
    default:
      return 99;
  }
}

export function validateMapKey(v: Value): void {
  if (v.kind !== 'int' && v.kind !== 'string' && v.kind !== 'bool') {
    throw new VMTrap('InvalidOperation', `map keys must be Int, String, or Bool, got ${v.kind}`);
  }
}

/** Deterministic total order on comparable values (Int, Float, String, Bool, Tuple, List, Unit). */
export function compareValues(a: Value, b: Value, maxSteps = 200_000): number {
  const work: [Value, Value][] = [[a, b]];
  let ops = 0;

  while (work.length > 0) {
    if (++ops > maxSteps) {
      throw new VMTrap('StepLimit', `comparison exceeded budget`);
    }
    const [x, y] = work.pop()!;
    if (x === y) continue;
    if (x.kind !== y.kind) {
      const rx = keyTypeRank(x.kind);
      const ry = keyTypeRank(y.kind);
      if (rx === 99 || ry === 99) {
        throw new VMTrap('TypeError', `cannot compare ${x.kind} and ${y.kind}`);
      }
      return rx < ry ? -1 : 1;
    }
    switch (x.kind) {
      case 'unit':
        continue;
      case 'bool': {
        const yb = (y as BoolVal).value;
        if (x.value !== yb) return x.value ? 1 : -1;
        continue;
      }
      case 'int': {
        const yi = (y as IntVal).value;
        if (x.value !== yi) return x.value < yi ? -1 : 1;
        continue;
      }
      case 'float': {
        const yf = (y as FloatVal).value;
        const xNan = Number.isNaN(x.value);
        const yNan = Number.isNaN(yf);
        if (xNan || yNan) {
          if (xNan && yNan) continue;
          return xNan ? 1 : -1;
        }
        if (x.value !== yf) return x.value < yf ? -1 : 1;
        continue;
      }
      case 'string': {
        const ys = (y as StringVal).value;
        if (x.value !== ys) return x.value < ys ? -1 : 1;
        continue;
      }
      case 'tuple': {
        const yt = y as TupleVal;
        const n = Math.min(x.elements.length, yt.elements.length);
        if (x.elements.length !== yt.elements.length) {
          // Compare common prefix first, then length
          for (let i = n - 1; i >= 0; i--) {
            work.push([x.elements[i]!, yt.elements[i]!]);
          }
          // Length tiebreaker handled only if all elements equal: check inline below
          let cmp = 0;
          for (let i = 0; i < n; i++) {
            cmp = compareValues(x.elements[i]!, yt.elements[i]!, maxSteps - ops);
            if (cmp !== 0) return cmp;
          }
          return x.elements.length < yt.elements.length ? -1 : 1;
        }
        for (let i = n - 1; i >= 0; i--) {
          work.push([x.elements[i]!, yt.elements[i]!]);
        }
        continue;
      }
      case 'list': {
        const yl = y as ListVal;
        const n = Math.min(x.len, yl.len);
        for (let i = 0; i < n; i++) {
          const cmp = compareValues(x.buf[x.start + i]!, yl.buf[yl.start + i]!, maxSteps - ops);
          if (cmp !== 0) return cmp;
        }
        if (x.len !== yl.len) return x.len < yl.len ? -1 : 1;
        continue;
      }
      default:
        throw new VMTrap('TypeError', `values of type ${x.kind} are not orderable`);
    }
  }
  return 0;
}

// ---- Map binary search helpers ----

export function mapBinarySearch(entries: readonly MapEntry[], key: Value): number {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = compareValues(entries[mid]!.key, key);
    if (cmp === 0) return mid;
    if (cmp < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return -(lo + 1);
}
