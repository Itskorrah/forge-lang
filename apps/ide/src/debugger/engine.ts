import {
  adaptEffectEvent,
  adaptVmSnapshot,
  compileWithCore,
  createCoreVM,
  hasCoreRuntime,
  type CoreCompileOutput,
  type CoreDebugVM,
} from './coreAdapter';
import type { DebugSessionConfig } from './protocol';
import type {
  Breakpoint,
  ChunkDisasmView,
  CompileSnapshot,
  ContinuationView,
  DisasmRowView,
  EffectEventView,
  HandlerFrameView,
  TimelineMarker,
  VmSnapshot,
  VmStatus,
} from './types';

export interface InspectorCoreDriver {
  compile(files: Record<string, string>, entry: string, revision: number): CoreCompileOutput;
  createVM(
    program: unknown,
    opts: {
      maxSteps: number;
      maxHeap: number;
      seed: number;
      stdin: string;
      onEvent?: (event: unknown) => void;
    },
  ): CoreDebugVM | null;
  hasRuntime(): boolean;
}

const DEFAULT_DRIVER: InspectorCoreDriver = {
  compile: compileWithCore,
  createVM: createCoreVM,
  hasRuntime: hasCoreRuntime,
};

function makeIdleSnapshot(sessionId: number, config?: DebugSessionConfig, vmAvailable = false): VmSnapshot {
  return {
    sessionId,
    status: 'idle',
    step: 0,
    maxReachedStep: 0,
    reachedEnd: false,
    pc: 0,
    fn: '<main>',
    file: config?.entry ?? 'main.fg',
    frames: [],
    stack: [],
    handlers: [],
    continuations: [],
    heap: [],
    heapUsed: 0,
    maxHeap: config?.settings.maxHeap ?? 100_000,
    maxSteps: config?.settings.maxSteps ?? 100_000,
    stdout: '',
    effectEvents: [],
    timeline: [],
    vmAvailable,
    stopReason: vmAvailable ? undefined : 'not_ready',
  };
}

/**
 * Pure TypeScript execution & debugging engine.
 * Runs inside `inspector.worker.ts` in the browser AND directly in Vitest
 * against the real `@forge/core` compiler & VM.
 */
export class InspectorEngine {
  private readonly driver: InspectorCoreDriver;
  private revision = 0;
  private sessionId = 0;

  private lastCompile: CoreCompileOutput | null = null;
  private sessionConfig: DebugSessionConfig | null = null;
  private vm: CoreDebugVM | null = null;

  private status: VmStatus = 'idle';
  private stopReason: VmSnapshot['stopReason'] = undefined;
  private maxReachedStep = 0;
  private reachedEnd = false;

  private nextEventId = 1;
  private effectEvents: EffectEventView[] = [];
  private timeline: TimelineMarker[] = [];
  private trackedContinuations = new Map<number, ContinuationView>();
  private lineSteps: Array<{ step: number; file: string; line: number }> = [];
  private lastRecordedLineKey = '';
  private lastDepth = 0;

  constructor(driver: InspectorCoreDriver = DEFAULT_DRIVER) {
    this.driver = driver;
  }

  compile(files: Record<string, string>, entry: string): CompileSnapshot {
    this.revision += 1;
    const out = this.driver.compile(files, entry, this.revision);
    this.lastCompile = out;
    return out.snapshot;
  }

  getCompileSnapshot(): CompileSnapshot | null {
    return this.lastCompile?.snapshot ?? null;
  }

