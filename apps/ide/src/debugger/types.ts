import type { Diagnostic, Span } from '@forge/core';

export type ExplorerStage =
  | 'source'
  | 'tokens'
  | 'ast'
  | 'types'
  | 'bytecode'
  | 'execution';

// ---------------------------------------------------------------- tokens

export type TokenCategory =
  | 'keyword'
  | 'effect'
  | 'ident'
  | 'type'
  | 'number'
  | 'string'
  | 'bool'
  | 'operator'
  | 'punctuation'
  | 'comment'
  | 'whitespace'
  | 'eof'
  | 'error';

export interface TokenView {
  index: number;
  kind: string;
  category: TokenCategory;
  text: string;
  file: string;
  span: Span;
  isTrivia: boolean;
}

// ---------------------------------------------------------------- AST

export type AstCategory =
  | 'module'
  | 'decl'
  | 'stmt'
  | 'expr'
  | 'effect'
  | 'pattern'
  | 'type'
  | 'name'
  | 'error';

export interface AstNodeView {
  id: number;
  kind: string;
  category: AstCategory;
  /** Short primary label shown in trees & diagrams, e.g. `FnDecl`, `Perform`, `Binary`. */
  label: string;
  /** Concise value/detail beside the label, e.g. `fact`, `Ask.ask`, `+`, `42`. */
  detail?: string;
  /** Parent field role, e.g. `cond`, `then`, `body`, `clauses[0]`. */
  edgeLabel?: string;
  file: string;
  span: Span;
  /** Optional inferred type text attached from the type checker. */
  typeText?: string;
  children: AstNodeView[];
}

// ---------------------------------------------------------------- Types & HM Trace

export interface TypeBindingView {
  name: string;
  kind: 'fn' | 'let' | 'var' | 'param' | 'type' | 'ctor' | 'effect' | 'op' | 'binding';
  nodeId: number;
  file: string;
  span: Span;
  type: string;
  effects?: string[];
}

export type InferenceStepKind =
  | 'unify'
  | 'instantiate'
  | 'generalize'
  | 'bind'
  | 'default'
  | 'constraint'
  | 'check'
  | 'error';

export interface InferenceStepView {
  id: number;
  kind: InferenceStepKind;
  nodeId?: number;
  file?: string;
  span?: Span;
  left?: string;
  right?: string;
  before?: string;
  after?: string;
  /** Type-variable substitutions newly added at this step (e.g. { t0: "Int" }). */
  subst?: Record<string, string>;
  note: string;
}

export interface HoverInfoView {
  nodeId: number;
  file: string;
  span: Span;
  title?: string;
  type: string;
  name?: string;
  detail?: string;
  doc?: string;
  effects?: string[];
}

// ---------------------------------------------------------------- Bytecode & Passes

export type OpcodeCategory =
  | 'stack'
  | 'local'
  | 'arith'
  | 'control'
  | 'call'
  | 'data'
  | 'effect'
  | 'other';

export interface DisasmRowView {
  pc: number;
  op: string;
  category: OpcodeCategory;
  operands: string;
  text: string;
  file?: string;
  line?: number;
  span?: Span;
  comment?: string;
}

export interface ChunkDisasmView {
  id: number;
  name: string;
  file: string;
  arity: number;
  localsCount: number;
  upvaluesCount: number;
  constants: string[];
  rows: DisasmRowView[];
  span?: Span;
}

export interface OptimizerPassChunkDiff {
  name: string;
  changed: boolean;
  before: DisasmRowView[];
  after: DisasmRowView[];
}

export interface OptimizerPassView {
  name: string;
  changed: boolean;
  beforeCount: number;
  afterCount: number;
  chunks: OptimizerPassChunkDiff[];
}

// ---------------------------------------------------------------- Compile Snapshot

export interface StageStatus {
  available: boolean;
  ok: boolean;
  count: number;
  ms?: number;
  note?: string;
}

export interface CompileSnapshot {
  revision: number;
  ok: boolean;
  entry: string;
  files: string[];
  diagnostics: Diagnostic[];
  tokensByFile: Record<string, TokenView[]>;
  astByFile: Record<string, AstNodeView | null>;
  bindings: TypeBindingView[];
  hoverByNodeId: Record<number, HoverInfoView>;
  trace: InferenceStepView[];
  chunks: ChunkDisasmView[];
  passes: OptimizerPassView[];
  stages: Record<Exclude<ExplorerStage, 'execution'>, StageStatus>;
  /** True once `@forge/core` exposes compile() + runtime. */
  hasCompiler: boolean;
  hasRuntime: boolean;
}

// ---------------------------------------------------------------- VM / Debugger Snapshot

export type ValueKind =
  | 'int'
  | 'float'
  | 'bool'
  | 'string'
  | 'unit'
  | 'list'
  | 'tuple'
  | 'record'
  | 'adt'
  | 'map'
  | 'fn'
  | 'native'
  | 'ctor'
  | 'continuation'
  | 'cell'
  | 'unknown';

