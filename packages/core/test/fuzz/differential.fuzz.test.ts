// Differential & determinism property tests:
// 1. Optimizer ON vs OFF must produce identical ok, stdout, value, and error code.
// 2. Repeated runs with identical seed/stdin must be bit-for-bit deterministic.
// 3. Different seeds must actually vary Random.int output.
// 4. Debugger VM single-stepping and runToStep(k) time-travel must match run().

import { describe, expect, it } from 'vitest';
import {
  canonicalValue,
  extractErrorText,
  loadCapabilities,
  shouldRequire,
} from './api.js';
import { SEED_PROGRAMS, generateWellTypedProgram } from './generators.js';
import { Rng, getFuzzIters, getFuzzSeed } from './prng.js';

const SEED = getFuzzSeed();
const ITERS = Math.min(getFuzzIters(40), 80);

describe('differential testing & determinism', () => {
  it('optimizer ON vs OFF produces identical results on seed and generated programs', async () => {
    const caps = await loadCapabilities();
    if (!caps.run) {
      if (shouldRequire('runtime')) throw new Error('run() missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x7001);
    const programs: Array<{ name: string; src: string }> = SEED_PROGRAMS.map((src, i) => ({
      name: `seed_${i}`,
      src,
    }));
    for (let i = 0; i < ITERS; i++) {
      programs.push({
        name: `opt_${i}`,
        src: generateWellTypedProgram(rng, { maxDepth: 3 }),
      });
    }

    for (const { name, src } of programs) {
      const baseOpts = { maxSteps: 80_000, maxHeap: 80_000, maxDepth: 128, seed: 1337 };
      const rOpt = caps.run({ 'main.fg': src }, 'main.fg', { ...baseOpts, optimize: true });
      const rNoOpt = caps.run({ 'main.fg': src }, 'main.fg', { ...baseOpts, optimize: false });

      expect(rOpt.ok, `${name}: ok differs opt=${rOpt.ok} noOpt=${rNoOpt.ok}`).toBe(rNoOpt.ok);
      expect(rOpt.stdout, `${name}: stdout differs between opt ON and OFF`).toBe(rNoOpt.stdout);
      expect(canonicalValue(rOpt.value), `${name}: value differs between opt ON and OFF`).toBe(
        canonicalValue(rNoOpt.value),
      );
      if (!rOpt.ok || !rNoOpt.ok) {
        expect(extractErrorText(rOpt).code, `${name}: error code differs`).toBe(
          extractErrorText(rNoOpt).code,
        );
      }
    }
  });

  it('execution is strictly deterministic across repeated runs (incl. Random & Clock)', async () => {
    const caps = await loadCapabilities();
    if (!caps.run) {
      if (shouldRequire('runtime')) throw new Error('run() missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x7002);
    const programs: Array<{ name: string; src: string }> = [
      {
        name: 'host_effects',
        src: `let a = perform Random.int(1, 10000)
let b = perform Random.int(1, 10000)
let t1 = perform Clock.now()
let t2 = perform Clock.now()
print("{a},{b},{t1},{t2}")
(a, b, t1, t2)
`,
      },
      ...Array.from({ length: Math.min(ITERS, 25) }, (_, i) => ({
        name: `det_${i}`,
        src: generateWellTypedProgram(rng, { includeEffects: true, includeHostEffects: true, maxDepth: 3 }),
      })),
    ];

    for (const { name, src } of programs) {
      const opts = { maxSteps: 80_000, maxHeap: 80_000, maxDepth: 128, seed: 98765 };
      const a = caps.run({ 'main.fg': src }, 'main.fg', opts);
      const b = caps.run({ 'main.fg': src }, 'main.fg', opts);

      expect(a.ok, `${name}: nondeterministic ok`).toBe(b.ok);
      expect(a.stdout, `${name}: nondeterministic stdout`).toBe(b.stdout);
      expect(canonicalValue(a.value), `${name}: nondeterministic value`).toBe(
        canonicalValue(b.value),
      );
      if (a.stats && b.stats) {
        expect(a.stats.steps, `${name}: nondeterministic step count`).toBe(b.stats.steps);
        expect(a.stats.maxDepth, `${name}: nondeterministic maxDepth`).toBe(b.stats.maxDepth);
        expect(a.stats.heap, `${name}: nondeterministic heap`).toBe(b.stats.heap);
      }
    }

    // Seed sensitivity: different seeds should not produce the exact same 10-draw sequence
    const randProg = `var i = 0
var out = ""
while i < 10 {
  out = out ++ "{perform Random.int(0, 1000000)},"
  i = i + 1
}
out
`;
    const rSeed1 = caps.run({ 'main.fg': randProg }, 'main.fg', { seed: 1, maxSteps: 20_000 });
    const rSeed2 = caps.run({ 'main.fg': randProg }, 'main.fg', { seed: 2, maxSteps: 20_000 });
    if (rSeed1.ok && rSeed2.ok) {
      expect(canonicalValue(rSeed1.value)).not.toBe(canonicalValue(rSeed2.value));
    }
  });

  it('debugger VM stepping and runToStep(n) time-travel stay consistent with run()', async () => {
    const caps = await loadCapabilities();
    if (!caps.compile || !caps.run || !caps.createVM) {
      if (shouldRequire('runtime')) throw new Error('compile/run/createVM missing');
      return;
    }

    const src = SEED_PROGRAMS[5]!; // multi-shot Choose effect
    const comp = caps.compile({ 'main.fg': src }, 'main.fg');
    if (!comp.ok || !comp.program) {
      throw new Error(`Multi-shot seed program failed to compile: ${JSON.stringify(comp.diagnostics)}`);
    }

    const runRes = caps.run({ 'main.fg': src }, 'main.fg', {
      maxSteps: 50_000,
      maxHeap: 50_000,
      seed: 7,
    });
    expect(runRes.ok).toBe(true);

    const vm = caps.createVM(comp.program, { maxSteps: 50_000, maxHeap: 50_000, seed: 7 });
    if (typeof vm.step !== 'function' || typeof vm.snapshot !== 'function') return;

    // Record snapshots at selected step counts while single-stepping
    const checkpoints = new Map<number, string>();
    let steps = 0;
    const maxLoop = 20_000;
    while (steps < maxLoop) {
      const snap = vm.snapshot();
      if (steps % 7 === 0) {
        checkpoints.set(steps, canonicalValue(snap));
      }
      const status = vm.step();
      steps++;
      if (
        status === false ||
        (status &&
          typeof status === 'object' &&
          ((status as Record<string, unknown>)['done'] === true ||
            (status as Record<string, unknown>)['status'] === 'halted' ||
            (status as Record<string, unknown>)['status'] === 'error'))
      ) {
        break;
      }
    }

    const finalSnap = vm.snapshot();
    if (typeof finalSnap['stdout'] === 'string') {
      expect(finalSnap['stdout']).toBe(runRes.stdout);
    }

    // Verify deterministic time-travel via runToStep if available
    if (typeof vm.runToStep === 'function' && checkpoints.size > 0) {
      for (const [targetStep, expectedSnap] of checkpoints) {
        vm.runToStep(targetStep);
        const rewound = canonicalValue(vm.snapshot());
        expect(rewound, `runToStep(${targetStep}) diverged from forward execution`).toBe(
          expectedSnap,
        );
      }
    }
  });
});
