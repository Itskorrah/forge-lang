import { useSyncExternalStore } from 'react';
import type { Span } from '@forge/core';
import type { InspectorProps } from '../inspectorContract';
import { InspectorClient } from './client';
import { getInspectorHost } from './host';
import type {
  Breakpoint,
  CompileSnapshot,
  CrossHighlight,
  EditorCursor,
  ExplorerStage,
  VmSnapshot,
} from './types';

export interface InspectorState {
  compile: CompileSnapshot | null;
  vm: VmSnapshot | null;
  workerError: string | null;
  breakpoints: Breakpoint[];
  hoverHighlight: CrossHighlight | null;
  pinnedHighlight: CrossHighlight | null;
  cursor: EditorCursor | null;
  activeStage: ExplorerStage;
  selectedFrameIndex: number | null;
  focusedHeapId: number | null;
  followCursor: boolean;
}

type Listener = () => void;

interface EditorBridge {
  reveal(span: Span): void;
  getFile(): string;
  sync(): void;
}

function makeInitialState(): InspectorState {
  return {
    compile: null,
    vm: null,
    workerError: null,
    breakpoints: [],
    hoverHighlight: null,
    pinnedHighlight: null,
    cursor: null,
    activeStage: 'ast',
    selectedFrameIndex: null,
    focusedHeapId: null,
    followCursor: true,
  };
}

class InspectorStore {
  private state: InspectorState = makeInitialState();
  private listeners = new Set<Listener>();
  private editors = new Set<EditorBridge>();
  private client: InspectorClient;
  private compileTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCompileKey = '';
  private pendingReveal: { file: string; span: Span } | null = null;

  constructor() {
    this.client = new InspectorClient({
      onCompiled: (snapshot) => {
        this.patch({ compile: snapshot, workerError: null });
      },
      onVmState: (snapshot) => {
        const topIdx = snapshot.frames.length > 0 ? snapshot.frames.length - 1 : null;
        this.patch({
          vm: snapshot,
          workerError: null,
          selectedFrameIndex: topIdx,
        });
        // Automatically open and scroll to current file/span when stopped or errored
        if (
          (snapshot.status === 'paused' || snapshot.status === 'error') &&
          snapshot.span &&
          snapshot.file
        ) {
          this.revealSpan(snapshot.file, snapshot.span, false);
        }
      },
      onError: (message) => {
        this.patch({ workerError: message });
      },
    });
  }

