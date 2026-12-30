// Bytecode optimizer with recorded before/after disassembly per pass
// so the IDE Compiler Explorer can display pass diffs and benchmarks can compare opt on/off.

import type { Chunk, Constant, Instruction, Program } from './bytecode.js';
import { cloneProgram, isJumpOp, Op } from './bytecode.js';
import type { DisasmRow } from './disasm.js';
import { disasmChunk } from './disasm.js';

export interface ChunkOptDiff {
  chunkId: number;
  name: string;
  file: string;
  changed: boolean;
  before: DisasmRow[];
  after: DisasmRow[];
}

export interface OptPassRecord {
  name: string;
  description: string;
  changed: boolean;
  instructionsBefore: number;
  instructionsAfter: number;
  chunks: ChunkOptDiff[];
}

export interface OptimizeOptions {
  enabled?: boolean;
  recordPasses?: boolean;
}

export interface OptimizeResult {
  program: Program;
  passes: OptPassRecord[];
}

type PassFn = (chunk: Chunk) => boolean;

const PASSES: { name: string; description: string; run: PassFn }[] = [
  {
    name: 'constant-folding',
    description: 'Fold constant arithmetic, comparisons, boolean negations, and constant branches.',
    run: passConstantFolding,
  },
  {
    name: 'peephole',
    description: 'Thread jump chains, drop fallthrough jumps, fuse NOT+branch, and eliminate pure push+POP pairs.',
    run: passPeephole,
  },
  {
    name: 'dead-code-elim',
    description: 'Remove instructions unreachable from chunk entry via control-flow graph analysis.',
    run: passDeadCodeElim,
  },
];

export function optimizeProgram(
  input: Program,
  opts: OptimizeOptions = {},
): OptimizeResult {
  const enabled = opts.enabled ?? true;
  const recordPasses = opts.recordPasses ?? true;
  const program = cloneProgram(input);

  if (!enabled) {
    return { program, passes: [] };
  }

  const passes: OptPassRecord[] = [];
  for (const pass of PASSES) {
    const beforeRows = recordPasses
      ? program.chunks.map((c) => disasmChunk(c, program))
      : [];
    const instrBefore = countInstructions(program);

    let anyChanged = false;
    const changedFlags: boolean[] = [];
    for (const chunk of program.chunks) {
      const changed = pass.run(chunk);
      changedFlags.push(changed);
      if (changed) anyChanged = true;
    }

    const instrAfter = countInstructions(program);
    if (recordPasses) {
      const chunkDiffs: ChunkOptDiff[] = program.chunks.map((c, idx) => {
        const before = beforeRows[idx]!;
        const after = changedFlags[idx] ? disasmChunk(c, program) : before;
        return {
          chunkId: c.id,
          name: c.name,
          file: c.file,
          changed: changedFlags[idx]!,
          before,
          after,
        };
      });
      passes.push({
        name: pass.name,
        description: pass.description,
        changed: anyChanged,
        instructionsBefore: instrBefore,
        instructionsAfter: instrAfter,
        chunks: chunkDiffs,
      });
    }
  }

  return { program, passes };
}

function countInstructions(p: Program): number {
  let total = 0;
  for (const c of p.chunks) total += c.code.length;
  return total;
}

/** Compute the set of PCs that are jump targets within `chunk`. */
function findJumpTargets(code: readonly Instruction[]): Set<number> {
  const targets = new Set<number>();
  for (const ins of code) {
    if (isJumpOp(ins.op)) targets.add(ins.a);
  }
  return targets;
}

/**
 * Compact a chunk by keeping instructions where `keep[pc]` is true and remapping all jump targets.
 * Jump targets pointing to a removed instruction forward to the next kept instruction.
 */
