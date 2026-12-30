import { describe, expect, it } from 'vitest';
import type { CoreCompileOutput, CoreDebugVM } from './coreAdapter';
import { InspectorEngine, type InspectorCoreDriver } from './engine';
import type { DebugSessionConfig } from './protocol';

interface MockStepState {
  step: number;
  pc: number;
  fn: string;
  file: string;
  line: number;
  frames: Array<{
    index: number;
    fn: string;
    file: string;
    pc: number;
    line: number;
    stackBase: number;
    locals: Array<{ name: string; value: unknown }>;
    upvalues: Array<{ name: string; value: unknown }>;
  }>;
  stack: unknown[];
  handlers: Array<{
    id: number;
    effect: string;
    ops: string[];
    frameIndex: number;
    stackDepth: number;
    hasReturnClause: boolean;
  }>;
  heap: Array<{ id: number; kind: string; size: number; preview: string }>;
  stdout: string;
  status?: 'paused' | 'halted' | 'error';
  value?: unknown;
  error?: { kind: string; code: string; message: string; file: string; line: number };
  event?: Record<string, unknown>;
}

/**
 * Deterministic multi-step mock driver exercising a genuine algebraic effect
 * program (handle -> call -> perform Ask.ask -> capture k -> multi-shot resume).
 */
function createScriptedDriver(script: MockStepState[]): InspectorCoreDriver {
  return {
    hasRuntime: () => true,
    compile(files, entry, revision): CoreCompileOutput {
      return {
        raw: { ok: true },
        program: { id: 'prog-1' },
        snapshot: {
          revision,
          ok: true,
          entry,
          files: Object.keys(files),
          diagnostics: [],
          tokensByFile: {},
          astByFile: {},
          bindings: [],
          hoverByNodeId: {},
          trace: [],
          chunks: [
            {
              id: 0,
              name: '<main>',
              file: entry,
              arity: 0,
              localsCount: 1,
              upvaluesCount: 0,
              constants: ['"n"'],
              rows: [
                { pc: 0, op: 'PUSH_HANDLER', category: 'effect', operands: 'Ask', text: 'PUSH_HANDLER Ask', file: entry, line: 4 },
                { pc: 1, op: 'CALL', category: 'call', operands: 'program', text: 'CALL program', file: entry, line: 4 },
                { pc: 2, op: 'RET', category: 'call', operands: '', text: 'RET', file: entry, line: 7 },
              ],
            },
          ],
          passes: [],
          stages: {
            source: { available: true, ok: true, count: 1 },
            tokens: { available: true, ok: true, count: 10 },
            ast: { available: true, ok: true, count: 5 },
            types: { available: true, ok: true, count: 2 },
            bytecode: { available: true, ok: true, count: 3 },
          },
          hasCompiler: true,
          hasRuntime: true,
        },
      };
    },
    createVM(_program, opts): CoreDebugVM {
      let idx = 0;
      const listeners: Array<(ev: unknown) => void> = [];
      if (opts.onEvent) listeners.push(opts.onEvent);

      const cur = () => script[Math.min(idx, script.length - 1)]!;

      const vm: CoreDebugVM = {
        get stepCount() {
          return cur().step;
        },
        get halted() {
          return cur().status === 'halted';
        },
        onEvent(cb) {
          // Avoid double-registration if passed in opts
          if (cb !== opts.onEvent) listeners.push(cb);
        },
        step() {
          if (idx < script.length - 1) {
            idx += 1;
            const st = cur();
            if (st.event) {
              for (const l of listeners) l({ ...st.event, step: st.step });
            }
          }
        },
        snapshot() {
          return cur();
        },
      };
      return vm;
    },
  };
}