  start(config: DebugSessionConfig, stopOnEntry: boolean): VmSnapshot {
    this.sessionId += 1;
    this.sessionConfig = {
      files: { ...config.files },
      entry: config.entry,
      settings: { ...config.settings },
      stdin: config.stdin,
      breakpoints: config.breakpoints.map((b) => ({ ...b })),
    };

    const compiled = this.driver.compile(config.files, config.entry, ++this.revision);
    this.lastCompile = compiled;

    if (!compiled.program || !this.driver.hasRuntime()) {
      this.vm = null;
      this.status = 'idle';
      this.stopReason = 'not_ready';
      return makeIdleSnapshot(this.sessionId, this.sessionConfig, false);
    }

    this.maxReachedStep = 0;
    this.reachedEnd = false;
    this.createFreshVM();

    if (!this.vm) {
      this.status = 'idle';
      this.stopReason = 'not_ready';
      return makeIdleSnapshot(this.sessionId, this.sessionConfig, false);
    }

    this.status = 'paused';
    this.stopReason = 'entry';

    if (!stopOnEntry) {
      // Caller can follow up with continueSlice(); return initial paused snapshot or run slice.
      const res = this.continueSlice(2000);
      return res.snapshot;
    }

    return this.buildSnapshot();
  }

  restart(config?: DebugSessionConfig, stopOnEntry = true): VmSnapshot {
    const nextConfig = config ?? this.sessionConfig;
    if (!nextConfig) {
      return makeIdleSnapshot(this.sessionId, undefined, this.driver.hasRuntime());
    }
    return this.start(nextConfig, stopOnEntry);
  }

  setBreakpoints(breakpoints: Breakpoint[]): VmSnapshot {
    if (this.sessionConfig) {
      this.sessionConfig = {
        ...this.sessionConfig,
        breakpoints: breakpoints.map((b) => ({ ...b })),
      };
    }
    this.applyBreakpointsToVM();
    return this.buildSnapshot();
  }

  pause(): VmSnapshot {
    if (this.vm && typeof this.vm.pause === 'function') {
      this.vm.pause();
    }
    if (this.status === 'running') {
      this.status = 'paused';
      this.stopReason = 'pause';
    }
    return this.buildSnapshot();
  }

  stepInstr(): VmSnapshot {
    if (!this.vm || this.status === 'halted' || this.status === 'error') {
      return this.buildSnapshot();
    }
    this.executeSingleStep();
    return this.buildSnapshot();
  }

  stepInto(): VmSnapshot {
    if (!this.vm || this.status === 'halted' || this.status === 'error') {
      return this.buildSnapshot();
    }
    const startState = this.readAdaptedState();
    const startKey = `${startState.file}:${startState.line ?? -1}`;

    if (typeof this.vm.stepInto === 'function' && typeof this.vm.step !== 'function') {
      this.vm.stepInto();
      this.afterManualOperation();
      return this.buildSnapshot();
    }

    const budget = Math.max(100, Math.min(this.sessionConfig?.settings.maxSteps ?? 100_000, 50_000));
    for (let i = 0; i < budget; i++) {
      const keepGoing = this.executeSingleStep();
      if (!keepGoing) break;
      const cur = this.readAdaptedState();
      const curKey = `${cur.file}:${cur.line ?? -1}`;
      if (cur.line !== undefined && curKey !== startKey) {
        this.status = 'paused';
        this.stopReason = 'step';
        break;
      }
      if (this.isBreakpointHit(cur.file, cur.line) && curKey !== startKey) {
        this.status = 'paused';
        this.stopReason = 'breakpoint';
        break;
      }
    }
    return this.buildSnapshot();
  }

  stepOver(): VmSnapshot {
    if (!this.vm || this.status === 'halted' || this.status === 'error') {
      return this.buildSnapshot();
    }
    const startState = this.readAdaptedState();
    const startDepth = startState.frames.length;
    const startKey = `${startState.file}:${startState.line ?? -1}`;

    if (typeof this.vm.stepOver === 'function' && typeof this.vm.step !== 'function') {
      this.vm.stepOver();
      this.afterManualOperation();
      return this.buildSnapshot();
    }

    const budget = Math.max(100, Math.min(this.sessionConfig?.settings.maxSteps ?? 100_000, 100_000));
    for (let i = 0; i < budget; i++) {
      const keepGoing = this.executeSingleStep();
      if (!keepGoing) break;
      const cur = this.readAdaptedState();
      const curKey = `${cur.file}:${cur.line ?? -1}`;
      if (this.isBreakpointHit(cur.file, cur.line) && curKey !== startKey) {
        this.status = 'paused';
        this.stopReason = 'breakpoint';
        break;
      }
      if (cur.frames.length <= startDepth && cur.line !== undefined && curKey !== startKey) {
        this.status = 'paused';
        this.stopReason = 'step';
        break;
      }
    }
    return this.buildSnapshot();
  }

