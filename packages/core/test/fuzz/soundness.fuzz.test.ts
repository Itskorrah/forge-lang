// Type-soundness fuzzing & targeted HM/effects soundness probes.
// Core invariant:
//   (1) Well-typed programs must NEVER hit VM type confusion or JS runtime crashes.
//   (2) Unsound programs (value-restriction holes, occurs-check cycles, bad resume types,
//       function equality, guarded non-exhaustiveness, bad record updates, etc.) must be
//       rejected cleanly by the type checker.

import { describe, expect, it } from 'vitest';
import {
  assertHostIntegrityUnchanged,
  assertValidDiagnostic,
  checkSoundnessViolation,
  loadCapabilities,
  shouldRequire,
  snapshotHostIntegrity,
} from './api.js';
import { generateGrammarProgram, generateWellTypedProgram } from './generators.js';
import { Rng, getFuzzIters, getFuzzSeed } from './prng.js';

const SEED = getFuzzSeed();
const ITERS = Math.min(getFuzzIters(50), 100);

describe('type soundness probes', () => {
  it('generated well-typed programs compile cleanly and execute without VM type confusion', async () => {
    const caps = await loadCapabilities();
    if (!caps.compile || !caps.run) {
      if (shouldRequire('runtime')) throw new Error('compile/run missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x8001);
    const hostBefore = snapshotHostIntegrity();

    for (let i = 0; i < ITERS; i++) {
      const src = generateWellTypedProgram(rng, { maxDepth: 3 });
      const file = `typed_${i}.fg`;
      const comp = caps.compile({ [file]: src }, file);
      for (const d of comp.diagnostics) {
        assertValidDiagnostic(d, { [file]: src }, `typed-compile(${file})`);
      }
      expect(
        comp.ok,
        `${file}: well-typed generated program rejected by checker:\n${JSON.stringify(comp.diagnostics, null, 2)}\n---\n${src}`,
      ).toBe(true);

      const res = caps.run({ [file]: src }, file, {
        maxSteps: 60_000,
        maxHeap: 60_000,
        maxDepth: 128,
        seed: 100 + i,
      });
      const violation = checkSoundnessViolation(res);
      expect(violation, `${file}: ${violation ?? ''}\n---\n${src}`).toBeNull();
    }

    assertHostIntegrityUnchanged(hostBefore, 'well-typed fuzz run');
  });

  it('random grammar programs accepted by checker never cause VM type confusion or host crashes', async () => {
    const caps = await loadCapabilities();
    if (!caps.compile || !caps.run) {
      if (shouldRequire('runtime')) throw new Error('compile/run missing');
      return;
    }

    const rng = new Rng(SEED ^ 0x8002);
    const hostBefore = snapshotHostIntegrity();

    for (let i = 0; i < ITERS; i++) {
      const src = generateGrammarProgram(rng, { maxDepth: 3, includeComments: false });
      const file = `rand_sound_${i}.fg`;
      const comp = caps.compile({ [file]: src }, file);
      for (const d of comp.diagnostics) {
        assertValidDiagnostic(d, { [file]: src }, `rand-compile(${file})`);
      }
      if (!comp.ok) continue;

      // If the type checker accepted this random program, executing it MUST be sound!
      const res = caps.run({ [file]: src }, file, {
        maxSteps: 10_000,
        maxHeap: 10_000,
        maxDepth: 64,
        seed: 1,
      });
      const violation = checkSoundnessViolation(res);
      expect(violation, `${file}: accepted by checker but hit VM unsafety!\n${violation ?? ''}\n---\n${src}`).toBeNull();
    }

    assertHostIntegrityUnchanged(hostBefore, 'random soundness fuzz run');
  });

  it('rejects classic HM, record, match, and algebraic-effect soundness holes', async () => {
    const caps = await loadCapabilities();
    if (!caps.compile) {
      if (shouldRequire('types')) throw new Error('compile/check missing');
      return;
    }

    const mustReject: Array<{ name: string; files: Record<string, string>; entry?: string }> = [
      {
        name: 'value_restriction_mutable_option',
        files: {
          'main.fg': `fn bad() -> String {
  var cell = None
  cell = Some(42)
  match cell {
    Some(s) => s ++ "!",
    None => "",
  }
}
bad()
`,
        },
      },
      {
        name: 'value_restriction_mutable_poly_fn',
        files: {
          'main.fg': `fn bad() -> Int {
  var f = fn(x) => x
  let a: Int = f(1)
  let b: String = f("hi")
  f = fn(n: Int) -> Int => n + 1
  a
}
bad()
`,
        },
      },
      {
        name: 'occurs_check_self_application',
        files: { 'main.fg': `fn omega(x) = x(x)\n` },
      },
      {
        name: 'occurs_check_infinite_list',
        files: { 'main.fg': `fn inf(x) = [x] == x\n` },
      },
      {
        name: 'outer_var_wrong_generalization',
        files: {
          'main.fg': `fn bad(x) {
  let y = x
  let a = y + 1
  let b = y ++ "!"
  (a, b)
}
`,
        },
      },
      {
        name: 'assign_to_immutable_let',
        files: {
          'main.fg': `fn f() {
  let x = 1
  x = 2
}
`,
        },
      },
      {
        name: 'assign_wrong_type_to_var',
        files: {
          'main.fg': `fn f() {
  var x = 1
  x = "nope"
}
`,
        },
      },
      {
        name: 'int_float_mix_arith',
        files: { 'main.fg': `let x = 1 + 2.0\n` },
      },
      {
        name: 'int_float_mix_list',
        files: { 'main.fg': `let xs = [1, 2.0]\n` },
      },
      {
        name: 'fn_direct_equality',
        files: { 'main.fg': `let eq = (fn(x: Int) => x) == (fn(x: Int) => x)\n` },
      },
      {
        name: 'fn_nested_list_equality',
        files: { 'main.fg': `let eq = [fn(x: Int) => x] == [fn(x: Int) => x]\n` },
      },
      {
        name: 'match_guard_not_exhaustive',
        files: {
          'main.fg': `type Coin = | Heads | Tails
fn f(c: Coin) -> Int = match c {
  Heads if false => 1,
  Tails => 2,
}
`,
        },
      },
      {
        name: 'match_missing_variant',
        files: {
          'main.fg': `type RGB = | R | G | B
fn f(c: RGB) -> Int = match c {
  R => 1,
  G => 2,
}
`,
        },
      },
      {
        name: 'record_update_wrong_field_type',
        files: {
          'main.fg': `type Pt = { x: Float, y: Float }
let p = Pt { x: 1.0, y: 2.0 }
let q = { p with x: "bad" }
`,
        },
      },
      {
        name: 'record_update_unknown_field',
        files: {
          'main.fg': `type Pt = { x: Float, y: Float }
let p = Pt { x: 1.0, y: 2.0 }
let q = { p with z: 3.0 }
`,
        },
      },
      {
        name: 'effect_perform_wrong_arg_type',
        files: {
          'main.fg': `effect Ask { ask(String) -> Int }
fn f() -> Int = perform Ask.ask(42)
`,
        },
      },
      {
        name: 'effect_resume_wrong_arg_type',
        files: {
          'main.fg': `effect Ask { ask(String) -> Int }
let r = handle (perform Ask.ask("hi") + 1) {
  Ask.ask(p) => resume("not_an_int"),
}
`,
        },
      },
      {
        name: 'effect_resume_return_type_mismatch',
        files: {
          'main.fg': `effect Ask { ask(String) -> Int }
let r = handle (perform Ask.ask("hi") + 1) {
  Ask.ask(p) => resume(1) ++ "wrong",
  return(v) => v,
}
`,
        },
      },
      {
        name: 'effect_handler_clause_return_mismatch',
        files: {
          'main.fg': `effect Ask { ask(String) -> Int }
let r = handle (perform Ask.ask("hi") + 1) {
  Ask.ask(p) => "string_not_int",
  return(v) => v,
}
`,
        },
      },
      {
        name: 'module_import_cycle',
        files: {
          'a.fg': `use b\nfn fa() -> Int = b.fb()\n`,
          'b.fg': `use a\nfn fb() -> Int = a.fa()\n`,
        },
        entry: 'a.fg',
      },
    ];

    for (const tc of mustReject) {
      const entry = tc.entry ?? 'main.fg';
      const comp = caps.compile(tc.files, entry);
      for (const d of comp.diagnostics) {
        assertValidDiagnostic(d, tc.files, `mustReject(${tc.name})`);
      }
      expect(
        comp.ok,
        `SOUNDNESS HOLE: "${tc.name}" compiled cleanly when it MUST be rejected!`,
      ).toBe(false);
    }
  });
});