const EFFECT_SCRIPT: MockStepState[] = [
  {
    step: 0,
    pc: 0,
    fn: '<main>',
    file: 'main.fg',
    line: 4,
    frames: [{ index: 0, fn: '<main>', file: 'main.fg', pc: 0, line: 4, stackBase: 0, locals: [], upvalues: [] }],
    stack: [],
    handlers: [],
    heap: [],
    stdout: '',
  },
  {
    step: 1,
    pc: 1,
    fn: '<main>',
    file: 'main.fg',
    line: 4,
    frames: [{ index: 0, fn: '<main>', file: 'main.fg', pc: 1, line: 4, stackBase: 0, locals: [], upvalues: [] }],
    stack: [],
    handlers: [{ id: 1, effect: 'Ask', ops: ['Ask.ask'], frameIndex: 0, stackDepth: 0, hasReturnClause: true }],
    heap: [],
    stdout: '',
    event: { kind: 'handler_push', effect: 'Ask', handlerId: 1, file: 'main.fg', line: 4 },
  },
  {
    step: 2,
    pc: 0,
    fn: 'program',
    file: 'main.fg',
    line: 2,
    frames: [
      { index: 0, fn: '<main>', file: 'main.fg', pc: 1, line: 4, stackBase: 0, locals: [], upvalues: [] },
      { index: 1, fn: 'program', file: 'main.fg', pc: 0, line: 2, stackBase: 0, locals: [{ name: 'prompt', value: 'n' }], upvalues: [] },
    ],
    stack: ['n'],
    handlers: [{ id: 1, effect: 'Ask', ops: ['Ask.ask'], frameIndex: 0, stackDepth: 0, hasReturnClause: true }],
    heap: [{ id: 1, kind: 'string', size: 2, preview: '"n"' }],
    stdout: '',
  },
  {
    step: 3,
    pc: 1,
    fn: 'handle#Ask',
    file: 'main.fg',
    line: 5,
    frames: [
      { index: 0, fn: '<main>', file: 'main.fg', pc: 1, line: 4, stackBase: 0, locals: [], upvalues: [] },
      { index: 1, fn: 'handle#Ask', file: 'main.fg', pc: 1, line: 5, stackBase: 0, locals: [{ name: 'p', value: 'n' }], upvalues: [] },
    ],
    stack: [{ kind: 'continuation', id: 7, text: '<continuation k#7>' }],
    handlers: [{ id: 1, effect: 'Ask', ops: ['Ask.ask'], frameIndex: 0, stackDepth: 0, hasReturnClause: true }],
    heap: [{ id: 7, kind: 'continuation', size: 8, preview: 'k#7 (program)' }],
    stdout: '',
    event: {
      kind: 'perform',
      effect: 'Ask',
      op: 'ask',
      args: ['n'],
      searched: [1],
      found: 1,
      continuationId: 7,
      captured: { frames: [{ fn: 'program', pc: 1, line: 2, localsCount: 1 }], stackSlots: 1 },
      file: 'main.fg',
      line: 2,
    },
  },
  {
    step: 4,
    pc: 2,
    fn: 'program',
    file: 'main.fg',
    line: 2,
    frames: [
      { index: 0, fn: '<main>', file: 'main.fg', pc: 1, line: 4, stackBase: 0, locals: [], upvalues: [] },
      { index: 1, fn: 'program', file: 'main.fg', pc: 2, line: 2, stackBase: 0, locals: [{ name: 'prompt', value: 'n' }], upvalues: [] },
    ],
    stack: [10],
    handlers: [{ id: 1, effect: 'Ask', ops: ['Ask.ask'], frameIndex: 0, stackDepth: 0, hasReturnClause: true }],
    heap: [{ id: 7, kind: 'continuation', size: 8, preview: 'k#7 (program)' }],
    stdout: 'resumed\n',
    event: {
      kind: 'resume',
      effect: 'Ask',
      op: 'ask',
      continuationId: 7,
      value: 10,
      resumeCount: 1,
      file: 'main.fg',
      line: 5,
    },
  },
  {
    step: 5,
    pc: 2,
    fn: '<main>',
    file: 'main.fg',
    line: 7,
    frames: [{ index: 0, fn: '<main>', file: 'main.fg', pc: 2, line: 7, stackBase: 0, locals: [{ name: 'r', value: 22 }], upvalues: [] }],
    stack: [22],
    handlers: [],
    heap: [],
    stdout: 'resumed\n',
    status: 'halted',
    value: 22,
  },
];

const BASE_CONFIG: DebugSessionConfig = {
  files: { 'main.fg': 'effect Ask { ask(String) -> Int }\nfn program() = perform Ask.ask("n") + 1\n' },
  entry: 'main.fg',
  settings: { maxSteps: 10000, maxHeap: 10000, seed: 42 },
  stdin: '',
  breakpoints: [],
};