function compactChunk(chunk: Chunk, keep: boolean[]): boolean {
  const n = chunk.code.length;
  let keptCount = 0;
  for (let i = 0; i < n; i++) if (keep[i]) keptCount++;
  if (keptCount === n) return false;

  const remap = new Array<number>(n + 1);
  let nextPc = 0;
  for (let i = 0; i < n; i++) {
    remap[i] = nextPc;
    if (keep[i]) nextPc++;
  }
  remap[n] = nextPc;

  const newCode: Instruction[] = [];
  const newSpans = [];
  const newLines: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    const ins = chunk.code[i]!;
    const mapped: Instruction = isJumpOp(ins.op)
      ? { op: ins.op, a: remap[ins.a] ?? nextPc, b: ins.b }
      : { op: ins.op, a: ins.a, b: ins.b };
    newCode.push(mapped);
    newSpans.push(chunk.spans[i]!);
    newLines.push(chunk.lines[i]!);
  }

  chunk.code = newCode;
  chunk.spans = newSpans;
  chunk.lines = newLines;
  return true;
}

function addConstant(chunk: Chunk, c: Constant): number {
  for (let i = 0; i < chunk.constants.length; i++) {
    const existing = chunk.constants[i]!;
    if (existing.kind !== c.kind) continue;
    if (
      (existing.kind === 'int' && c.kind === 'int' && existing.value === c.value) ||
      (existing.kind === 'float' &&
        c.kind === 'float' &&
        Object.is(existing.value, c.value)) ||
      (existing.kind === 'string' && c.kind === 'string' && existing.value === c.value)
    ) {
      return i;
    }
  }
  chunk.constants.push(c);
  return chunk.constants.length - 1;
}

type FoldVal =
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'string'; value: string };

function decodeConstInstr(chunk: Chunk, ins: Instruction): FoldVal | null {
  if (ins.op === Op.TRUE) return { kind: 'bool', value: true };
  if (ins.op === Op.FALSE) return { kind: 'bool', value: false };
  if (ins.op === Op.CONST) {
    const c = chunk.constants[ins.a];
    if (!c) return null;
    if (c.kind === 'int' || c.kind === 'float' || c.kind === 'string') return c;
  }
  return null;
}

function encodeFoldVal(chunk: Chunk, val: FoldVal): Instruction {
  if (val.kind === 'bool') {
    return { op: val.value ? Op.TRUE : Op.FALSE, a: 0, b: 0 };
  }
  const idx = addConstant(chunk, val);
  return { op: Op.CONST, a: idx, b: 0 };
}