  stepOut(): VmSnapshot {
    if (!this.vm || this.status === 'halted' || this.status === 'error') {
      return this.buildSnapshot();
    }
    const startState = this.readAdaptedState();
    const startDepth = startState.frames.length;
    const startKey = `${startState.file}:${startState.line ?? -1}`;

    if (typeof this.vm.stepOut === 'function' && typeof this.vm.step !== 'function') {
      this.vm.stepOut();
      this.afterManualOperation();
      return this.buildSnapshot();
    }

    const budget = Math.max(100, Math.min(this.sessionConfig?.settings.maxSteps ?? 100_000, 100_000));
    for (let i = 0; i < budget; i++) {
      const keepGoing = this.executeSingleStep();
      if (!keepGoing) break;
      const cur = this.readAdaptedState();
      const curKey = `${cur.file}:${cur.line ?? -1}`;
      if (this.isBreakpointHit(cur.file, cur.line) && curKey !== startKey) {
        this.status = 'paused';
        this.stopReason = 'breakpoint';
        break;
      }
      if (cur.frames.length < startDepth) {
        this.status = 'paused';
        this.stopReason = 'step';
        break;
      }
    }
    return this.buildSnapshot();
  }

  /**
   * Executes up to `sliceBudget` steps cooperatively so the worker can receive
   * Pause commands between slices.
   */
  continueSlice(sliceBudget = 1000): { snapshot: VmSnapshot; moreWork: boolean } {
    if (!this.vm || !this.sessionConfig) {
      return { snapshot: this.buildSnapshot(), moreWork: false };
    }
    if (this.status === 'halted' || this.status === 'error') {
      return { snapshot: this.buildSnapshot(), moreWork: false };
    }

    this.status = 'running';
    const startState = this.readAdaptedState();
    const startLineKey = `${startState.file}:${startState.line ?? -1}`;
    let leftStartLine = false;

    if (typeof this.vm.step !== 'function' && typeof this.vm.continue === 'function') {
      this.vm.continue();
      this.afterManualOperation();
      return { snapshot: this.buildSnapshot(), moreWork: false };
    }

    for (let i = 0; i < sliceBudget; i++) {
      const keepGoing = this.executeSingleStep();
      if (!keepGoing) {
        return { snapshot: this.buildSnapshot(), moreWork: false };
      }
      const cur = this.readAdaptedState();
      const curLineKey = `${cur.file}:${cur.line ?? -1}`;
      if (curLineKey !== startLineKey) leftStartLine = true;
      if (leftStartLine && this.isBreakpointHit(cur.file, cur.line)) {
        this.status = 'paused';
        this.stopReason = 'breakpoint';
        this.timeline.push({
          step: cur.step,
          kind: 'breakpoint',
          label: `Breakpoint ${cur.file}:${cur.line}`,
          file: cur.file,
          line: cur.line,
        });
        return { snapshot: this.buildSnapshot(), moreWork: false };
      }
    }

    return { snapshot: this.buildSnapshot(), moreWork: true };
  }