describe('InspectorEngine', () => {
  it('captures perform handler search, continuation segment, resume count, and deterministic time-travel', () => {
    const engine = new InspectorEngine(createScriptedDriver(EFFECT_SCRIPT));

    const s0 = engine.start(BASE_CONFIG, true);
    expect(s0.status).toBe('paused');
    expect(s0.step).toBe(0);
    expect(s0.fn).toBe('<main>');

    // Step through to perform (step 3)
    engine.stepInstr();
    engine.stepInstr();
    const s3 = engine.stepInstr();
    expect(s3.step).toBe(3);
    expect(s3.activeEffectEvent?.kind).toBe('perform');
    expect(s3.activeEffectEvent?.matchedHandler).toBe(1);
    expect(s3.handlers[0]?.status).toBe('matched');
    expect(s3.continuations).toHaveLength(1);
    expect(s3.continuations[0]?.capturedFrames[0]?.fn).toBe('program');
    expect(s3.continuations[0]?.resumeCount).toBe(0);

    // Step to resume (step 4)
    const s4 = engine.stepInstr();
    expect(s4.activeEffectEvent?.kind).toBe('resume');
    expect(s4.continuations[0]?.resumeCount).toBe(1);
    expect(s4.continuations[0]?.reinstalled).toBe(true);
    expect(s4.stdout).toBe('resumed\n');

    // Step to halt (step 5)
    const s5 = engine.stepInstr();
    expect(s5.status).toBe('halted');
    expect(s5.value?.text).toBe('22');
    expect(s5.maxReachedStep).toBe(5);

    // Deterministic time-travel back to step 2 (inside program before perform)
    const rewound = engine.seekStep(2);
    expect(rewound.status).toBe('paused');
    expect(rewound.step).toBe(2);
    expect(rewound.fn).toBe('program');
    expect(rewound.maxReachedStep).toBe(5);
    expect(rewound.stdout).toBe('');
    expect(rewound.continuations).toHaveLength(0);

    // Step back 1 instruction to step 1
    const back1 = engine.stepBack('instr');
    expect(back1.step).toBe(1);
    expect(back1.handlers).toHaveLength(1);
  });

  it('pauses at enabled gutter breakpoints during continue and supports stepBack by line', () => {
    const engine = new InspectorEngine(createScriptedDriver(EFFECT_SCRIPT));
    engine.start({ ...BASE_CONFIG, breakpoints: [{ file: 'main.fg', line: 5, enabled: true }] }, true);

    const { snapshot, moreWork } = engine.continueSlice(100);
    expect(moreWork).toBe(false);
    expect(snapshot.status).toBe('paused');
    expect(snapshot.stopReason).toBe('breakpoint');
    expect(snapshot.line).toBe(5);
    expect(snapshot.step).toBe(3);

    const prevLine = engine.stepBack('line');
    expect(prevLine.line).toBe(2);
    expect(prevLine.step).toBe(2);
  });

  it('marks faulting frame on runtime error and allows stepping back out of the error', () => {
    const errorScript: MockStepState[] = [
      EFFECT_SCRIPT[0]!,
      {
        step: 1,
        pc: 1,
        fn: 'boom',
        file: 'main.fg',
        line: 9,
        frames: [
          { index: 0, fn: '<main>', file: 'main.fg', pc: 0, line: 4, stackBase: 0, locals: [], upvalues: [] },
          { index: 1, fn: 'boom', file: 'main.fg', pc: 1, line: 9, stackBase: 0, locals: [{ name: 'd', value: 0 }], upvalues: [] },
        ],
        stack: [1, 0],
        handlers: [],
        heap: [],
        stdout: '',
        status: 'error',
        error: { kind: 'DivisionByZero', code: 'E0501', message: 'division by zero', file: 'main.fg', line: 9 },
      },
    ];
    const engine = new InspectorEngine(createScriptedDriver(errorScript));
    engine.start(BASE_CONFIG, true);
    const errSnap = engine.stepInstr();
    expect(errSnap.status).toBe('error');
    expect(errSnap.error?.code).toBe('E0501');
    expect(errSnap.frames[1]?.isFaulting).toBe(true);

    const recovered = engine.stepBack('instr');
    expect(recovered.status).toBe('paused');
    expect(recovered.step).toBe(0);
    expect(recovered.error).toBeUndefined();
  });
});
