/// <reference lib="webworker" />
import { InspectorEngine } from './engine';
import type { WorkerRequest, WorkerResponse } from './protocol';

const engine = new InspectorEngine();
let running = false;
let runReqId = 0;
let sliceTimer: ReturnType<typeof setTimeout> | null = null;

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

function stopLoop(): void {
  running = false;
  if (sliceTimer !== null) {
    clearTimeout(sliceTimer);
    sliceTimer = null;
  }
}

function pumpContinue(): void {
  if (!running) return;
  try {
    const { snapshot, moreWork } = engine.continueSlice(1500);
    post({ type: 'vm_state', reqId: runReqId, snapshot });
    if (moreWork && running) {
      sliceTimer = setTimeout(pumpContinue, 0);
    } else {
      stopLoop();
    }
  } catch (err) {
    stopLoop();
    post({
      type: 'worker_error',
      reqId: runReqId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    switch (req.type) {
      case 'compile': {
        const snapshot = engine.compile(req.files, req.entry);
        post({ type: 'compiled', reqId: req.reqId, snapshot });
        break;
      }
      case 'debug_start': {
        stopLoop();
        const snapshot = engine.start(req.config, req.stopOnEntry);
        post({ type: 'vm_state', reqId: req.reqId, snapshot });
        if (!req.stopOnEntry && snapshot.status === 'running') {
          running = true;
          runReqId = req.reqId;
          sliceTimer = setTimeout(pumpContinue, 0);
        }
        break;
      }
      case 'debug_continue': {
        stopLoop();
        running = true;
        runReqId = req.reqId;
        pumpContinue();
        break;
      }
      case 'debug_pause': {
        stopLoop();
        const snapshot = engine.pause();
        post({ type: 'vm_state', reqId: req.reqId, snapshot });
        break;
      }
      case 'debug_step_into': {
        stopLoop();
        post({ type: 'vm_state', reqId: req.reqId, snapshot: engine.stepInto() });
        break;
      }
      case 'debug_step_over': {
        stopLoop();
        post({ type: 'vm_state', reqId: req.reqId, snapshot: engine.stepOver() });
        break;
      }
      case 'debug_step_out': {
        stopLoop();
        post({ type: 'vm_state', reqId: req.reqId, snapshot: engine.stepOut() });
        break;
      }
      case 'debug_step_instr': {
        stopLoop();
        post({ type: 'vm_state', reqId: req.reqId, snapshot: engine.stepInstr() });
        break;
      }
      case 'debug_step_back': {
        stopLoop();
        post({
          type: 'vm_state',
          reqId: req.reqId,
          snapshot: engine.stepBack(req.granularity ?? 'line'),
        });
        break;
      }
      case 'debug_seek_step': {
        stopLoop();
        post({
          type: 'vm_state',
          reqId: req.reqId,
          snapshot: engine.seekStep(req.step),
        });
        break;
      }
      case 'debug_restart': {
        stopLoop();
        post({
          type: 'vm_state',
          reqId: req.reqId,
          snapshot: engine.restart(req.config, req.stopOnEntry ?? true),
        });
        break;
      }
      case 'debug_set_breakpoints': {
        post({
          type: 'vm_state',
          reqId: req.reqId,
          snapshot: engine.setBreakpoints(req.breakpoints),
        });
        break;
      }
    }
  } catch (err) {
    stopLoop();
    post({
      type: 'worker_error',
      reqId: req.reqId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