  /**
   * Deterministic time travel to an exact step `targetStep`.
   * Re-executes cleanly from step 0 (or uses VM `runToStep` when available)
   * with identical seed, stdin, and limits.
   */
  seekStep(targetStep: number): VmSnapshot {
    if (!this.sessionConfig || !this.lastCompile?.program || !this.driver.hasRuntime()) {
      return this.buildSnapshot();
    }
    const clamped = Math.max(0, Math.floor(targetStep));
    const priorMax = this.maxReachedStep;
    const priorReachedEnd = this.reachedEnd;

    this.createFreshVM();
    if (!this.vm) return this.buildSnapshot();

    if (clamped === 0) {
      this.status = 'paused';
      this.stopReason = 'seek';
      this.maxReachedStep = Math.max(priorMax, 0);
      this.reachedEnd = priorReachedEnd;
      return this.buildSnapshot();
    }

    if (typeof this.vm.runToStep === 'function' && typeof this.vm.step !== 'function') {
      this.vm.runToStep(clamped);
      this.afterManualOperation();
      if (this.status === 'running') {
        this.status = 'paused';
        this.stopReason = 'seek';
      }
    } else {
      for (let i = 0; i < clamped; i++) {
        const keepGoing = this.executeSingleStep();
        if (!keepGoing) break;
      }
      if (this.status !== 'halted' && this.status !== 'error') {
        this.status = 'paused';
        this.stopReason = 'seek';
      }
    }

    this.maxReachedStep = Math.max(priorMax, this.maxReachedStep);
    this.reachedEnd = priorReachedEnd || this.reachedEnd;
    return this.buildSnapshot();
  }

  stepBack(granularity: 'line' | 'instr' = 'line'): VmSnapshot {
    if (!this.vm) return this.buildSnapshot();
    const cur = this.readAdaptedState();
    if (cur.step <= 0) {
      return this.buildSnapshot();
    }

    if (granularity === 'instr') {
      return this.seekStep(cur.step - 1);
    }

    // Find the most recent distinct line step strictly before the current step.
    const curLineKey = `${cur.file}:${cur.line ?? -1}`;
    for (let i = this.lineSteps.length - 1; i >= 0; i--) {
      const entry = this.lineSteps[i]!;
      const key = `${entry.file}:${entry.line}`;
      if (entry.step < cur.step && key !== curLineKey) {
        return this.seekStep(entry.step);
      }
    }
    return this.seekStep(Math.max(0, cur.step - 1));
  }

  getCurrentSnapshot(): VmSnapshot {
    return this.buildSnapshot();
  }

  // ---------------------------------------------------------------- internals

  private createFreshVM(): void {
    if (!this.sessionConfig || !this.lastCompile?.program) {
      this.vm = null;
      return;
    }
    this.nextEventId = 1;
    this.effectEvents = [];
    this.timeline = [];
    this.trackedContinuations.clear();
    this.lineSteps = [];
    this.lastRecordedLineKey = '';
    this.lastDepth = 0;

    this.vm = this.driver.createVM(this.lastCompile.program, {
      maxSteps: this.sessionConfig.settings.maxSteps,
      maxHeap: this.sessionConfig.settings.maxHeap,
      seed: this.sessionConfig.settings.seed,
      stdin: this.sessionConfig.stdin,
      onEvent: (rawEvent) => this.handleVmEvent(rawEvent),
    });

    if (this.vm && typeof this.vm.onEvent === 'function') {
      this.vm.onEvent((rawEvent) => this.handleVmEvent(rawEvent));
    }

    this.applyBreakpointsToVM();

    if (this.vm) {
      const init = this.readAdaptedState();
      this.lastDepth = init.frames.length;
      if (init.line !== undefined) {
        this.lastRecordedLineKey = `${init.file}:${init.line}`;
        this.lineSteps.push({ step: init.step, file: init.file, line: init.line });
      }
    }
  }

  private applyBreakpointsToVM(): void {
    if (!this.vm || !this.sessionConfig) return;
    if (typeof this.vm.clearBreakpoints === 'function') {
      this.vm.clearBreakpoints();
    }
    if (typeof this.vm.setBreakpoints === 'function') {
      const byFile = new Map<string, number[]>();
      for (const bp of this.sessionConfig.breakpoints) {
        if (!bp.enabled) continue;
        const list = byFile.get(bp.file) ?? [];
        list.push(bp.line);
        byFile.set(bp.file, list);
      }
      for (const [file, lines] of byFile.entries()) {
        this.vm.setBreakpoints(file, lines);
      }
    }
  }