function foldBinary(op: Op, a: FoldVal, b: FoldVal): FoldVal | null {
  if (a.kind === 'int' && b.kind === 'int') {
    let res: number;
    switch (op) {
      case Op.ADD:
        res = a.value + b.value;
        return Number.isSafeInteger(res) ? { kind: 'int', value: res === 0 ? 0 : res } : null;
      case Op.SUB:
        res = a.value - b.value;
        return Number.isSafeInteger(res) ? { kind: 'int', value: res === 0 ? 0 : res } : null;
      case Op.MUL:
        res = a.value * b.value;
        return Number.isSafeInteger(res) ? { kind: 'int', value: res === 0 ? 0 : res } : null;
      case Op.DIV:
        if (b.value === 0) return null;
        res = Math.trunc(a.value / b.value);
        return Number.isSafeInteger(res) ? { kind: 'int', value: res === 0 ? 0 : res } : null;
      case Op.MOD:
        if (b.value === 0) return null;
        res = a.value % b.value;
        return Number.isSafeInteger(res) ? { kind: 'int', value: res === 0 ? 0 : res } : null;
      case Op.EQ:
        return { kind: 'bool', value: a.value === b.value };
      case Op.NEQ:
        return { kind: 'bool', value: a.value !== b.value };
      case Op.LT:
        return { kind: 'bool', value: a.value < b.value };
      case Op.LE:
        return { kind: 'bool', value: a.value <= b.value };
      case Op.GT:
        return { kind: 'bool', value: a.value > b.value };
      case Op.GE:
        return { kind: 'bool', value: a.value >= b.value };
      default:
        return null;
    }
  }
  if (a.kind === 'float' && b.kind === 'float') {
    switch (op) {
      case Op.ADD:
        return { kind: 'float', value: a.value + b.value };
      case Op.SUB:
        return { kind: 'float', value: a.value - b.value };
      case Op.MUL:
        return { kind: 'float', value: a.value * b.value };
      case Op.DIV:
        if (b.value === 0) return null;
        return { kind: 'float', value: a.value / b.value };
      case Op.MOD:
        if (b.value === 0) return null;
        return { kind: 'float', value: a.value % b.value };
      case Op.EQ:
        return { kind: 'bool', value: a.value === b.value };
      case Op.NEQ:
        return { kind: 'bool', value: a.value !== b.value };
      case Op.LT:
        return { kind: 'bool', value: a.value < b.value };
      case Op.LE:
        return { kind: 'bool', value: a.value <= b.value };
      case Op.GT:
        return { kind: 'bool', value: a.value > b.value };
      case Op.GE:
        return { kind: 'bool', value: a.value >= b.value };
      default:
        return null;
    }
  }
  if (a.kind === 'bool' && b.kind === 'bool') {
    if (op === Op.EQ) return { kind: 'bool', value: a.value === b.value };
    if (op === Op.NEQ) return { kind: 'bool', value: a.value !== b.value };
  }
  if (a.kind === 'string' && b.kind === 'string') {
    // Only fold modest string concatenations so compile-time constants stay small
    if (op === Op.CONCAT && a.value.length + b.value.length <= 256) {
      return { kind: 'string', value: a.value + b.value };
    }
    if (op === Op.EQ) return { kind: 'bool', value: a.value === b.value };
    if (op === Op.NEQ) return { kind: 'bool', value: a.value !== b.value };
    if (op === Op.LT) return { kind: 'bool', value: a.value < b.value };
    if (op === Op.LE) return { kind: 'bool', value: a.value <= b.value };
    if (op === Op.GT) return { kind: 'bool', value: a.value > b.value };
    if (op === Op.GE) return { kind: 'bool', value: a.value >= b.value };
  }
  return null;
}