export interface ValueView {
  kind: ValueKind;
  text: string;
  /** Heap object id if this value points to a heap allocation. */
  ref?: number;
  /** Short type / tag label (e.g. "Circle", "Point", "k#1"). */
  tag?: string;
}

export interface BindingValueView {
  name: string;
  value: ValueView;
  slot?: number;
  mutable?: boolean;
  isUpvalue?: boolean;
}

export interface FrameView {
  index: number;
  fn: string;
  file: string;
  pc: number;
  line?: number;
  span?: Span;
  stackBase: number;
  locals: BindingValueView[];
  upvalues: BindingValueView[];
  isFaulting?: boolean;
}

export type HandlerVisualStatus = 'active' | 'searching' | 'matched' | 'skipped';

export interface HandlerFrameView {
  id: number;
  effect: string;
  ops: string[];
  frameIndex: number;
  stackDepth: number;
  hasReturnClause: boolean;
  file?: string;
  line?: number;
  span?: Span;
  status?: HandlerVisualStatus;
}

export interface CapturedFrameSummary {
  fn: string;
  file?: string;
  pc: number;
  line?: number;
  localsCount: number;
}

export interface ContinuationView {
  id: number;
  effect: string;
  op: string;
  handlerId: number | null;
  capturedFrames: CapturedFrameSummary[];
  capturedStackCount: number;
  resumeCount: number;
  /** True if currently installed back on the stack via `resume`. */
  reinstalled: boolean;
  createdAtStep: number;
}

export type EffectEventKind =
  | 'handler_push'
  | 'handler_pop'
  | 'perform'
  | 'resume'
  | 'unhandled';

export interface EffectEventView {
  id: number;
  step: number;
  kind: EffectEventKind;
  effect: string;
  op?: string;
  args?: ValueView[];
  resumeValue?: ValueView;
  /** Handler ids inspected top-to-bottom during `perform`. */
  searchedHandlerIds: number[];
  /** Matching handler id, `'host'` for built-in host handler, or `null` if unhandled. */
  matchedHandler: number | 'host' | null;
  continuationId?: number;
  capturedFrames?: CapturedFrameSummary[];
  capturedStackCount?: number;
  resumeCount?: number;
  file?: string;
  line?: number;
  span?: Span;
}

export interface HeapFieldView {
  key: string;
  value: ValueView;
}

export interface HeapObjectView {
  id: number;
  kind: string;
  size: number;
  preview: string;
  fields?: HeapFieldView[];
}

export type TimelineMarkerKind =
  | 'perform'
  | 'resume'
  | 'handler'
  | 'call'
  | 'return'
  | 'breakpoint'
  | 'error';

export interface TimelineMarker {
  step: number;
  kind: TimelineMarkerKind;
  label: string;
  file?: string;
  line?: number;
  effect?: string;
}

export interface StackTraceEntry {
  fn: string;
  file: string;
  pc: number;
  line?: number;
  span?: Span;
}

export interface RuntimeErrorView {
  kind: string;
  code: string;
  message: string;
  file: string;
  line?: number;
  span?: Span;
  trace: StackTraceEntry[];
  unhandledEffect?: { effect: string; op: string };
}

export type VmStatus = 'idle' | 'running' | 'paused' | 'halted' | 'error';

export interface VmSnapshot {
  sessionId: number;
  status: VmStatus;
  step: number;
  /** Highest step reached so far in this session (for timeline scrubbing). */
  maxReachedStep: number;
  /** True when the session has explored execution to completion or error. */
  reachedEnd: boolean;
  pc: number;
  fn: string;
  file: string;
  line?: number;
  span?: Span;
  frames: FrameView[];
  stack: ValueView[];
  handlers: HandlerFrameView[];
  continuations: ContinuationView[];
  heap: HeapObjectView[];
  heapUsed: number;
  maxHeap: number;
  maxSteps: number;
  stdout: string;
  value?: ValueView;
  error?: RuntimeErrorView;
  /** Most recent effect event at or before `step` (used to annotate the diagram). */
  activeEffectEvent?: EffectEventView;
  effectEvents: EffectEventView[];
  timeline: TimelineMarker[];
  /** Current instruction text if available from disassembly. */
  currentInstruction?: DisasmRowView;
  /** Whether the VM could be instantiated for the current program. */
  vmAvailable: boolean;
  /** Reason if stopped (breakpoint, step, pause, error, halted). */
  stopReason?: 'entry' | 'step' | 'breakpoint' | 'pause' | 'seek' | 'halted' | 'error' | 'not_ready';
}

// ---------------------------------------------------------------- Breakpoints & Cross-highlighting

export interface Breakpoint {
  file: string;
  line: number;
  enabled: boolean;
}

export type HighlightSource =
  | 'token'
  | 'ast'
  | 'type'
  | 'trace'
  | 'bytecode'
  | 'frame'
  | 'error';

export interface CrossHighlight {
  file: string;
  span: Span;
  source: HighlightSource;
  label?: string;
}

export interface EditorCursor {
  file: string;
  offset: number;
  line: number;
  col: number;
}

export type { InspectorSettings } from '../inspectorContract';
