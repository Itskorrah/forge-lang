// FORGE Stack Virtual Machine with explicit call frames, algebraic effect handlers,
// multi-shot delimited continuations, sandboxed host effects, resource limits,
// deterministic execution, checkpoints, and a full debugger/inspector API.

import type { Span } from '../span.js';
import { DUMMY_SPAN } from '../span.js';
import type { Chunk, Program } from '../compiler/bytecode.js';
import { Op } from '../compiler/bytecode.js';
import type { RuntimeError, RuntimeErrorKind, StackFrameInfo } from './errors.js';
import { RUNTIME_ERROR_CODES, VMTrap } from './errors.js';
import { getNativeImpl } from './natives.js';
import type {
  AdtVal,
  CapturedFrame,
  CapturedHandler,
  CellVal,
  ClosureVal,
  ContVal,
  HeapAllocator,
  ListVal,
  MapEntry,
  MapVal,
  ModuleVal,
  RecordVal,
  RenderedValue,
  StringVal,
  TupleVal,
  Value,
} from './values.js';
import {
  compareValues,
  deepEqual,
  FALSE_VAL,
  heapIdOf,
  heapSizeOf,
  listAt,
  makeBool,
  makeFloat,
  makeInt,
  renderValue,
  showValue,
  stringHeapCost,
  TRUE_VAL,
  UNIT_VAL,
} from './values.js';

export type VMState = 'ready' | 'running' | 'paused' | 'halted' | 'error';

export interface PerformEvent {
  kind: 'perform';
  step: number;
  effect: string;
  op: string;
  args: RenderedValue[];
  /** Handler IDs searched from innermost to outermost. */
  searched: number[];
  /** Matched handler ID, `'host'` if handled by sandbox host, or `null` if unhandled. */
  found: number | 'host' | null;
  continuationId?: number;
  captured?: {
    frames: { fn: string; file: string; pc: number; line: number }[];
    stackSlots: number;
    handlerIds: number[];
  };
  file: string;
  span: Span;
}

export interface ResumeEvent {
  kind: 'resume';
  step: number;
  continuationId: number;
  effect: string;
  op: string;
  value: RenderedValue;
  reinstalledFrames: number;
  reinstalledHandlers: number;
  file: string;
  span: Span;
}

export type EffectEvent = PerformEvent | ResumeEvent;

export interface VMTraceHooks {
  onStep?: (step: number, chunkId: number, pc: number, op: Op) => void;
  onPerform?: (event: PerformEvent) => void;
  onResume?: (event: ResumeEvent) => void;
  onError?: (error: RuntimeError) => void;
}

export interface VMOptions {
  maxSteps?: number;
  maxDepth?: number;
  maxHeap?: number;
  seed?: number;
  stdin?: string | string[];
  clockStart?: number;
  clockStep?: number;
  /** Periodic checkpoint interval for fast deterministic step-back (`0` disables). */
  checkpointInterval?: number;
  /** Maximum checkpoints retained in memory. */
  maxCheckpoints?: number;
  /** Record perform/resume events in `vm.effectEvents` for inspector timeline. */
  recordEffectEvents?: boolean;
  /** Maximum effect events retained when `recordEffectEvents` is true. */
  maxEffectEvents?: number;
  trace?: VMTraceHooks;
}

export interface VMStats {
  steps: number;
  maxDepth: number;
  heap: number;
}

export interface FrameSnapshot {
  index: number;
  chunkId: number;
  fn: string;
  file: string;
  pc: number;
  span: Span;
  line: number;
  stackBase: number;
  handlerId: number | null;
  locals: { slot: number; name: string; value: RenderedValue }[];
  upvalues: { index: number; name: string; value: RenderedValue }[];
}

export interface HandlerSnapshot {
  id: number;
  effects: string[];
  ops: string[];
  frameIndex: number;
  stackDepth: number;
  hasReturnClause: boolean;
  file: string;
  span: Span;
}

export interface HeapObjectSnapshot {
  id: number;
  kind: string;
  size: number;
  preview: string;
  fields?: { key: string; value: RenderedValue }[];
  elements?: RenderedValue[];
  continuation?: {
    effect: string;
    op: string;
    frameCount: number;
    stackSize: number;
    frames: { fn: string; file: string; pc: number; line: number }[];
    handlers: { effects: string[]; ops: string[]; relFrameIndex: number }[];
  };
}

export interface VMSnapshot {
  state: VMState;
  stepCount: number;
  pc: number;
  chunkId: number;
  fn: string;
  file: string;
  span: Span;
  line: number;
  frames: FrameSnapshot[];
  stack: RenderedValue[];
  handlers: HandlerSnapshot[];
  heap: HeapObjectSnapshot[];
  stdout: string;
  stats: VMStats;
  error: RuntimeError | null;
  result: RenderedValue | null;
}

export interface StepResult {
  status: 'ok' | 'breakpoint' | 'paused' | 'halted' | 'error';
  stepCount: number;
  error: RuntimeError | null;
}

export interface VMRunResult {
  ok: boolean;
  stdout: string;
  value: Value | null;
  error: RuntimeError | null;
  stats: VMStats;
}

interface CallFrame {
  chunkId: number;
  closure: ClosureVal;
  pc: number;
  locals: Value[];
  stackBase: number;
  handlerId: number | null;
}

interface HandlerEntry {
  id: number;
  clauses: ReadonlyMap<string, ClosureVal>;
  returnClause: ClosureVal | null;
  frameIndex: number;
  stackBase: number;
  effects: readonly string[];
  ops: readonly string[];
  file: string;
  span: Span;
}

interface VMCheckpoint {
  stepCount: number;
  frames: CallFrame[];
  stack: Value[];
  handlers: HandlerEntry[];
  globals: Value[];
  stdout: string;
  stdinCursor: number;
  rngState: number;
  clockValue: number;
  nextHeapId: number;
  nextHandlerId: number;
  heapUnits: number;
  maxObservedDepth: number;
  effectEventCount: number;
}

const DEFAULT_MAX_STEPS = 1_000_000;
const DEFAULT_MAX_DEPTH = 256;
const DEFAULT_MAX_HEAP = 500_000;
const DEFAULT_SEED = 42;
const DEFAULT_MAX_CHECKPOINTS = 64;
const DEFAULT_MAX_EFFECT_EVENTS = 2_000;