  getState = (): InspectorState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    for (const l of this.listeners) l();
    for (const ed of this.editors) ed.sync();
  }

  private patch(partial: Partial<InspectorState>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  // ---------------------------------------------------------------- Editor bridge

  registerEditor(bridge: EditorBridge): () => void {
    this.editors.add(bridge);
    bridge.sync();
    if (this.pendingReveal && bridge.getFile() === this.pendingReveal.file) {
      const target = this.pendingReveal;
      this.pendingReveal = null;
      bridge.reveal(target.span);
    }
    return () => {
      this.editors.delete(bridge);
    };
  }

  notifyEditorFileChanged(file: string): void {
    if (this.pendingReveal && this.pendingReveal.file === file) {
      const target = this.pendingReveal;
      this.pendingReveal = null;
      for (const ed of this.editors) {
        if (ed.getFile() === file) ed.reveal(target.span);
      }
    }
  }

  setCursor(cursor: EditorCursor | null): void {
    const prev = this.state.cursor;
    if (
      prev &&
      cursor &&
      prev.file === cursor.file &&
      prev.offset === cursor.offset &&
      prev.line === cursor.line
    ) {
      return;
    }
    this.state = { ...this.state, cursor };
    for (const l of this.listeners) l();
  }

  setHoverHighlight(hl: CrossHighlight | null): void {
    const prev = this.state.hoverHighlight;
    if (
      prev?.file === hl?.file &&
      prev?.span.start === hl?.span.start &&
      prev?.span.end === hl?.span.end &&
      prev?.source === hl?.source
    ) {
      return;
    }
    this.patch({ hoverHighlight: hl });
  }

  setPinnedHighlight(hl: CrossHighlight | null, reveal = true): void {
    this.patch({ pinnedHighlight: hl });
    if (hl && reveal) {
      this.revealSpan(hl.file, hl.span, true);
    }
  }

  revealSpan(file: string, span: Span, switchFile = true): void {
    let matchedEditor = false;
    for (const ed of this.editors) {
      if (ed.getFile() === file) {
        ed.reveal(span);
        matchedEditor = true;
      }
    }
    if (!matchedEditor && switchFile) {
      this.pendingReveal = { file, span };
      getInspectorHost()?.openFile(file);
    }
  }

  // ---------------------------------------------------------------- UI navigation

  setActiveStage(stage: ExplorerStage): void {
    this.patch({ activeStage: stage });
  }

  setFollowCursor(follow: boolean): void {
    this.patch({ followCursor: follow });
  }

  setSelectedFrameIndex(index: number | null): void {
    this.patch({ selectedFrameIndex: index });
    const frame = index !== null ? this.state.vm?.frames[index] : undefined;
    if (frame?.span) {
      this.setPinnedHighlight({
        file: frame.file,
        span: frame.span,
        source: 'frame',
        label: frame.fn,
      });
    }
  }

  setFocusedHeapId(id: number | null): void {
    this.patch({ focusedHeapId: id });
  }

  // ---------------------------------------------------------------- Compilation

  requestCompile(files: Record<string, string>, entry: string, debounceMs = 140): void {
    const key = `${entry}\0${JSON.stringify(files)}`;
    if (key === this.lastCompileKey && this.state.compile) return;
    this.lastCompileKey = key;

    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }

    if (debounceMs <= 0) {
      this.client.compile(files, entry);
      return;
    }

    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      this.client.compile(files, entry);
    }, debounceMs);
  }

  // ---------------------------------------------------------------- Breakpoints

  toggleBreakpoint(file: string, line: number): void {
    const existing = this.state.breakpoints.find((b) => b.file === file && b.line === line);
    const next = existing
      ? this.state.breakpoints.filter((b) => !(b.file === file && b.line === line))
      : [...this.state.breakpoints, { file, line, enabled: true }].sort(
          (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
        );
    this.patch({ breakpoints: next });
    if (this.state.vm && this.state.vm.status !== 'idle') {
      this.client.setBreakpoints(next);
    }
  }

  toggleBreakpointEnabled(file: string, line: number): void {
    const next = this.state.breakpoints.map((b) =>
      b.file === file && b.line === line ? { ...b, enabled: !b.enabled } : b,
    );
    this.patch({ breakpoints: next });
    if (this.state.vm && this.state.vm.status !== 'idle') {
      this.client.setBreakpoints(next);
    }
  }

  removeBreakpoint(file: string, line: number): void {
    const next = this.state.breakpoints.filter((b) => !(b.file === file && b.line === line));
    this.patch({ breakpoints: next });
    if (this.state.vm && this.state.vm.status !== 'idle') {
      this.client.setBreakpoints(next);
    }
  }

  clearBreakpoints(): void {
    this.patch({ breakpoints: [] });
    if (this.state.vm && this.state.vm.status !== 'idle') {
      this.client.setBreakpoints([]);
    }
  }

  // ---------------------------------------------------------------- Debug transport

  startDebug(props: InspectorProps, stopOnEntry: boolean): void {
    this.client.startDebug(
      {
        files: props.files,
        entry: props.entry,
        settings: props.settings,
        stdin: props.stdin,
        breakpoints: this.state.breakpoints,
      },
      stopOnEntry,
    );
  }

  continueDebug(props: InspectorProps): void {
    const vm = this.state.vm;
    if (!vm || vm.status === 'idle' || vm.status === 'halted' || vm.status === 'error') {
      this.startDebug(props, false);
      return;
    }
    this.patch({ vm: { ...vm, status: 'running' } });
    this.client.continueDebug();
  }

  pauseDebug(): void {
    this.client.pauseDebug();
  }

  stepInto(props: InspectorProps): void {
    if (!this.state.vm || this.state.vm.status === 'idle') {
      this.startDebug(props, true);
      return;
    }
    this.client.stepInto();
  }

  stepOver(props: InspectorProps): void {
    if (!this.state.vm || this.state.vm.status === 'idle') {
      this.startDebug(props, true);
      return;
    }
    this.client.stepOver();
  }

  stepOut(): void {
    this.client.stepOut();
  }

  stepInstr(props: InspectorProps): void {
    if (!this.state.vm || this.state.vm.status === 'idle') {
      this.startDebug(props, true);
      return;
    }
    this.client.stepInstr();
  }

  stepBack(granularity: 'line' | 'instr' = 'line'): void {
    this.client.stepBack(granularity);
  }

  seekStep(step: number): void {
    this.client.seekStep(step);
  }

  restartDebug(props: InspectorProps, stopOnEntry = true): void {
    this.client.restartDebug(
      {
        files: props.files,
        entry: props.entry,
        settings: props.settings,
        stdin: props.stdin,
        breakpoints: this.state.breakpoints,
      },
      stopOnEntry,
    );
  }

  stopDebug(): void {
    this.client.terminate();
    this.lastCompileKey = '';
    this.patch({
      vm: null,
      workerError: null,
      selectedFrameIndex: null,
      focusedHeapId: null,
    });
  }

  /** Reset store state (used in tests). */
  resetForTest(): void {
    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
    this.client.terminate();
    this.lastCompileKey = '';
    this.pendingReveal = null;
    this.state = makeInitialState();
    this.emit();
  }
}

export const inspectorStore = new InspectorStore();

export function useInspectorState(): InspectorState {
  return useSyncExternalStore(inspectorStore.subscribe, inspectorStore.getState);
}