/** Pass 1: Constant folding & constant-condition branch simplification (iterated to fixed point). */
function passConstantFolding(chunk: Chunk): boolean {
  let everChanged = false;

  for (let iter = 0; iter < 16; iter++) {
    const code = chunk.code;
    const n = code.length;
    const targets = findJumpTargets(code);
    const keep = new Array<boolean>(n).fill(true);
    let roundChanged = false;

    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;

      // Pattern A: CONST a; CONST b; BINOP  (when i+1 and i+2 are not jump targets)
      if (i + 2 < n && !targets.has(i + 1) && !targets.has(i + 2)) {
        const va = decodeConstInstr(chunk, code[i]!);
        const vb = decodeConstInstr(chunk, code[i + 1]!);
        if (va && vb) {
          const folded = foldBinary(code[i + 2]!.op, va, vb);
          if (folded) {
            code[i] = encodeFoldVal(chunk, folded);
            keep[i + 1] = false;
            keep[i + 2] = false;
            roundChanged = true;
            i += 2;
            continue;
          }
        }
      }

      // Pattern B: CONST a; NEG / NOT  (when i+1 is not a jump target)
      if (i + 1 < n && !targets.has(i + 1)) {
        const va = decodeConstInstr(chunk, code[i]!);
        const next = code[i + 1]!;
        if (va && next.op === Op.NEG) {
          if (va.kind === 'int' && Number.isSafeInteger(-va.value)) {
            code[i] = encodeFoldVal(chunk, { kind: 'int', value: -va.value === 0 ? 0 : -va.value });
            keep[i + 1] = false;
            roundChanged = true;
            i += 1;
            continue;
          }
          if (va.kind === 'float') {
            code[i] = encodeFoldVal(chunk, { kind: 'float', value: -va.value });
            keep[i + 1] = false;
            roundChanged = true;
            i += 1;
            continue;
          }
        }
        if (va && va.kind === 'bool' && next.op === Op.NOT) {
          code[i] = encodeFoldVal(chunk, { kind: 'bool', value: !va.value });
          keep[i + 1] = false;
          roundChanged = true;
          i += 1;
          continue;
        }
        // Pattern C: TRUE/FALSE; JUMP_IF_FALSE / JUMP_IF_TRUE
        if (va && va.kind === 'bool' && next.op === Op.JUMP_IF_FALSE) {
          if (va.value) {
            // Always true -> branch never taken; remove both
            keep[i] = false;
            keep[i + 1] = false;
          } else {
            // Always false -> unconditional jump
            code[i] = { op: Op.JUMP, a: next.a, b: 0 };
            keep[i + 1] = false;
          }
          roundChanged = true;
          i += 1;
          continue;
        }
        if (va && va.kind === 'bool' && next.op === Op.JUMP_IF_TRUE) {
          if (!va.value) {
            keep[i] = false;
            keep[i + 1] = false;
          } else {
            code[i] = { op: Op.JUMP, a: next.a, b: 0 };
            keep[i + 1] = false;
          }
          roundChanged = true;
          i += 1;
          continue;
        }

        // Pattern D: Constant short-circuit `&&` / `||`:
        //   TRUE;  DUP; JUMP_IF_FALSE L; POP  -> (remove all 4; evaluate RHS)
        //   FALSE; DUP; JUMP_IF_FALSE L       -> FALSE; JUMP L
        //   FALSE; DUP; JUMP_IF_TRUE  L; POP  -> (remove all 4; evaluate RHS)
        //   TRUE;  DUP; JUMP_IF_TRUE  L       -> TRUE; JUMP L
        if (
          va &&
          va.kind === 'bool' &&
          next.op === Op.DUP &&
          i + 2 < n &&
          !targets.has(i + 2)
        ) {
          const br = code[i + 2]!;
          if (br.op === Op.JUMP_IF_FALSE) {
            if (va.value && i + 3 < n && !targets.has(i + 3) && code[i + 3]!.op === Op.POP) {
              keep[i] = false;
              keep[i + 1] = false;
              keep[i + 2] = false;
              keep[i + 3] = false;
              roundChanged = true;
              i += 3;
              continue;
            }
            if (!va.value) {
              keep[i + 1] = false;
              code[i + 2] = { op: Op.JUMP, a: br.a, b: 0 };
              roundChanged = true;
              i += 2;
              continue;
            }
          }
          if (br.op === Op.JUMP_IF_TRUE) {
            if (!va.value && i + 3 < n && !targets.has(i + 3) && code[i + 3]!.op === Op.POP) {
              keep[i] = false;
              keep[i + 1] = false;
              keep[i + 2] = false;
              keep[i + 3] = false;
              roundChanged = true;
              i += 3;
              continue;
            }
            if (va.value) {
              keep[i + 1] = false;
              code[i + 2] = { op: Op.JUMP, a: br.a, b: 0 };
              roundChanged = true;
              i += 2;
              continue;
            }
          }
        }
      }
    }

    if (compactChunk(chunk, keep)) roundChanged = true;
    if (!roundChanged) break;
    everChanged = true;
  }

  return everChanged;
}

function isPurePush(op: Op): boolean {
  return (
    op === Op.CONST ||
    op === Op.UNIT ||
    op === Op.TRUE ||
    op === Op.FALSE ||
    op === Op.DUP ||
    op === Op.GET_LOCAL ||
    op === Op.GET_UPVALUE
  );
}

