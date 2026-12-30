import { InspectorEngine } from './engine';
import type { DebugSessionConfig, WorkerRequest, WorkerResponse } from './protocol';
import type { Breakpoint, CompileSnapshot, VmSnapshot } from './types';

export interface InspectorClientCallbacks {
  onCompiled(snapshot: CompileSnapshot): void;
  onVmState(snapshot: VmSnapshot): void;
  onError(message: string): void;
}

/**
 * Manages the dedicated Inspector Web Worker (`inspector.worker.ts`) in the browser
 * with hard `terminate()` cancellation on Stop, and seamlessly falls back to an
 * in-process `InspectorEngine` in environments without `Worker` (e.g. Vitest jsdom).
 */
export class InspectorClient {
  private worker: Worker | null = null;
  private fallbackEngine: InspectorEngine | null = null;
  private nextReqId = 1;
  private readonly callbacks: InspectorClientCallbacks;

  constructor(callbacks: InspectorClientCallbacks) {
    this.callbacks = callbacks;
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') {
      if (!this.fallbackEngine) this.fallbackEngine = new InspectorEngine();
      return null;
    }
    const w = new Worker(new URL('./inspector.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'compiled') this.callbacks.onCompiled(msg.snapshot);
      else if (msg.type === 'vm_state') this.callbacks.onVmState(msg.snapshot);
      else if (msg.type === 'worker_error') this.callbacks.onError(msg.message);
    };
    w.onerror = (ev: ErrorEvent) => {
      this.callbacks.onError(ev.message || 'Inspector worker error');
    };
    this.worker = w;
    return w;
  }

  private send(req: WorkerRequest): void {
    const w = this.ensureWorker();
    if (w) {
      w.postMessage(req);
      return;
    }
    // Synchronous fallback for jsdom / unit tests
    const eng = this.fallbackEngine!;
    try {
      switch (req.type) {
        case 'compile':
          this.callbacks.onCompiled(eng.compile(req.files, req.entry));
          break;
        case 'debug_start': {
          let snap = eng.start(req.config, req.stopOnEntry);
          if (!req.stopOnEntry) {
            let guard = 0;
            while (snap.status === 'running' && guard++ < 500) {
              const res = eng.continueSlice(1000);
              snap = res.snapshot;
              if (!res.moreWork) break;
            }
          }
          this.callbacks.onVmState(snap);
          break;
        }
        case 'debug_continue': {
          let res = eng.continueSlice(2000);
          let guard = 0;
          while (res.moreWork && guard++ < 500) {
            res = eng.continueSlice(2000);
          }
          this.callbacks.onVmState(res.snapshot);
          break;
        }
        case 'debug_pause':
          this.callbacks.onVmState(eng.pause());
          break;
        case 'debug_step_into':
          this.callbacks.onVmState(eng.stepInto());
          break;
        case 'debug_step_over':
          this.callbacks.onVmState(eng.stepOver());
          break;
        case 'debug_step_out':
          this.callbacks.onVmState(eng.stepOut());
          break;
        case 'debug_step_instr':
          this.callbacks.onVmState(eng.stepInstr());
          break;
        case 'debug_step_back':
          this.callbacks.onVmState(eng.stepBack(req.granularity ?? 'line'));
          break;
        case 'debug_seek_step':
          this.callbacks.onVmState(eng.seekStep(req.step));
          break;
        case 'debug_restart':
          this.callbacks.onVmState(eng.restart(req.config, req.stopOnEntry ?? true));
          break;
        case 'debug_set_breakpoints':
          this.callbacks.onVmState(eng.setBreakpoints(req.breakpoints));
          break;
      }
    } catch (err) {
      this.callbacks.onError(err instanceof Error ? err.message : String(err));
    }
  }

  compile(files: Record<string, string>, entry: string): void {
    this.send({ type: 'compile', reqId: this.nextReqId++, files, entry });
  }

  startDebug(config: DebugSessionConfig, stopOnEntry: boolean): void {
    this.send({ type: 'debug_start', reqId: this.nextReqId++, config, stopOnEntry });
  }

  continueDebug(): void {
    this.send({ type: 'debug_continue', reqId: this.nextReqId++ });
  }

  pauseDebug(): void {
    this.send({ type: 'debug_pause', reqId: this.nextReqId++ });
  }

  stepInto(): void {
    this.send({ type: 'debug_step_into', reqId: this.nextReqId++ });
  }

  stepOver(): void {
    this.send({ type: 'debug_step_over', reqId: this.nextReqId++ });
  }

  stepOut(): void {
    this.send({ type: 'debug_step_out', reqId: this.nextReqId++ });
  }

  stepInstr(): void {
    this.send({ type: 'debug_step_instr', reqId: this.nextReqId++ });
  }

  stepBack(granularity: 'line' | 'instr' = 'line'): void {
    this.send({ type: 'debug_step_back', reqId: this.nextReqId++, granularity });
  }

  seekStep(step: number): void {
    this.send({ type: 'debug_seek_step', reqId: this.nextReqId++, step });
  }

  restartDebug(config?: DebugSessionConfig, stopOnEntry = true): void {
    this.send({ type: 'debug_restart', reqId: this.nextReqId++, config, stopOnEntry });
  }

  setBreakpoints(breakpoints: Breakpoint[]): void {
    this.send({ type: 'debug_set_breakpoints', reqId: this.nextReqId++, breakpoints });
  }

  /** Hard-terminates the worker immediately (for Stop / infinite-loop cancel). */
  terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.fallbackEngine = null;
  }
}