function parseStdin(stdin?: string | string[]): string[] {
  if (stdin === undefined) return [];
  if (Array.isArray(stdin)) return stdin.slice();
  if (stdin === '') return [];
  const lines = stdin.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export class VM implements HeapAllocator {
  readonly program: Program;
  readonly maxSteps: number;
  readonly maxDepth: number;
  readonly maxHeap: number;

  private readonly initialSeed: number;
  private readonly initialStdin: string[];
  private readonly initialClockStart: number;
  private readonly clockStep: number;
  private readonly checkpointInterval: number;
  private readonly maxCheckpoints: number;
  private readonly recordEffectEvents: boolean;
  private readonly maxEffectEvents: number;
  private readonly trace?: VMTraceHooks;

  private frames: CallFrame[] = [];
  private stack: Value[] = [];
  private handlers: HandlerEntry[] = [];
  private globals: Value[] = [];
  private stdoutBuf = '';
  private stdinLines: string[] = [];
  private stdinCursor = 0;
  private rngState = 0;
  private clockValue = 0;
  private nextHeapId = 1;
  private nextHandlerId = 1;
  private heapUnits = 0;
  private _stepCount = 0;
  private maxObservedDepth = 0;
  private cancelled = false;
  private pauseRequested = false;
  private _state: VMState = 'ready';
  private _result: Value | null = null;
  private _error: RuntimeError | null = null;
  private breakpoints: Map<string, Set<number>> = new Map();
  private checkpoints: Map<number, VMCheckpoint> = new Map();
  private _effectEvents: EffectEvent[] = [];

  constructor(program: Program, opts: VMOptions = {}) {
    this.program = program;
    this.maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
    this.maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
    this.maxHeap = opts.maxHeap ?? DEFAULT_MAX_HEAP;
    this.initialSeed = (opts.seed ?? DEFAULT_SEED) >>> 0;
    this.initialStdin = parseStdin(opts.stdin);
    this.initialClockStart = opts.clockStart ?? 0;
    this.clockStep = opts.clockStep ?? 1;
    this.checkpointInterval = opts.checkpointInterval ?? 0;
    this.maxCheckpoints = opts.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;
    this.recordEffectEvents = opts.recordEffectEvents ?? false;
    this.maxEffectEvents = opts.maxEffectEvents ?? DEFAULT_MAX_EFFECT_EVENTS;
    this.trace = opts.trace;

    this.reset();
  }

  get state(): VMState {
    return this._state;
  }

  get stepCount(): number {
    return this._stepCount;
  }

  get stdout(): string {
    return this.stdoutBuf;
  }

  get result(): Value | null {
    return this._result;
  }

  get error(): RuntimeError | null {
    return this._error;
  }

  get stats(): VMStats {
    return {
      steps: this._stepCount,
      maxDepth: this.maxObservedDepth,
      heap: this.heapUnits,
    };
  }

  get effectEvents(): readonly EffectEvent[] {
    return this._effectEvents;
  }

  /** Reset VM to step 0 with the exact same initial seed, stdin, clock, and breakpoints. */
  reset(): void {
    this.frames = [];
    this.stack = [];
    this.handlers = [];
    this.globals = new Array<Value>(this.program.globals.length);
    for (let i = 0; i < this.program.globals.length; i++) {
      const info = this.program.globals[i]!;
      if (info.kind === 'native') {
        const impl = getNativeImpl(info.name);
        // Arity checked in native invocation or signature lookup
        this.globals[i] = {
          kind: 'native',
          name: info.name,
          arity: impl ? -1 : 0,
        };
      } else {
        this.globals[i] = UNIT_VAL;
      }
    }
    this.stdoutBuf = '';
    this.stdinLines = this.initialStdin.slice();
    this.stdinCursor = 0;
    this.rngState = this.initialSeed;
    this.clockValue = this.initialClockStart;
    this.nextHeapId = 1;
    this.nextHandlerId = 1;
    this.heapUnits = 0;
    this._stepCount = 0;
    this.maxObservedDepth = 0;
    this.cancelled = false;
    this.pauseRequested = false;
    this._state = 'ready';
    this._result = null;
    this._error = null;
    this.checkpoints.clear();
    this._effectEvents = [];

    const entryChunk = this.program.chunks[this.program.entryChunkId];
    if (!entryChunk) {
      this._state = 'error';
      this._error = {
        kind: 'InvalidOperation',
        code: RUNTIME_ERROR_CODES.InvalidOperation,
        message: `invalid entry chunk id ${this.program.entryChunkId}`,
        file: this.program.entryFile,
        span: DUMMY_SPAN,
        trace: [],
      };
      return;
    }

    const entryClosure: ClosureVal = {
      kind: 'closure',
      id: 0,
      chunkId: entryChunk.id,
      name: entryChunk.name,
      arity: entryChunk.arity,
      upvalues: [],
    };
    const locals = new Array<Value>(entryChunk.localCount).fill(UNIT_VAL);
    this.frames.push({
      chunkId: entryChunk.id,
      closure: entryClosure,
      pc: 0,
      locals,
      stackBase: 0,
      handlerId: null,
    });
    this.maxObservedDepth = 1;
  }

  cancel(): void {
    this.cancelled = true;
  }

  pause(): void {
    this.pauseRequested = true;
  }

  setBreakpoints(file: string, lines: number[]): void {
    if (lines.length === 0) {
      this.breakpoints.delete(file);
    } else {
      this.breakpoints.set(file, new Set(lines));
    }
  }

  clearBreakpoints(): void {
    this.breakpoints.clear();
  }

  // ---- HeapAllocator implementation ----

  allocId(units: number): number {
    const next = this.heapUnits + units;
    if (next > this.maxHeap) {
      throw new VMTrap(
        'HeapLimit',
        `heap limit exceeded (${next} > ${this.maxHeap} abstract units)`,
      );
    }
    this.heapUnits = next;
    return this.nextHeapId++;
  }

  remainingHeapUnits(): number {
    return Math.max(0, this.maxHeap - this.heapUnits);
  }

  chargeSteps(n: number): void {
    this._stepCount += n;
    if (this._stepCount > this.maxSteps) {
      throw new VMTrap('StepLimit', `step limit exceeded (${this.maxSteps} steps)`);
    }
  }

  makeString(s: string): StringVal {
    const id = this.allocId(stringHeapCost(s));
    return { kind: 'string', id, value: s };
  }

  makeList(elements: Value[]): ListVal {
    const id = this.allocId(2 + elements.length);
    return { kind: 'list', id, buf: elements, start: 0, len: elements.length };
  }

  makeListView(buf: Value[], start: number, len: number, units = 2): ListVal {
    const id = this.allocId(units);
    return { kind: 'list', id, buf, start, len };
  }

  pushList(list: ListVal, item: Value): ListVal {
    if (list.start + list.len === list.buf.length) {
      const id = this.allocId(2);
      list.buf.push(item);
      return { kind: 'list', id, buf: list.buf, start: list.start, len: list.len + 1 };
    }
    const fresh = list.buf.slice(list.start, list.start + list.len);
    fresh.push(item);
    return this.makeList(fresh);
  }

  makeTuple(elements: Value[]): TupleVal {
    const id = this.allocId(1 + elements.length);
    return { kind: 'tuple', id, elements };
  }

  makeRecord(
    typeName: string,
    fieldOrder: readonly string[],
    fields: Record<string, Value>,
  ): RecordVal {
    const id = this.allocId(2 + fieldOrder.length * 2);
    return { kind: 'record', id, typeName, fieldOrder, fields };
  }

  makeAdt(typeName: string, tag: string, fields: Value[]): AdtVal {
    const id = this.allocId(2 + fields.length);
    return { kind: 'adt', id, typeName, tag, fields };
  }

  makeMap(entries: MapEntry[]): MapVal {
    const id = this.allocId(2 + entries.length * 2);
    return { kind: 'map', id, entries };
  }

  makeClosure(chunkId: number, name: string, arity: number, upvalues: Value[]): ClosureVal {
    const id = this.allocId(2 + upvalues.length);
    return { kind: 'closure', id, chunkId, name, arity, upvalues };
  }

  makeCell(initial: Value): CellVal {
    const id = this.allocId(2);
    return { kind: 'cell', id, value: initial };
  }

  makeModule(name: string, exports: Record<string, Value>): ModuleVal {
    const id = this.allocId(2 + Object.keys(exports).length);
    return { kind: 'module', id, name, exports };
  }

  makeContinuation(
    effect: string,
    op: string,
    frames: CapturedFrame[],
    stack: Value[],
    handlers: CapturedHandler[],
  ): ContVal {
    const cost = 4 + frames.length * 4 + stack.length + handlers.length * 2;
    const id = this.allocId(cost);
    return { kind: 'continuation', id, effect, op, frames, stack, handlers };
  }

  // ---- Deterministic PRNG (Mulberry32) ----

  private nextRandU32(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  private randIntInclusive(lo: number, hi: number): number {
    if (lo > hi) {
      throw new VMTrap('InvalidOperation', `Random.int: lower bound ${lo} > upper bound ${hi}`);
    }
    if (lo === hi) return lo;
    const diff = hi - lo;
    if (diff < 0xffffffff) {
      const span = diff + 1;
      // Rejection sampling for exact uniformity
      const limit = Math.floor(0x100000000 / span) * span;
      let r = this.nextRandU32();
      while (r >= limit) {
        r = this.nextRandU32();
      }
      return lo + (r % span);
    }
    // 53-bit deterministic float in [0, 1)
    const a = this.nextRandU32() >>> 5; // 27 bits
    const b = this.nextRandU32() >>> 6; // 26 bits
    const unit = (a * 67108864 + b) / 9007199254740992;
    const res = lo + Math.floor(unit * (diff + 1));
    return Math.min(hi, Math.max(lo, res));
  }

  // ---- Execution control ----

  /** Execute a single bytecode instruction. */
  step(): StepResult {
    if (this._state === 'halted') {
      return { status: 'halted', stepCount: this._stepCount, error: null };
    }
    if (this._state === 'error') {
      return { status: 'error', stepCount: this._stepCount, error: this._error };
    }

    if (this.checkpointInterval > 0 && this._stepCount > 0 && this._stepCount % this.checkpointInterval === 0) {
      this.saveCheckpoint();
    }

    this._state = 'running';
    const frame = this.frames[this.frames.length - 1];
    if (!frame) {
      this._state = 'halted';
      return { status: 'halted', stepCount: this._stepCount, error: null };
    }

    if (this.cancelled) {
      this.trap('Cancelled', 'execution cancelled', frame.pc);
      return { status: 'error', stepCount: this._stepCount, error: this._error };
    }

    if (this._stepCount >= this.maxSteps) {
      this.trap('StepLimit', `step limit exceeded (${this.maxSteps} steps)`, frame.pc);
      return { status: 'error', stepCount: this._stepCount, error: this._error };
    }

    const chunk = this.program.chunks[frame.chunkId]!;
    const instrPc = frame.pc;
    if (instrPc < 0 || instrPc >= chunk.code.length) {
      this.trap('InvalidOperation', `program counter out of bounds (${instrPc})`, Math.max(0, chunk.code.length - 1));
      return { status: 'error', stepCount: this._stepCount, error: this._error };
    }

    const ins = chunk.code[instrPc]!;
    frame.pc = instrPc + 1;
    this._stepCount++;

    if (this.trace?.onStep) {
      this.trace.onStep(this._stepCount, chunk.id, instrPc, ins.op);
    }

    try {
      this.execOp(ins.op, ins.a, ins.b, chunk, frame, instrPc);
    } catch (e) {
      if (e instanceof VMTrap) {
        // Restore pc to the faulting instruction so snapshots/traces point directly at it
        frame.pc = instrPc;
        this.trap(e.kind, e.message, instrPc);
        return { status: 'error', stepCount: this._stepCount, error: this._error };
      }
      // Defensive catch so no host error ever leaks uncaught
      frame.pc = instrPc;
      const msg = e instanceof Error ? e.message : String(e);
      this.trap('InvalidOperation', `internal VM error: ${msg}`, instrPc);
      return { status: 'error', stepCount: this._stepCount, error: this._error };
    }

    if ((this._state as VMState) === 'halted') {
      return { status: 'halted', stepCount: this._stepCount, error: null };
    }
    this._state = 'paused';
    return { status: 'ok', stepCount: this._stepCount, error: null };
  }

  /** Run to completion (ignoring breakpoints). */
  run(): VMRunResult {
    this.pauseRequested = false;
    while (this._state !== 'halted' && this._state !== 'error') {
      this.step();
    }
    return {
      ok: this._state === 'halted',
      stdout: this.stdoutBuf,
      value: this._result,
      error: this._error,
      stats: this.stats,
    };
  }

  /** Continue execution until a breakpoint, pause, halt, or error. */
  continue(): StepResult {
    this.pauseRequested = false;
    if (this._state === 'halted') return { status: 'halted', stepCount: this._stepCount, error: null };
    if (this._state === 'error') return { status: 'error', stepCount: this._stepCount, error: this._error };

    let prev = this.currentLocation();
    let stepped = false;

    while (true) {
      if (this.pauseRequested) {
        this.pauseRequested = false;
        this._state = 'paused';
        return { status: 'paused', stepCount: this._stepCount, error: null };
      }

      const res = this.step();
      stepped = true;
      if (res.status === 'halted' || res.status === 'error') return res;

      const cur = this.currentLocation();
      if (
        stepped &&
        cur &&
        this.hasBreakpoint(cur.file, cur.line) &&
        (!prev || cur.file !== prev.file || cur.line !== prev.line || cur.depth !== prev.depth)
      ) {
        this._state = 'paused';
        return { status: 'breakpoint', stepCount: this._stepCount, error: null };
      }
      prev = cur;
    }
  }

  /** Step into: advance until source (file, line) changes (or call enters a new line), halt, or error. */
  stepInto(): StepResult {
    this.pauseRequested = false;
    if (this._state === 'halted') return { status: 'halted', stepCount: this._stepCount, error: null };
    if (this._state === 'error') return { status: 'error', stepCount: this._stepCount, error: this._error };

    const start = this.currentLocation();
    while (true) {
      const res = this.step();
      if (res.status === 'halted' || res.status === 'error') return res;
      if (this.pauseRequested) {
        this.pauseRequested = false;
        return { status: 'paused', stepCount: this._stepCount, error: null };
      }
      const cur = this.currentLocation();
      if (!cur || !start) return res;
      if (cur.file === '<bootstrap>') continue;
      if (cur.file !== start.file || cur.line !== start.line || cur.depth !== start.depth) {
        return { status: 'ok', stepCount: this._stepCount, error: null };
      }
    }
  }

  /** Step over: advance until source line changes at `depth <= startDepth`, breakpoint, halt, or error. */
  stepOver(): StepResult {
    this.pauseRequested = false;
    if (this._state === 'halted') return { status: 'halted', stepCount: this._stepCount, error: null };
    if (this._state === 'error') return { status: 'error', stepCount: this._stepCount, error: this._error };

    const start = this.currentLocation();
    const startDepth = start ? start.depth : this.frames.length;
    let prev = start;

    while (true) {
      const res = this.step();
      if (res.status === 'halted' || res.status === 'error') return res;
      if (this.pauseRequested) {
        this.pauseRequested = false;
        return { status: 'paused', stepCount: this._stepCount, error: null };
      }
      const cur = this.currentLocation();
      if (!cur || !start) return res;
      if (cur.file === '<bootstrap>') {
        prev = cur;
        continue;
      }
      if (
        this.hasBreakpoint(cur.file, cur.line) &&
        (!prev || cur.file !== prev.file || cur.line !== prev.line || cur.depth !== prev.depth)
      ) {
        return { status: 'breakpoint', stepCount: this._stepCount, error: null };
      }
      if (cur.depth < startDepth) {
        return { status: 'ok', stepCount: this._stepCount, error: null };
      }
      if (cur.depth === startDepth && (cur.file !== start.file || cur.line !== start.line)) {
        return { status: 'ok', stepCount: this._stepCount, error: null };
      }
      prev = cur;
    }
  }

  /** Step out: run until call stack depth drops below current depth, breakpoint, halt, or error. */
  stepOut(): StepResult {
    this.pauseRequested = false;
    if (this._state === 'halted') return { status: 'halted', stepCount: this._stepCount, error: null };
    if (this._state === 'error') return { status: 'error', stepCount: this._stepCount, error: this._error };

    const startDepth = this.frames.length;
    let prev = this.currentLocation();

    while (true) {
      const res = this.step();
      if (res.status === 'halted' || res.status === 'error') return res;
      if (this.pauseRequested) {
        this.pauseRequested = false;
        return { status: 'paused', stepCount: this._stepCount, error: null };
      }
      const cur = this.currentLocation();
      if (!cur) return res;
      if (cur.depth < startDepth && cur.file !== '<bootstrap>') {
        return { status: 'ok', stepCount: this._stepCount, error: null };
      }
      if (
        this.hasBreakpoint(cur.file, cur.line) &&
        (!prev || cur.file !== prev.file || cur.line !== prev.line || cur.depth !== prev.depth)
      ) {
        return { status: 'breakpoint', stepCount: this._stepCount, error: null };
      }
      prev = cur;
    }
  }

  /**
   * Deterministic time-travel: position the VM at exact `targetStep`.
   * Rewinds via the nearest saved checkpoint (or step 0) when `targetStep < stepCount`.
   */
  runToStep(targetStep: number): VMSnapshot {
    const goal = Math.max(0, Math.floor(targetStep));
    if (goal < this._stepCount) {
      const cp = this.findNearestCheckpoint(goal);
      if (cp) {
        this.restoreCheckpoint(cp);
      } else {
        const savedCheckpoints = new Map(this.checkpoints);
        this.reset();
        this.checkpoints = savedCheckpoints;
      }
    }
    while (this._stepCount < goal && this._state !== 'halted' && this._state !== 'error') {
      this.step();
    }
    return this.snapshot();
  }

  // ---- Snapshot inspection (JSON-serializable) ----

  snapshot(): VMSnapshot {
    const topFrame = this.frames[this.frames.length - 1];
    const topChunk = topFrame ? this.program.chunks[topFrame.chunkId] : undefined;
    const topPc = topFrame ? topFrame.pc : 0;
    const topSpan =
      topChunk && topChunk.spans.length > 0
        ? (topChunk.spans[Math.min(topPc, topChunk.spans.length - 1)] ?? topChunk.span)
        : DUMMY_SPAN;

    const frameSnaps: FrameSnapshot[] = this.frames.map((f, index) => {
      const c = this.program.chunks[f.chunkId]!;
      const isTop = index === this.frames.length - 1;
      const effPc = isTop ? f.pc : Math.max(0, f.pc - 1);
      const sp =
        c.spans.length > 0
          ? (c.spans[Math.min(effPc, c.spans.length - 1)] ?? c.span)
          : c.span;
      const locals = f.locals.map((val, slot) => {
        const name = c.localNames[slot] ?? `$${slot}`;
        const displayVal = val.kind === 'cell' ? val.value : val;
        return { slot, name, value: renderValue(displayVal) };
      });
      const upvalues = f.closure.upvalues.map((val, uIdx) => {
        const desc = c.upvalues[uIdx];
        const name = desc?.name ?? `^${uIdx}`;
        const displayVal = val.kind === 'cell' ? val.value : val;
        return { index: uIdx, name, value: renderValue(displayVal) };
      });
      return {
        index,
        chunkId: f.chunkId,
        fn: c.name,
        file: c.file,
        pc: effPc,
        span: sp,
        line: sp.line,
        stackBase: f.stackBase,
        handlerId: f.handlerId,
        locals,
        upvalues,
      };
    });

    const stackSnap = this.stack.map((v) => renderValue(v));

    const handlerSnaps: HandlerSnapshot[] = this.handlers.map((h) => ({
      id: h.id,
      effects: [...h.effects],
      ops: [...h.ops],
      frameIndex: h.frameIndex,
      stackDepth: h.stackBase,
      hasReturnClause: h.returnClause !== null,
      file: h.file,
      span: h.span,
    }));

    const heap = this.collectLiveHeap();

    return {
      state: this._state,
      stepCount: this._stepCount,
      pc: topPc,
      chunkId: topFrame ? topFrame.chunkId : -1,
      fn: topChunk ? topChunk.name : '',
      file: topChunk ? topChunk.file : this.program.entryFile,
      span: topSpan,
      line: topSpan.line,
      frames: frameSnaps,
      stack: stackSnap,
      handlers: handlerSnaps,
      heap,
      stdout: this.stdoutBuf,
      stats: this.stats,
      error: this._error,
      result: this._result ? renderValue(this._result) : null,
    };
  }

  private collectLiveHeap(maxObjects = 256): HeapObjectSnapshot[] {
    const seen = new Map<number, Value>();
    const queue: Value[] = [];
    const enqueue = (v: Value | undefined) => {
      if (!v) return;
      const id = heapIdOf(v);
      if (id === undefined || id === 0 || seen.has(id)) return;
      if (seen.size >= maxObjects) return;
      seen.set(id, v);
      queue.push(v);
    };

    for (const v of this.stack) enqueue(v);
    for (const f of this.frames) {
      enqueue(f.closure);
      for (const l of f.locals) enqueue(l);
    }
    for (const h of this.handlers) {
      for (const cl of h.clauses.values()) enqueue(cl);
      if (h.returnClause) enqueue(h.returnClause);
    }
    for (const g of this.globals) enqueue(g);
    if (this._result) enqueue(this._result);

    while (queue.length > 0 && seen.size < maxObjects) {
      const cur = queue.shift()!;
      switch (cur.kind) {
        case 'list':
          for (let i = 0; i < cur.len; i++) enqueue(listAt(cur, i));
          break;
        case 'tuple':
          for (const el of cur.elements) enqueue(el);
          break;
        case 'record':
          for (const k of cur.fieldOrder) enqueue(cur.fields[k]);
          break;
        case 'adt':
          for (const f of cur.fields) enqueue(f);
          break;
        case 'map':
          for (const e of cur.entries) {
            enqueue(e.key);
            enqueue(e.value);
          }
          break;
        case 'closure':
          for (const u of cur.upvalues) enqueue(u);
          break;
        case 'cell':
          enqueue(cur.value);
          break;
        case 'continuation':
          for (const sv of cur.stack) enqueue(sv);
          for (const cf of cur.frames) {
            enqueue(cf.closure);
            for (const lv of cf.locals) enqueue(lv);
          }
          break;
        case 'module':
          for (const v of Object.values(cur.exports)) enqueue(v);
          break;
        default:
          break;
      }
    }

    const out: HeapObjectSnapshot[] = [];
    const sortedIds = [...seen.keys()].sort((a, b) => a - b);
    for (const id of sortedIds) {
      const v = seen.get(id)!;
      const base: HeapObjectSnapshot = {
        id,
        kind: v.kind,
        size: heapSizeOf(v),
        preview: renderValue(v, 100).text,
      };
      if (v.kind === 'list') {
        const cap = Math.min(v.len, 32);
        const elems: RenderedValue[] = [];
        for (let i = 0; i < cap; i++) elems.push(renderValue(listAt(v, i), 60));
        base.elements = elems;
      } else if (v.kind === 'tuple') {
        base.elements = v.elements.slice(0, 32).map((e) => renderValue(e, 60));
      } else if (v.kind === 'record') {
        base.fields = v.fieldOrder.map((k) => ({ key: k, value: renderValue(v.fields[k]!, 60) }));
      } else if (v.kind === 'adt') {
        base.elements = v.fields.map((f) => renderValue(f, 60));
      } else if (v.kind === 'map') {
        base.fields = v.entries.slice(0, 32).map((e) => ({
          key: renderValue(e.key, 40).text,
          value: renderValue(e.value, 60),
        }));
      } else if (v.kind === 'cell') {
        base.fields = [{ key: 'value', value: renderValue(v.value, 60) }];
      } else if (v.kind === 'continuation') {
        base.continuation = {
          effect: v.effect,
          op: v.op,
          frameCount: v.frames.length,
          stackSize: v.stack.length,
          frames: v.frames.map((cf) => {
            const c = this.program.chunks[cf.chunkId]!;
            const effPc = Math.max(0, Math.min(cf.pc, c.spans.length - 1));
            const line = c.lines[effPc] ?? c.span.line;
            return { fn: c.name, file: c.file, pc: cf.pc, line };
          }),
          handlers: v.handlers.map((ch) => ({
            effects: [...ch.effects],
            ops: [...ch.ops],
            relFrameIndex: ch.relFrameIndex,
          })),
        };
      }
      out.push(base);
    }
    return out;
  }

  // ---- Opcode execution ----

  private execOp(
    op: Op,
    a: number,
    b: number,
    chunk: Chunk,
    frame: CallFrame,
    instrPc: number,
  ): void {
    switch (op) {
      // ---- Stack & Constants ----
      case Op.CONST: {
        const c = chunk.constants[a];
        if (!c) throw new VMTrap('InvalidOperation', `missing constant #${a}`);
        if (c.kind === 'int') this.stack.push(makeInt(c.value));
        else if (c.kind === 'float') this.stack.push(makeFloat(c.value));
        else if (c.kind === 'string') this.stack.push(this.makeString(c.value));
        else throw new VMTrap('InvalidOperation', `CONST cannot load constant kind ${c.kind}`);
        return;
      }
      case Op.UNIT:
        this.stack.push(UNIT_VAL);
        return;
      case Op.TRUE:
        this.stack.push(TRUE_VAL);
        return;
      case Op.FALSE:
        this.stack.push(FALSE_VAL);
        return;
      case Op.POP:
        this.pop();
        return;
      case Op.DUP:
        this.stack.push(this.peek(0));
        return;
      case Op.SWAP: {
        const n = this.stack.length;
        if (n < 2) throw new VMTrap('InvalidOperation', 'stack underflow on SWAP');
        const tmp = this.stack[n - 1]!;
        this.stack[n - 1] = this.stack[n - 2]!;
        this.stack[n - 2] = tmp;
        return;
      }

      // ---- Variables ----
      case Op.GET_LOCAL:
        this.stack.push(frame.locals[a] ?? UNIT_VAL);
        return;
      case Op.SET_LOCAL:
        frame.locals[a] = this.pop();
        return;
      case Op.MAKE_CELL: {
        const init = this.pop();
        frame.locals[a] = this.makeCell(init);
        return;
      }
      case Op.GET_CELL: {
        const cell = frame.locals[a];
        if (!cell || cell.kind !== 'cell') {
          throw new VMTrap('InvalidOperation', `local $${a} is not a Cell`);
        }
        this.stack.push(cell.value);
        return;
      }
      case Op.SET_CELL: {
        const val = this.pop();
        const cell = frame.locals[a];
        if (!cell || cell.kind !== 'cell') {
          throw new VMTrap('InvalidOperation', `local $${a} is not a Cell`);
        }
        cell.value = val;
        return;
      }
      case Op.GET_UPVALUE:
        this.stack.push(frame.closure.upvalues[a] ?? UNIT_VAL);
        return;
      case Op.GET_UPVALUE_CELL: {
        const cell = frame.closure.upvalues[a];
        if (!cell || cell.kind !== 'cell') {
          throw new VMTrap('InvalidOperation', `upvalue ^${a} is not a Cell`);
        }
        this.stack.push(cell.value);
        return;
      }
      case Op.SET_UPVALUE_CELL: {
        const val = this.pop();
        const cell = frame.closure.upvalues[a];
        if (!cell || cell.kind !== 'cell') {
          throw new VMTrap('InvalidOperation', `upvalue ^${a} is not a Cell`);
        }
        cell.value = val;
        return;
      }
      case Op.GET_GLOBAL:
        this.stack.push(this.globals[a] ?? UNIT_VAL);
        return;
      case Op.SET_GLOBAL:
        this.globals[a] = this.pop();
        return;

      // ---- Arithmetic, Logic, Comparison ----
      case Op.ADD: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'int' && rhs.kind === 'int') {
          this.stack.push(makeInt(lhs.value + rhs.value));
        } else if (lhs.kind === 'float' && rhs.kind === 'float') {
          this.stack.push(makeFloat(lhs.value + rhs.value));
        } else {
          throw new VMTrap('TypeError', `cannot add ${lhs.kind} and ${rhs.kind}`);
        }
        return;
      }
      case Op.SUB: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'int' && rhs.kind === 'int') {
          this.stack.push(makeInt(lhs.value - rhs.value));
        } else if (lhs.kind === 'float' && rhs.kind === 'float') {
          this.stack.push(makeFloat(lhs.value - rhs.value));
        } else {
          throw new VMTrap('TypeError', `cannot subtract ${rhs.kind} from ${lhs.kind}`);
        }
        return;
      }
      case Op.MUL: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'int' && rhs.kind === 'int') {
          this.stack.push(makeInt(lhs.value * rhs.value));
        } else if (lhs.kind === 'float' && rhs.kind === 'float') {
          this.stack.push(makeFloat(lhs.value * rhs.value));
        } else {
          throw new VMTrap('TypeError', `cannot multiply ${lhs.kind} and ${rhs.kind}`);
        }
        return;
      }
      case Op.DIV: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'int' && rhs.kind === 'int') {
          if (rhs.value === 0) throw new VMTrap('DivisionByZero', 'integer division by zero');
          this.stack.push(makeInt(Math.trunc(lhs.value / rhs.value)));
        } else if (lhs.kind === 'float' && rhs.kind === 'float') {
          if (rhs.value === 0) throw new VMTrap('DivisionByZero', 'floating-point division by zero');
          this.stack.push(makeFloat(lhs.value / rhs.value));
        } else {
          throw new VMTrap('TypeError', `cannot divide ${lhs.kind} by ${rhs.kind}`);
        }
        return;
      }
      case Op.MOD: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'int' && rhs.kind === 'int') {
          if (rhs.value === 0) throw new VMTrap('DivisionByZero', 'integer modulo by zero');
          this.stack.push(makeInt(lhs.value % rhs.value));
        } else if (lhs.kind === 'float' && rhs.kind === 'float') {
          if (rhs.value === 0) throw new VMTrap('DivisionByZero', 'floating-point modulo by zero');
          this.stack.push(makeFloat(lhs.value % rhs.value));
        } else {
          throw new VMTrap('TypeError', `cannot compute modulo of ${lhs.kind} and ${rhs.kind}`);
        }
        return;
      }
      case Op.NEG: {
        const v = this.pop();
        if (v.kind === 'int') this.stack.push(makeInt(-v.value));
        else if (v.kind === 'float') this.stack.push(makeFloat(-v.value));
        else throw new VMTrap('TypeError', `cannot negate ${v.kind}`);
        return;
      }
      case Op.NOT: {
        const v = this.pop();
        if (v.kind !== 'bool') throw new VMTrap('TypeError', `expected Bool for !, got ${v.kind}`);
        this.stack.push(makeBool(!v.value));
        return;
      }
      case Op.CONCAT: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind === 'string' && rhs.kind === 'string') {
          const estUnits = stringHeapCost(lhs.value) + stringHeapCost(rhs.value);
          if (estUnits > this.remainingHeapUnits() + 4) {
            throw new VMTrap('HeapLimit', `string concatenation exceeds heap limit`);
          }
          this.stack.push(this.makeString(lhs.value + rhs.value));
        } else if (lhs.kind === 'list' && rhs.kind === 'list') {
          if (lhs.len === 0) {
            this.stack.push(rhs);
          } else if (rhs.len === 0) {
            this.stack.push(lhs);
          } else {
            const total = lhs.len + rhs.len;
            if (2 + total > this.remainingHeapUnits() + 4) {
              throw new VMTrap('HeapLimit', `list concatenation exceeds heap limit`);
            }
            const out: Value[] = new Array<Value>(total);
            for (let i = 0; i < lhs.len; i++) out[i] = listAt(lhs, i);
            for (let i = 0; i < rhs.len; i++) out[lhs.len + i] = listAt(rhs, i);
            this.stack.push(this.makeList(out));
          }
        } else {
          throw new VMTrap('TypeError', `cannot concatenate ${lhs.kind} and ${rhs.kind}`);
        }
        return;
      }
      case Op.EQ: {
        const rhs = this.pop();
        const lhs = this.pop();
        this.stack.push(makeBool(deepEqual(lhs, rhs, Math.max(10_000, this.maxSteps - this._stepCount + 1000))));
        return;
      }
      case Op.NEQ: {
        const rhs = this.pop();
        const lhs = this.pop();
        this.stack.push(makeBool(!deepEqual(lhs, rhs, Math.max(10_000, this.maxSteps - this._stepCount + 1000))));
        return;
      }
      case Op.LT:
      case Op.LE:
      case Op.GT:
      case Op.GE: {
        const rhs = this.pop();
        const lhs = this.pop();
        if (lhs.kind !== rhs.kind || (lhs.kind !== 'int' && lhs.kind !== 'float' && lhs.kind !== 'string')) {
          throw new VMTrap('TypeError', `cannot order ${lhs.kind} and ${rhs.kind}`);
        }
        let cmp: boolean;
        if (lhs.kind === 'float' && (Number.isNaN(lhs.value) || Number.isNaN((rhs as { value: number }).value))) {
          cmp = false;
        } else {
          const c = compareValues(lhs, rhs);
          cmp = op === Op.LT ? c < 0 : op === Op.LE ? c <= 0 : op === Op.GT ? c > 0 : c >= 0;
        }
        this.stack.push(makeBool(cmp));
        return;
      }

      // ---- String interpolation ----
      case Op.TO_STRING: {
        const v = this.pop();
        if (v.kind === 'string') {
          this.stack.push(v);
        } else {
          const maxChars = Math.max(1024, this.remainingHeapUnits() * 8);
          this.stack.push(this.makeString(showValue(v, false, maxChars)));
        }
        return;
      }
      case Op.STR_CONCAT: {
        const parts: string[] = new Array<string>(a);
        let totalChars = 0;
        const maxChars = Math.max(1024, this.remainingHeapUnits() * 8);
        for (let i = a - 1; i >= 0; i--) {
          const v = this.pop();
          if (v.kind !== 'string') {
            throw new VMTrap('TypeError', `STR_CONCAT expected String, got ${v.kind}`);
          }
          totalChars += v.value.length;
          if (totalChars > maxChars) {
            throw new VMTrap('HeapLimit', `interpolated string exceeds heap limit`);
          }
          parts[i] = v.value;
        }
        this.stack.push(this.makeString(parts.join('')));
        return;
      }

      // ---- Control Flow ----
      case Op.JUMP:
        frame.pc = a;
        return;
      case Op.JUMP_IF_FALSE: {
        const cond = this.pop();
        if (cond.kind !== 'bool') {
          throw new VMTrap('TypeError', `condition must be Bool, got ${cond.kind}`);
        }
        if (!cond.value) frame.pc = a;
        return;
      }
      case Op.JUMP_IF_TRUE: {
        const cond = this.pop();
        if (cond.kind !== 'bool') {
          throw new VMTrap('TypeError', `condition must be Bool, got ${cond.kind}`);
        }
        if (cond.value) frame.pc = a;
        return;
      }

      // ---- Data Structures ----
      case Op.MAKE_LIST: {
        const elems = this.popN(a);
        this.stack.push(this.makeList(elems));
        return;
      }
      case Op.MAKE_TUPLE: {
        const elems = this.popN(a);
        this.stack.push(this.makeTuple(elems));
        return;
      }
      case Op.MAKE_RECORD: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'recordDesc') {
          throw new VMTrap('InvalidOperation', `invalid recordDesc constant #${a}`);
        }
        const vals = this.popN(desc.fields.length);
        const fields: Record<string, Value> = Object.create(null) as Record<string, Value>;
        for (let i = 0; i < desc.fields.length; i++) {
          fields[desc.fields[i]!] = vals[i]!;
        }
        this.stack.push(this.makeRecord(desc.typeName, desc.fields, fields));
        return;
      }
      case Op.UPDATE_RECORD: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'fields') {
          throw new VMTrap('InvalidOperation', `invalid fields constant #${a}`);
        }
        const vals = this.popN(desc.fields.length);
        const base = this.pop();
        if (base.kind !== 'record') {
          throw new VMTrap('TypeError', `record update requires a Record, got ${base.kind}`);
        }
        const nextFields: Record<string, Value> = Object.create(null) as Record<string, Value>;
        for (const fname of base.fieldOrder) {
          nextFields[fname] = base.fields[fname]!;
        }
        for (let i = 0; i < desc.fields.length; i++) {
          const fname = desc.fields[i]!;
          if (!(fname in nextFields)) {
            throw new VMTrap('TypeError', `record ${base.typeName} has no field '${fname}'`);
          }
          nextFields[fname] = vals[i]!;
        }
        this.stack.push(this.makeRecord(base.typeName, base.fieldOrder, nextFields));
        return;
      }
      case Op.MAKE_ADT: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'adtDesc') {
          throw new VMTrap('InvalidOperation', `invalid adtDesc constant #${a}`);
        }
        const fields = this.popN(b);
        this.stack.push(this.makeAdt(desc.typeName, desc.tag, fields));
        return;
      }
      case Op.MAKE_CTOR: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'ctor') {
          throw new VMTrap('InvalidOperation', `invalid ctor constant #${a}`);
        }
        if (desc.arity === 0) {
          this.stack.push(this.makeAdt(desc.typeName, desc.tag, []));
        } else {
          this.stack.push({
            kind: 'ctor',
            typeName: desc.typeName,
            tag: desc.tag,
            arity: desc.arity,
          });
        }
        return;
      }
      case Op.MAKE_MODULE: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'moduleDesc') {
          throw new VMTrap('InvalidOperation', `invalid moduleDesc constant #${a}`);
        }
        const exports: Record<string, Value> = Object.create(null) as Record<string, Value>;
        for (const exp of desc.exports) {
          exports[exp.name] = this.globals[exp.globalIdx] ?? UNIT_VAL;
        }
        this.stack.push(this.makeModule(desc.name, exports));
        return;
      }
      case Op.GET_FIELD: {
        const nameConst = chunk.constants[a];
        if (!nameConst || nameConst.kind !== 'string') {
          throw new VMTrap('InvalidOperation', `invalid field name constant #${a}`);
        }
        const fname = nameConst.value;
        const target = this.pop();
        if (target.kind === 'record') {
          const val = target.fields[fname];
          if (val === undefined) {
            throw new VMTrap('TypeError', `record ${target.typeName} has no field '${fname}'`);
          }
          this.stack.push(val);
        } else if (target.kind === 'module') {
          const val = target.exports[fname];
          if (val === undefined) {
            throw new VMTrap('TypeError', `module '${target.name}' has no export '${fname}'`);
          }
          this.stack.push(val);
        } else {
          throw new VMTrap('TypeError', `cannot access field '${fname}' on ${target.kind}`);
        }
        return;
      }
      case Op.LIST_LEN: {
        const list = this.pop();
        if (list.kind !== 'list') {
          throw new VMTrap('TypeError', `expected List, got ${list.kind}`);
        }
        this.stack.push(makeInt(list.len));
        return;
      }
      case Op.LIST_GET: {
        const idxVal = this.pop();
        const list = this.pop();
        if (list.kind !== 'list') throw new VMTrap('TypeError', `expected List, got ${list.kind}`);
        if (idxVal.kind !== 'int') throw new VMTrap('TypeError', `list index must be Int, got ${idxVal.kind}`);
        if (idxVal.value < 0 || idxVal.value >= list.len) {
          throw new VMTrap(
            'IndexOutOfBounds',
            `list index ${idxVal.value} out of bounds for list of length ${list.len}`,
          );
        }
        this.stack.push(listAt(list, idxVal.value));
        return;
      }
      case Op.LIST_SLICE: {
        const startVal = this.pop();
        const list = this.pop();
        if (list.kind !== 'list') throw new VMTrap('TypeError', `expected List, got ${list.kind}`);
        if (startVal.kind !== 'int') throw new VMTrap('TypeError', `slice start must be Int, got ${startVal.kind}`);
        const s = Math.max(0, Math.min(startVal.value, list.len));
        this.stack.push(this.makeListView(list.buf, list.start + s, list.len - s, 2));
        return;
      }
      case Op.TUPLE_GET: {
        const tup = this.pop();
        if (tup.kind !== 'tuple') throw new VMTrap('TypeError', `expected Tuple, got ${tup.kind}`);
        if (a < 0 || a >= tup.elements.length) {
          throw new VMTrap('IndexOutOfBounds', `tuple index ${a} out of bounds`);
        }
        this.stack.push(tup.elements[a]!);
        return;
      }
      case Op.ADT_GET: {
        const adt = this.pop();
        if (adt.kind !== 'adt') throw new VMTrap('TypeError', `expected ADT, got ${adt.kind}`);
        if (a < 0 || a >= adt.fields.length) {
          throw new VMTrap('IndexOutOfBounds', `ADT field index ${a} out of bounds`);
        }
        this.stack.push(adt.fields[a]!);
        return;
      }

      // ---- Pattern Matching Tests ----
      case Op.IS_ADT: {
        const pat = chunk.constants[a];
        if (!pat || pat.kind !== 'adtPattern') {
          throw new VMTrap('InvalidOperation', `invalid adtPattern constant #${a}`);
        }
        const v = this.pop();
        const matches =
          v.kind === 'adt' &&
          v.tag === pat.tag &&
          v.fields.length === b &&
          (pat.typeName === null || v.typeName === pat.typeName);
        this.stack.push(makeBool(matches));
        return;
      }
      case Op.IS_RECORD: {
        const nameConst = chunk.constants[a];
        if (!nameConst || nameConst.kind !== 'string') {
          throw new VMTrap('InvalidOperation', `invalid record type name constant #${a}`);
        }
        const v = this.pop();
        this.stack.push(makeBool(v.kind === 'record' && v.typeName === nameConst.value));
        return;
      }
      case Op.IS_LIST_LEN: {
        const v = this.pop();
        const ok = v.kind === 'list' && (b === 1 ? v.len === a : v.len >= a);
        this.stack.push(makeBool(ok));
        return;
      }
      case Op.IS_TUPLE: {
        const v = this.pop();
        this.stack.push(makeBool(v.kind === 'tuple' && v.elements.length === a));
        return;
      }
      case Op.MATCH_FAIL:
        throw new VMTrap('MatchFailure', 'non-exhaustive pattern match failed at runtime');

      // ---- Functions & Closures ----
      case Op.MAKE_CLOSURE: {
        const target = this.program.chunks[a];
        if (!target) throw new VMTrap('InvalidOperation', `invalid chunk id ${a}`);
        const upvalues: Value[] = new Array<Value>(target.upvalues.length);
        for (let i = 0; i < target.upvalues.length; i++) {
          const desc = target.upvalues[i]!;
          upvalues[i] = desc.isLocal
            ? (frame.locals[desc.index] ?? UNIT_VAL)
            : (frame.closure.upvalues[desc.index] ?? UNIT_VAL);
        }
        this.stack.push(this.makeClosure(target.id, target.name, target.arity, upvalues));
        return;
      }
      case Op.CALL: {
        const args = this.popN(a);
        const callee = this.pop();
        this.invokeValue(callee, args, false, chunk, instrPc);
        return;
      }
      case Op.TAIL_CALL: {
        const args = this.popN(a);
        const callee = this.pop();
        this.invokeValue(callee, args, true, chunk, instrPc);
        return;
      }
      case Op.RETURN: {
        const retVal = this.pop();
        const popped = this.frames.pop()!;
        this.stack.length = popped.stackBase;

        if (popped.handlerId !== null) {
          const topHandler = this.handlers.pop();
          if (!topHandler || topHandler.id !== popped.handlerId) {
            throw new VMTrap('InvalidOperation', 'handler stack mismatch on return');
          }
          if (topHandler.returnClause !== null) {
            this.pushClosureFrame(topHandler.returnClause, [retVal], popped.stackBase, null);
            return;
          }
        }

        if (this.frames.length === 0) {
          this._result = retVal;
          this._state = 'halted';
        } else {
          this.stack.push(retVal);
        }
        return;
      }

      // ---- Algebraic Effects ----
      case Op.PUSH_HANDLER: {
        const desc = chunk.constants[a];
        if (!desc || desc.kind !== 'handlerDesc') {
          throw new VMTrap('InvalidOperation', `invalid handlerDesc constant #${a}`);
        }
        const retVal = this.pop();
        let returnClause: ClosureVal | null = null;
        if (desc.hasReturn) {
          if (retVal.kind !== 'closure') {
            throw new VMTrap('TypeError', 'handler return clause must be a function');
          }
          returnClause = retVal;
        }
        const clauseCount = desc.ops.length;
        const clauseVals = this.popN(clauseCount);
        const bodyClosure = this.pop();
        if (bodyClosure.kind !== 'closure') {
          throw new VMTrap('TypeError', 'handle body must be a closure');
        }

        const clauses = new Map<string, ClosureVal>();
        const effectSet = new Set<string>();
        const opKeys: string[] = [];
        for (let i = 0; i < clauseCount; i++) {
          const cv = clauseVals[i]!;
          if (cv.kind !== 'closure') {
            throw new VMTrap('TypeError', 'handler clause must be a function');
          }
          const opInfo = desc.ops[i]!;
          const key = `${opInfo.effect}.${opInfo.op}`;
          clauses.set(key, cv);
          effectSet.add(opInfo.effect);
          opKeys.push(key);
        }

        const stackBase = this.stack.length;
        const frameIndex = this.frames.length;
        const handlerId = this.nextHandlerId++;
        const sp = chunk.spans[instrPc] ?? chunk.span;

        this.handlers.push({
          id: handlerId,
          clauses,
          returnClause,
          frameIndex,
          stackBase,
          effects: [...effectSet],
          ops: opKeys,
          file: chunk.file,
          span: sp,
        });

        this.pushClosureFrame(bodyClosure, [], stackBase, handlerId);
        return;
      }

      case Op.PERFORM: {
        const effConst = chunk.constants[a];
        if (!effConst || effConst.kind !== 'effectOp') {
          throw new VMTrap('InvalidOperation', `invalid effectOp constant #${a}`);
        }
        const args = this.popN(b);
        this.performEffect(effConst.effect, effConst.op, args, chunk, instrPc);
        return;
      }
    }
  }

  private invokeValue(
    callee: Value,
    args: Value[],
    isTail: boolean,
    callerChunk: Chunk,
    callerPc: number,
  ): void {
    switch (callee.kind) {
      case 'closure': {
        if (callee.arity !== args.length) {
          throw new VMTrap(
            'TypeError',
            `function '${callee.name}' expects ${callee.arity} argument(s), got ${args.length}`,
          );
        }
        const curFrame = this.frames[this.frames.length - 1];
        const canReuseFrame =
          isTail &&
          curFrame !== undefined &&
          curFrame.handlerId === null &&
          (this.handlers.length === 0 ||
            this.handlers[this.handlers.length - 1]!.frameIndex < this.frames.length - 1);

        if (canReuseFrame) {
          const targetChunk = this.program.chunks[callee.chunkId]!;
          const locals = new Array<Value>(targetChunk.localCount).fill(UNIT_VAL);
          for (let i = 0; i < args.length; i++) locals[i] = args[i]!;
          curFrame.chunkId = callee.chunkId;
          curFrame.closure = callee;
          curFrame.pc = 0;
          curFrame.locals = locals;
          this.stack.length = curFrame.stackBase;
        } else {
          this.pushClosureFrame(callee, args, this.stack.length, null);
        }
        return;
      }

      case 'native': {
        const impl = getNativeImpl(callee.name);
        if (!impl) {
          throw new VMTrap('InvalidOperation', `unknown native function '${callee.name}'`);
        }
        const res = impl(args, this);
        this.stack.push(res);
        return;
      }

      case 'ctor': {
        if (callee.arity !== args.length) {
          throw new VMTrap(
            'TypeError',
            `constructor '${callee.tag}' expects ${callee.arity} argument(s), got ${args.length}`,
          );
        }
        this.stack.push(this.makeAdt(callee.typeName, callee.tag, args));
        return;
      }

      case 'continuation': {
        if (args.length > 1) {
          throw new VMTrap(
            'TypeError',
            `continuation resume expects 1 argument, got ${args.length}`,
          );
        }
        const resumeVal = args.length === 1 ? args[0]! : UNIT_VAL;
        this.resumeContinuation(callee, resumeVal, callerChunk, callerPc);
        return;
      }

      default:
        throw new VMTrap('TypeError', `cannot call value of type ${callee.kind}`);
    }
  }

  private pushClosureFrame(
    closure: ClosureVal,
    args: Value[],
    stackBase: number,
    handlerId: number | null,
  ): void {
    if (this.frames.length >= this.maxDepth) {
      throw new VMTrap('DepthLimit', `call stack depth limit exceeded (${this.maxDepth})`);
    }
    const targetChunk = this.program.chunks[closure.chunkId];
    if (!targetChunk) {
      throw new VMTrap('InvalidOperation', `invalid chunk id ${closure.chunkId}`);
    }
    const locals = new Array<Value>(targetChunk.localCount).fill(UNIT_VAL);
    for (let i = 0; i < args.length; i++) {
      locals[i] = args[i]!;
    }
    this.frames.push({
      chunkId: closure.chunkId,
      closure,
      pc: 0,
      locals,
      stackBase,
      handlerId,
    });
    if (this.frames.length > this.maxObservedDepth) {
      this.maxObservedDepth = this.frames.length;
    }
  }

  private performEffect(
    effect: string,
    op: string,
    args: Value[],
    chunk: Chunk,
    instrPc: number,
  ): void {
    const key = `${effect}.${op}`;
    const searched: number[] = [];
    let foundIdx = -1;

    for (let i = this.handlers.length - 1; i >= 0; i--) {
      const h = this.handlers[i]!;
      searched.push(h.id);
      if (h.clauses.has(key)) {
        foundIdx = i;
        break;
      }
    }

    const sp = chunk.spans[instrPc] ?? chunk.span;

    if (foundIdx >= 0) {
      const h = this.handlers[foundIdx]!;
      const clause = h.clauses.get(key)!;

      // Capture delimited stack segment + nested handlers (including h for deep handler semantics)
      const rawHandlers = this.handlers.slice(foundIdx);
      const idToSlot = new Map<number, number>();
      const capturedHandlers: CapturedHandler[] = rawHandlers.map((eh, idx) => {
        idToSlot.set(eh.id, idx);
        return {
          clauses: eh.clauses,
          returnClause: eh.returnClause,
          relFrameIndex: eh.frameIndex - h.frameIndex,
          relStackBase: eh.stackBase - h.stackBase,
          effects: eh.effects,
          ops: eh.ops,
          file: eh.file,
          span: eh.span,
        };
      });

      const rawFrames = this.frames.slice(h.frameIndex);
      const capturedFrames: CapturedFrame[] = rawFrames.map((f) => ({
        chunkId: f.chunkId,
        closure: f.closure,
        pc: f.pc,
        locals: f.locals.slice(),
        relStackBase: f.stackBase - h.stackBase,
        handlerSlot: f.handlerId !== null ? (idToSlot.get(f.handlerId) ?? -1) : -1,
      }));

      const capturedStack = this.stack.slice(h.stackBase);
      const cont = this.makeContinuation(effect, op, capturedFrames, capturedStack, capturedHandlers);

      // Unwind to handler delimiter
      this.frames.length = h.frameIndex;
      this.stack.length = h.stackBase;
      this.handlers.length = foundIdx;

      if (this.recordEffectEvents || this.trace?.onPerform) {
        const ev: PerformEvent = {
          kind: 'perform',
          step: this._stepCount,
          effect,
          op,
          args: args.map((v) => renderValue(v, 80)),
          searched,
          found: h.id,
          continuationId: cont.id,
          captured: {
            frames: capturedFrames.map((cf) => {
              const c = this.program.chunks[cf.chunkId]!;
              const epc = Math.max(0, Math.min(cf.pc - 1, c.spans.length - 1));
              return { fn: c.name, file: c.file, pc: cf.pc, line: c.lines[epc] ?? c.span.line };
            }),
            stackSlots: capturedStack.length,
            handlerIds: rawHandlers.map((eh) => eh.id),
          },
          file: chunk.file,
          span: sp,
        };
        this.emitEffectEvent(ev);
      }

      if (clause.arity !== args.length + 1) {
        throw new VMTrap(
          'TypeError',
          `handler clause for ${key} expects ${clause.arity - 1} argument(s), got ${args.length}`,
        );
      }
      this.pushClosureFrame(clause, [...args, cont], h.stackBase, null);
      return;
    }

    // Host sandbox handlers (outermost boundary)
    const handledByHost = this.tryHostEffect(effect, op, args, searched, chunk, sp);
    if (!handledByHost) {
      if (this.recordEffectEvents || this.trace?.onPerform) {
        this.emitEffectEvent({
          kind: 'perform',
          step: this._stepCount,
          effect,
          op,
          args: args.map((v) => renderValue(v, 80)),
          searched,
          found: null,
          file: chunk.file,
          span: sp,
        });
      }
      throw new VMTrap('UnhandledEffect', `unhandled effect ${key}`);
    }
  }

  private tryHostEffect(
    effect: string,
    op: string,
    args: Value[],
    searched: number[],
    chunk: Chunk,
    span: Span,
  ): boolean {
    const emitHost = () => {
      if (this.recordEffectEvents || this.trace?.onPerform) {
        this.emitEffectEvent({
          kind: 'perform',
          step: this._stepCount,
          effect,
          op,
          args: args.map((v) => renderValue(v, 80)),
          searched,
          found: 'host',
          file: chunk.file,
          span,
        });
      }
    };

    if (effect === 'Console' && op === 'print') {
      if (args.length !== 1) {
        throw new VMTrap('TypeError', `Console.print expects 1 argument, got ${args.length}`);
      }
      const arg = args[0]!;
      const text = arg.kind === 'string' ? arg.value : showValue(arg, false, Math.max(1024, this.remainingHeapUnits() * 8));
      // Charge a small heap cost for stdout accumulation so infinite print loops stay bounded too
      this.allocId(Math.max(1, Math.ceil(text.length / 32)));
      this.stdoutBuf += `${text}\n`;
      emitHost();
      this.stack.push(UNIT_VAL);
      return true;
    }

    if (effect === 'Console' && op === 'read') {
      if (args.length !== 0) {
        throw new VMTrap('TypeError', `Console.read expects 0 arguments, got ${args.length}`);
      }
      const line = this.stdinCursor < this.stdinLines.length ? this.stdinLines[this.stdinCursor++]! : '';
      emitHost();
      this.stack.push(this.makeString(line));
      return true;
    }

    if (effect === 'Random' && op === 'int') {
      if (args.length !== 2) {
        throw new VMTrap('TypeError', `Random.int expects 2 arguments, got ${args.length}`);
      }
      const lo = args[0]!;
      const hi = args[1]!;
      if (lo.kind !== 'int' || hi.kind !== 'int') {
        throw new VMTrap('TypeError', `Random.int expects (Int, Int), got (${lo.kind}, ${hi.kind})`);
      }
      const val = this.randIntInclusive(lo.value, hi.value);
      emitHost();
      this.stack.push(makeInt(val));
      return true;
    }

    if (effect === 'Clock' && op === 'now') {
      if (args.length !== 0) {
        throw new VMTrap('TypeError', `Clock.now expects 0 arguments, got ${args.length}`);
      }
      const now = this.clockValue;
      this.clockValue += this.clockStep;
      emitHost();
      this.stack.push(makeInt(now));
      return true;
    }

    if (effect === 'Fail' && op === 'fail') {
      if (args.length !== 1) {
        throw new VMTrap('TypeError', `Fail.fail expects 1 argument, got ${args.length}`);
      }
      const arg = args[0]!;
      const msg = arg.kind === 'string' ? arg.value : showValue(arg, false, 1024);
      emitHost();
      throw new VMTrap('Fail', msg);
    }

    return false;
  }

  private resumeContinuation(
    cont: ContVal,
    resumeVal: Value,
    callerChunk: Chunk,
    callerPc: number,
  ): void {
    const baseFrameIndex = this.frames.length;
    const baseStackLen = this.stack.length;

    if (baseFrameIndex + cont.frames.length > this.maxDepth) {
      throw new VMTrap(
        'DepthLimit',
        `call stack depth limit exceeded while resuming ${cont.effect}.${cont.op} (${this.maxDepth})`,
      );
    }

    // Charge heap cost for cloning the continuation segment on resumption
    this.allocId(Math.max(1, cont.frames.length * 2 + Math.ceil(cont.stack.length / 4)));

    const freshHandlerIds = cont.handlers.map(() => this.nextHandlerId++);

    for (const cf of cont.frames) {
      this.frames.push({
        chunkId: cf.chunkId,
        closure: cf.closure,
        pc: cf.pc,
        locals: cf.locals.slice(),
        stackBase: baseStackLen + cf.relStackBase,
        handlerId: cf.handlerSlot >= 0 ? freshHandlerIds[cf.handlerSlot]! : null,
      });
    }

    for (const v of cont.stack) {
      this.stack.push(v);
    }
    this.stack.push(resumeVal);

    for (let i = 0; i < cont.handlers.length; i++) {
      const ch = cont.handlers[i]!;
      this.handlers.push({
        id: freshHandlerIds[i]!,
        clauses: ch.clauses,
        returnClause: ch.returnClause,
        frameIndex: baseFrameIndex + ch.relFrameIndex,
        stackBase: baseStackLen + ch.relStackBase,
        effects: ch.effects,
        ops: ch.ops,
        file: ch.file,
        span: ch.span,
      });
    }

    if (this.frames.length > this.maxObservedDepth) {
      this.maxObservedDepth = this.frames.length;
    }

    if (this.recordEffectEvents || this.trace?.onResume) {
      const sp = callerChunk.spans[callerPc] ?? callerChunk.span;
      this.emitEffectEvent({
        kind: 'resume',
        step: this._stepCount,
        continuationId: cont.id,
        effect: cont.effect,
        op: cont.op,
        value: renderValue(resumeVal, 80),
        reinstalledFrames: cont.frames.length,
        reinstalledHandlers: cont.handlers.length,
        file: callerChunk.file,
        span: sp,
      });
    }
  }

  private emitEffectEvent(ev: EffectEvent): void {
    if (this.recordEffectEvents && this._effectEvents.length < this.maxEffectEvents) {
      this._effectEvents.push(ev);
    }
    if (ev.kind === 'perform' && this.trace?.onPerform) {
      this.trace.onPerform(ev);
    } else if (ev.kind === 'resume' && this.trace?.onResume) {
      this.trace.onResume(ev);
    }
  }

  // ---- Stack helpers ----

  private pop(): Value {
    if (this.stack.length === 0) {
      throw new VMTrap('InvalidOperation', 'operand stack underflow');
    }
    return this.stack.pop()!;
  }

  private peek(depthFromTop: number): Value {
    const idx = this.stack.length - 1 - depthFromTop;
    if (idx < 0) {
      throw new VMTrap('InvalidOperation', 'operand stack underflow on peek');
    }
    return this.stack[idx]!;
  }

  private popN(n: number): Value[] {
    if (n === 0) return [];
    const len = this.stack.length;
    if (len < n) {
      throw new VMTrap('InvalidOperation', `operand stack underflow (need ${n}, have ${len})`);
    }
    const out = this.stack.slice(len - n);
    this.stack.length = len - n;
    return out;
  }

  // ---- Error & stack trace construction ----

  private trap(kind: RuntimeErrorKind, message: string, faultingPc: number): void {
    const trace: StackFrameInfo[] = [];
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i]!;
      const c = this.program.chunks[f.chunkId]!;
      if (c.file === '<bootstrap>') continue;
      const pc = i === this.frames.length - 1 ? faultingPc : Math.max(0, f.pc - 1);
      const sp =
        c.spans.length > 0
          ? (c.spans[Math.min(pc, c.spans.length - 1)] ?? c.span)
          : c.span;
      trace.push({ fn: c.name, file: c.file, span: sp, pc });
    }
    const top = trace[0];
    const err: RuntimeError = {
      kind,
      code: RUNTIME_ERROR_CODES[kind],
      message,
      file: top ? top.file : this.program.entryFile,
      span: top ? top.span : DUMMY_SPAN,
      trace,
    };
    this._error = err;
    this._state = 'error';
    if (this.trace?.onError) {
      this.trace.onError(err);
    }
  }

  // ---- Breakpoints & Location ----

  private hasBreakpoint(file: string, line: number): boolean {
    const set = this.breakpoints.get(file);
    return set !== undefined && set.has(line);
  }

  private currentLocation(): { file: string; line: number; depth: number } | null {
    const f = this.frames[this.frames.length - 1];
    if (!f) return null;
    const c = this.program.chunks[f.chunkId];
    if (!c) return null;
    const line =
      c.lines.length > 0
        ? (c.lines[Math.min(f.pc, c.lines.length - 1)] ?? c.span.line)
        : c.span.line;
    return { file: c.file, line, depth: this.frames.length };
  }

  // ---- Deterministic Checkpoints (for fast step-back) ----

  private saveCheckpoint(): void {
    if (this.checkpoints.has(this._stepCount)) return;
    if (this.checkpoints.size >= this.maxCheckpoints) {
      // Evict oldest non-zero checkpoint
      const firstKey = this.checkpoints.keys().next().value;
      if (firstKey !== undefined) this.checkpoints.delete(firstKey);
    }
    this.checkpoints.set(this._stepCount, this.cloneStateForCheckpoint());
  }

  private findNearestCheckpoint(targetStep: number): VMCheckpoint | null {
    let best: VMCheckpoint | null = null;
    for (const [step, cp] of this.checkpoints.entries()) {
      if (step <= targetStep && (!best || step > best.stepCount)) {
        best = cp;
      }
    }
    return best;
  }

  private cloneValueGraph(
    root: Value,
    cellMap: Map<CellVal, CellVal>,
    memo: Map<Value, Value>,
  ): Value {
    if (
      root.kind === 'int' ||
      root.kind === 'float' ||
      root.kind === 'bool' ||
      root.kind === 'unit' ||
      root.kind === 'string' ||
      root.kind === 'native' ||
      root.kind === 'ctor'
    ) {
      return root;
    }
    if (root.kind === 'cell') {
      let copy = cellMap.get(root);
      if (!copy) {
        copy = { kind: 'cell', id: root.id, value: UNIT_VAL };
        cellMap.set(root, copy);
        copy.value = this.cloneValueGraph(root.value, cellMap, memo);
      }
      return copy;
    }
    const existing = memo.get(root);
    if (existing) return existing;

    switch (root.kind) {
      case 'list': {
        // Normalize slice so append-only push behavior matches deterministically after restore
        const elems = root.buf
          .slice(root.start, root.start + root.len)
          .map((e) => this.cloneValueGraph(e, cellMap, memo));
        const copy: ListVal = { kind: 'list', id: root.id, buf: elems, start: 0, len: elems.length };
        memo.set(root, copy);
        return copy;
      }
      case 'tuple': {
        const copy: TupleVal = {
          kind: 'tuple',
          id: root.id,
          elements: root.elements.map((e) => this.cloneValueGraph(e, cellMap, memo)),
        };
        memo.set(root, copy);
        return copy;
      }
      case 'record': {
        const fields: Record<string, Value> = Object.create(null) as Record<string, Value>;
        for (const k of root.fieldOrder) {
          fields[k] = this.cloneValueGraph(root.fields[k]!, cellMap, memo);
        }
        const copy: RecordVal = {
          kind: 'record',
          id: root.id,
          typeName: root.typeName,
          fieldOrder: root.fieldOrder,
          fields,
        };
        memo.set(root, copy);
        return copy;
      }
      case 'adt': {
        const copy: AdtVal = {
          kind: 'adt',
          id: root.id,
          typeName: root.typeName,
          tag: root.tag,
          fields: root.fields.map((f) => this.cloneValueGraph(f, cellMap, memo)),
        };
        memo.set(root, copy);
        return copy;
      }
      case 'map': {
        const copy: MapVal = {
          kind: 'map',
          id: root.id,
          entries: root.entries.map((e) => ({
            key: this.cloneValueGraph(e.key, cellMap, memo),
            value: this.cloneValueGraph(e.value, cellMap, memo),
          })),
        };
        memo.set(root, copy);
        return copy;
      }
      case 'closure': {
        const copy: ClosureVal = {
          kind: 'closure',
          id: root.id,
          chunkId: root.chunkId,
          name: root.name,
          arity: root.arity,
          upvalues: root.upvalues.map((u) => this.cloneValueGraph(u, cellMap, memo)),
        };
        memo.set(root, copy);
        return copy;
      }
      case 'module': {
        const exports: Record<string, Value> = Object.create(null) as Record<string, Value>;
        for (const [k, v] of Object.entries(root.exports)) {
          exports[k] = this.cloneValueGraph(v, cellMap, memo);
        }
        const copy: ModuleVal = { kind: 'module', id: root.id, name: root.name, exports };
        memo.set(root, copy);
        return copy;
      }
      case 'continuation': {
        const copy: ContVal = {
          kind: 'continuation',
          id: root.id,
          effect: root.effect,
          op: root.op,
          frames: root.frames.map((cf) => ({
            chunkId: cf.chunkId,
            closure: this.cloneValueGraph(cf.closure, cellMap, memo) as ClosureVal,
            pc: cf.pc,
            locals: cf.locals.map((l) => this.cloneValueGraph(l, cellMap, memo)),
            relStackBase: cf.relStackBase,
            handlerSlot: cf.handlerSlot,
          })),
          stack: root.stack.map((v) => this.cloneValueGraph(v, cellMap, memo)),
          handlers: root.handlers.map((ch) => {
            const clauses = new Map<string, ClosureVal>();
            for (const [k, cl] of ch.clauses.entries()) {
              clauses.set(k, this.cloneValueGraph(cl, cellMap, memo) as ClosureVal);
            }
            return {
              ...ch,
              clauses,
              returnClause: ch.returnClause
                ? (this.cloneValueGraph(ch.returnClause, cellMap, memo) as ClosureVal)
                : null,
            };
          }),
        };
        memo.set(root, copy);
        return copy;
      }
    }
  }

  private cloneStateForCheckpoint(): VMCheckpoint {
    const cellMap = new Map<CellVal, CellVal>();
    const memo = new Map<Value, Value>();
    const cloneV = (v: Value) => this.cloneValueGraph(v, cellMap, memo);

    return {
      stepCount: this._stepCount,
      frames: this.frames.map((f) => ({
        chunkId: f.chunkId,
        closure: cloneV(f.closure) as ClosureVal,
        pc: f.pc,
        locals: f.locals.map(cloneV),
        stackBase: f.stackBase,
        handlerId: f.handlerId,
      })),
      stack: this.stack.map(cloneV),
      handlers: this.handlers.map((h) => {
        const clauses = new Map<string, ClosureVal>();
        for (const [k, cl] of h.clauses.entries()) {
          clauses.set(k, cloneV(cl) as ClosureVal);
        }
        return {
          ...h,
          clauses,
          returnClause: h.returnClause ? (cloneV(h.returnClause) as ClosureVal) : null,
        };
      }),
      globals: this.globals.map(cloneV),
      stdout: this.stdoutBuf,
      stdinCursor: this.stdinCursor,
      rngState: this.rngState,
      clockValue: this.clockValue,
      nextHeapId: this.nextHeapId,
      nextHandlerId: this.nextHandlerId,
      heapUnits: this.heapUnits,
      maxObservedDepth: this.maxObservedDepth,
      effectEventCount: this._effectEvents.length,
    };
  }

  private restoreCheckpoint(cp: VMCheckpoint): void {
    const cellMap = new Map<CellVal, CellVal>();
    const memo = new Map<Value, Value>();
    const cloneV = (v: Value) => this.cloneValueGraph(v, cellMap, memo);

    this._stepCount = cp.stepCount;
    this.frames = cp.frames.map((f) => ({
      chunkId: f.chunkId,
      closure: cloneV(f.closure) as ClosureVal,
      pc: f.pc,
      locals: f.locals.map(cloneV),
      stackBase: f.stackBase,
      handlerId: f.handlerId,
    }));
    this.stack = cp.stack.map(cloneV);
    this.handlers = cp.handlers.map((h) => {
      const clauses = new Map<string, ClosureVal>();
      for (const [k, cl] of h.clauses.entries()) {
        clauses.set(k, cloneV(cl) as ClosureVal);
      }
      return {
        ...h,
        clauses,
        returnClause: h.returnClause ? (cloneV(h.returnClause) as ClosureVal) : null,
      };
    });
    this.globals = cp.globals.map(cloneV);
    this.stdoutBuf = cp.stdout;
    this.stdinCursor = cp.stdinCursor;
    this.rngState = cp.rngState;
    this.clockValue = cp.clockValue;
    this.nextHeapId = cp.nextHeapId;
    this.nextHandlerId = cp.nextHandlerId;
    this.heapUnits = cp.heapUnits;
    this.maxObservedDepth = cp.maxObservedDepth;
    this._effectEvents.length = Math.min(this._effectEvents.length, cp.effectEventCount);
    this.cancelled = false;
    this.pauseRequested = false;
    this._state = 'paused';
    this._result = null;
    this._error = null;
  }
}

export function createVM(program: Program, opts?: VMOptions): VM {
  return new VM(program, {
    checkpointInterval: 2000,
    recordEffectEvents: true,
    ...opts,
  });
}