/** Pass 2: Peephole optimizations + jump threading + fallthrough jump removal. */
function passPeephole(chunk: Chunk): boolean {
  let everChanged = false;

  for (let iter = 0; iter < 8; iter++) {
    const code = chunk.code;
    const n = code.length;
    const targets = findJumpTargets(code);
    const keep = new Array<boolean>(n).fill(true);
    let roundChanged = false;

    // 1. Jump-to-jump threading
    for (let i = 0; i < n; i++) {
      const ins = code[i]!;
      if (!isJumpOp(ins.op)) continue;
      let target = ins.a;
      let hops = 0;
      while (hops < 16 && target >= 0 && target < n && code[target]!.op === Op.JUMP) {
        const nextTarget = code[target]!.a;
        if (nextTarget === target) break; // self-loop guard
        target = nextTarget;
        hops++;
      }
      if (target !== ins.a) {
        code[i] = { op: ins.op, a: target, b: ins.b };
        roundChanged = true;
      }
    }

    // 2. Local instruction patterns
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const ins = code[i]!;

      // JUMP to the very next instruction -> eliminate
      if (ins.op === Op.JUMP && ins.a === i + 1) {
        keep[i] = false;
        roundChanged = true;
        continue;
      }

      if (i + 1 < n && !targets.has(i + 1)) {
        const next = code[i + 1]!;

        // Pure push immediately followed by POP -> eliminate both
        // Note: CONST of a huge string still allocates heap, so only eliminate non-allocating pushes
        // (CONST int/float, UNIT, TRUE, FALSE, DUP, GET_LOCAL, GET_UPVALUE).
        if (isPurePush(ins.op) && next.op === Op.POP) {
          const isAllocatingString =
            ins.op === Op.CONST && chunk.constants[ins.a]?.kind === 'string';
          if (!isAllocatingString) {
            keep[i] = false;
            keep[i + 1] = false;
            roundChanged = true;
            i += 1;
            continue;
          }
        }

        // NOT; JUMP_IF_FALSE L -> JUMP_IF_TRUE L  (and vice versa)
        if (ins.op === Op.NOT && next.op === Op.JUMP_IF_FALSE) {
          code[i] = { op: Op.JUMP_IF_TRUE, a: next.a, b: 0 };
          keep[i + 1] = false;
          roundChanged = true;
          i += 1;
          continue;
        }
        if (ins.op === Op.NOT && next.op === Op.JUMP_IF_TRUE) {
          code[i] = { op: Op.JUMP_IF_FALSE, a: next.a, b: 0 };
          keep[i + 1] = false;
          roundChanged = true;
          i += 1;
          continue;
        }

        // NOT; NOT -> eliminate both (Wait: only if operand is Bool, which is guaranteed by typechecker; skip to stay type-safe on untyped bytecode)
      }
    }

    if (compactChunk(chunk, keep)) roundChanged = true;
    if (!roundChanged) break;
    everChanged = true;
  }

  return everChanged;
}

/** Pass 3: CFG reachability dead-code elimination. */
function passDeadCodeElim(chunk: Chunk): boolean {
  const n = chunk.code.length;
  if (n === 0) return false;

  const reachable = new Array<boolean>(n).fill(false);
  const worklist: number[] = [0];
  reachable[0] = true;

  while (worklist.length > 0) {
    const pc = worklist.pop()!;
    const ins = chunk.code[pc]!;

    const mark = (target: number) => {
      if (target >= 0 && target < n && !reachable[target]) {
        reachable[target] = true;
        worklist.push(target);
      }
    };

    switch (ins.op) {
      case Op.JUMP:
        mark(ins.a);
        break;
      case Op.JUMP_IF_FALSE:
      case Op.JUMP_IF_TRUE:
        mark(ins.a);
        mark(pc + 1);
        break;
      case Op.RETURN:
      case Op.MATCH_FAIL:
        // No fallthrough
        break;
      default:
        mark(pc + 1);
        break;
    }
  }

  return compactChunk(chunk, reachable);
}