  private isBreakpointHit(file: string, line: number | undefined): boolean {
    if (line === undefined || !this.sessionConfig) return false;
    return this.sessionConfig.breakpoints.some(
      (bp) => bp.enabled && bp.file === file && bp.line === line,
    );
  }

  private handleVmEvent(rawEvent: unknown): void {
    const step = this.vm?.stepCount ?? this.vm?.steps ?? this.maxReachedStep;
    const ev = adaptEffectEvent(rawEvent, this.nextEventId, step);
    if (!ev) return;
    this.nextEventId += 1;
    this.effectEvents.push(ev);

    if (ev.kind === 'perform') {
      const contId = ev.continuationId ?? this.trackedContinuations.size + 1;
      if (!this.trackedContinuations.has(contId)) {
        this.trackedContinuations.set(contId, {
          id: contId,
          effect: ev.effect,
          op: ev.op ?? 'op',
          handlerId: typeof ev.matchedHandler === 'number' ? ev.matchedHandler : null,
          capturedFrames: ev.capturedFrames ?? [],
          capturedStackCount: ev.capturedStackCount ?? 0,
          resumeCount: 0,
          reinstalled: false,
          createdAtStep: ev.step,
        });
      }
      this.timeline.push({
        step: ev.step,
        kind: 'perform',
        label: `perform ${ev.effect}.${ev.op ?? ''}`,
        file: ev.file,
        line: ev.line,
        effect: ev.effect,
      });
    } else if (ev.kind === 'resume') {
      const contId = ev.continuationId;
      if (contId !== undefined) {
        const existing = this.trackedContinuations.get(contId);
        if (existing) {
          existing.resumeCount = ev.resumeCount ?? existing.resumeCount + 1;
          existing.reinstalled = true;
        }
      }
      this.timeline.push({
        step: ev.step,
        kind: 'resume',
        label: `resume(${ev.resumeValue?.text ?? ''})`,
        file: ev.file,
        line: ev.line,
        effect: ev.effect,
      });
    } else if (ev.kind === 'handler_push' || ev.kind === 'handler_pop') {
      this.timeline.push({
        step: ev.step,
        kind: 'handler',
        label: ev.kind === 'handler_push' ? `handle ${ev.effect}` : `exit ${ev.effect}`,
        file: ev.file,
        line: ev.line,
        effect: ev.effect,
      });
    } else if (ev.kind === 'unhandled') {
      this.timeline.push({
        step: ev.step,
        kind: 'error',
        label: `Unhandled ${ev.effect}.${ev.op ?? ''}`,
        file: ev.file,
        line: ev.line,
        effect: ev.effect,
      });
    }
  }

  private executeSingleStep(): boolean {
    if (!this.vm) return false;
    if (typeof this.vm.step === 'function') {
      this.vm.step();
    } else if (typeof this.vm.stepInto === 'function') {
      this.vm.stepInto();
    } else {
      return false;
    }
    return this.afterManualOperation();
  }

  private afterManualOperation(): boolean {
    const state = this.readAdaptedState();
    if (state.step > this.maxReachedStep) {
      this.maxReachedStep = state.step;
    }

    if (state.line !== undefined) {
      const key = `${state.file}:${state.line}`;
      if (key !== this.lastRecordedLineKey) {
        this.lastRecordedLineKey = key;
        this.lineSteps.push({ step: state.step, file: state.file, line: state.line });
      }
    }

    const depth = state.frames.length;
    if (depth > this.lastDepth) {
      this.timeline.push({
        step: state.step,
        kind: 'call',
        label: `call ${state.fn}`,
        file: state.file,
        line: state.line,
      });
    } else if (depth < this.lastDepth && depth > 0) {
      this.timeline.push({
        step: state.step,
        kind: 'return',
        label: `ret -> ${state.fn}`,
        file: state.file,
        line: state.line,
      });
    }
    this.lastDepth = depth;

    if (state.error || state.statusHint === 'error') {
      this.status = 'error';
      this.stopReason = 'error';
      this.reachedEnd = true;
      this.timeline.push({
        step: state.step,
        kind: 'error',
        label: `${state.error?.code ?? 'E0500'} ${state.error?.kind ?? 'Error'}`,
        file: state.error?.file ?? state.file,
        line: state.error?.line ?? state.line,
      });
      return false;
    }

    if (state.statusHint === 'halted' || this.vm?.halted || this.vm?.done) {
      this.status = 'halted';
      this.stopReason = 'halted';
      this.reachedEnd = true;
      return false;
    }

    if (this.status !== 'running') {
      this.status = 'paused';
      this.stopReason = 'step';
    }
    return true;
  }

