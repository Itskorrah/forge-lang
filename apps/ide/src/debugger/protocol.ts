import type {
  Breakpoint,
  CompileSnapshot,
  InspectorSettings,
  VmSnapshot,
} from './types';

export interface DebugSessionConfig {
  files: Record<string, string>;
  entry: string;
  settings: InspectorSettings;
  stdin: string;
  breakpoints: Breakpoint[];
}

export type WorkerRequest =
  | {
      type: 'compile';
      reqId: number;
      files: Record<string, string>;
      entry: string;
    }
  | {
      type: 'debug_start';
      reqId: number;
      config: DebugSessionConfig;
      /** If true, start paused at step 0; if false, run until breakpoint/end/error. */
      stopOnEntry: boolean;
    }
  | {
      type: 'debug_continue';
      reqId: number;
    }
  | {
      type: 'debug_pause';
      reqId: number;
    }
  | {
      type: 'debug_step_into';
      reqId: number;
    }
  | {
      type: 'debug_step_over';
      reqId: number;
    }
  | {
      type: 'debug_step_out';
      reqId: number;
    }
  | {
      type: 'debug_step_instr';
      reqId: number;
    }
  | {
      type: 'debug_step_back';
      reqId: number;
      /** `'line'` steps back to previous source line; `'instr'` steps back 1 VM step. */
      granularity?: 'line' | 'instr';
    }
  | {
      type: 'debug_seek_step';
      reqId: number;
      step: number;
    }
  | {
      type: 'debug_restart';
      reqId: number;
      config?: DebugSessionConfig;
      stopOnEntry?: boolean;
    }
  | {
      type: 'debug_set_breakpoints';
      reqId: number;
      breakpoints: Breakpoint[];
    };

export type WorkerResponse =
  | {
      type: 'compiled';
      reqId: number;
      snapshot: CompileSnapshot;
    }
  | {
      type: 'vm_state';
      reqId: number;
      snapshot: VmSnapshot;
    }
  | {
      type: 'worker_error';
      reqId: number;
      message: string;
    };