  private readAdaptedState() {
    const entry = this.sessionConfig?.entry ?? 'main.fg';
    const raw =
      typeof this.vm?.snapshot === 'function'
        ? this.vm.snapshot()
        : typeof this.vm?.getSnapshot === 'function'
          ? this.vm.getSnapshot()
          : typeof this.vm?.state === 'function'
            ? this.vm.state()
            : {};
    return adaptVmSnapshot(raw, entry);
  }

  private findCurrentInstruction(fnName: string, pc: number): DisasmRowView | undefined {
    const chunks: ChunkDisasmView[] = this.lastCompile?.snapshot.chunks ?? [];
    const chunk = chunks.find((c) => c.name === fnName) ?? chunks[0];
    if (!chunk) return undefined;
    return chunk.rows.find((r) => r.pc === pc) ?? chunk.rows[pc];
  }

  private buildSnapshot(): VmSnapshot {
    if (!this.vm || !this.sessionConfig) {
      return makeIdleSnapshot(
        this.sessionId,
        this.sessionConfig ?? undefined,
        this.driver.hasRuntime(),
      );
    }

    const adapted = this.readAdaptedState();
    const activeEffectEvent =
      this.effectEvents.length > 0 ? this.effectEvents[this.effectEvents.length - 1] : undefined;

    // Annotate handlers with search/match status from the most recent perform event
    const handlers: HandlerFrameView[] = adapted.handlers.map((h) => {
      if (
        activeEffectEvent &&
        (activeEffectEvent.kind === 'perform' || activeEffectEvent.kind === 'unhandled') &&
        adapted.step - activeEffectEvent.step <= 4
      ) {
        if (activeEffectEvent.matchedHandler === h.id) {
          return { ...h, status: 'matched' as const };
        }
        if (activeEffectEvent.searchedHandlerIds.includes(h.id)) {
          return { ...h, status: 'skipped' as const };
        }
      }
      return { ...h, status: 'active' as const };
    });

    // Merge VM-reported continuations with event-tracked continuations
    const contMap = new Map<number, ContinuationView>();
    for (const c of this.trackedContinuations.values()) {
      contMap.set(c.id, { ...c });
    }
    for (const c of adapted.continuations) {
      const prev = contMap.get(c.id);
      contMap.set(c.id, prev ? { ...prev, ...c, resumeCount: Math.max(prev.resumeCount, c.resumeCount) } : c);
    }

    return {
      sessionId: this.sessionId,
      status: adapted.error ? 'error' : this.status,
      step: adapted.step,
      maxReachedStep: Math.max(this.maxReachedStep, adapted.step),
      reachedEnd: this.reachedEnd,
      pc: adapted.pc,
      fn: adapted.fn,
      file: adapted.file,
      line: adapted.line,
      span: adapted.span,
      frames: adapted.frames,
      stack: adapted.stack,
      handlers,
      continuations: Array.from(contMap.values()),
      heap: adapted.heap,
      heapUsed: adapted.heapUsed,
      maxHeap: this.sessionConfig.settings.maxHeap,
      maxSteps: this.sessionConfig.settings.maxSteps,
      stdout: adapted.stdout,
      value: adapted.value,
      error: adapted.error,
      activeEffectEvent,
      effectEvents: this.effectEvents.slice(-120),
      timeline: this.timeline.slice(-500),
      currentInstruction: this.findCurrentInstruction(adapted.fn, adapted.pc),
      vmAvailable: true,
      stopReason: this.stopReason,
    };
  }
}
