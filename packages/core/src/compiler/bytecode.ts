// FORGE Bytecode Instruction Set Architecture (ISA) and Program representation.
//
// Design:
// - Stack-based VM with explicit call frames and an explicit algebraic effect handler stack.
// - Each compiled function (module init, named fn, lambda, handle body, handler clause, return clause)
//   is stored as a `Chunk` in `Program.chunks`.
// - Every instruction is a fixed-shape `{ op, a, b }` record indexed by `pc = 0 .. code.length - 1`,
//   paired 1-to-1 with `spans[pc]` and `lines[pc]` so disassembly, error traces, breakpoints, and
//   optimizer passes map cleanly to source locations.
// - Entire `Program` structure is plain JSON-serializable data so it crosses Web Worker `postMessage`.

import type { Span } from '../span.js';

/**
 * Opcode definitions.
 *
 * Stack effect notation: `(before -- after)`.
 * Unused operands (`a` or `b`) are `0`.
 */
export enum Op {
  // ---- Stack & Constants ----
  /** `( -- v)` Push constant value (`int` | `float` | `string`) at `constants[a]`. */
  CONST = 0,
  /** `( -- ())` Push the Unit singleton. */
  UNIT = 1,
  /** `( -- true)` Push boolean `true`. */
  TRUE = 2,
  /** `( -- false)` Push boolean `false`. */
  FALSE = 3,
  /** `(v -- )` Discard top of stack. */
  POP = 4,
  /** `(v -- v v)` Duplicate top of stack. */
  DUP = 5,
  /** `(x y -- y x)` Swap top two stack values. */
  SWAP = 6,

  // ---- Locals, Mutable Cells, Upvalues, Globals ----
  /** `( -- v)` Push `frame.locals[a]`. */
  GET_LOCAL = 10,
  /** `(v -- )` Pop `v` into `frame.locals[a]`. */
  SET_LOCAL = 11,
  /** `(v -- )` Pop `v`, allocate a heap Cell holding `v`, store Cell in `frame.locals[a]`. */
  MAKE_CELL = 12,
  /** `( -- v)` Dereference Cell in `frame.locals[a]` and push its value. */
  GET_CELL = 13,
  /** `(v -- )` Pop `v` and store into Cell at `frame.locals[a]`. */
  SET_CELL = 14,
  /** `( -- v)` Push immutable captured value `frame.closure.upvalues[a]`. */
  GET_UPVALUE = 15,
  /** `( -- v)` Dereference captured Cell `frame.closure.upvalues[a]` and push its value. */
  GET_UPVALUE_CELL = 16,
  /** `(v -- )` Pop `v` and store into captured Cell `frame.closure.upvalues[a]`. */
  SET_UPVALUE_CELL = 17,
  /** `( -- v)` Push global slot `globals[a]`. */
  GET_GLOBAL = 18,
  /** `(v -- )` Pop `v` into global slot `globals[a]`. */
  SET_GLOBAL = 19,

  // ---- Arithmetic, Logic, Comparisons ----
  /** `(x y -- x+y)` Int addition (overflow-checked to ±(2^53-1)) or Float addition. */
  ADD = 20,
  /** `(x y -- x-y)` Int subtraction (overflow-checked) or Float subtraction. */
  SUB = 21,
  /** `(x y -- x*y)` Int multiplication (overflow-checked) or Float multiplication. */
  MUL = 22,
  /** `(x y -- x/y)` Int truncating division or Float division (DivisionByZero if y==0). */
  DIV = 23,
  /** `(x y -- x%y)` Int/Float remainder (DivisionByZero if y==0). */
  MOD = 24,
  /** `(x -- -x)` Numeric negation (Int overflow-checked or Float). */
  NEG = 25,
  /** `(x -- !x)` Boolean logical negation. */
  NOT = 26,
  /** `(x y -- x++y)` String or List concatenation (heap-accounted). */
  CONCAT = 27,
  /** `(x y -- bool)` Structural equality. */
  EQ = 28,
  /** `(x y -- bool)` Structural inequality. */
  NEQ = 29,
  /** `(x y -- bool)` Less-than on Int, Float, or String. */
  LT = 30,
  /** `(x y -- bool)` Less-than-or-equal on Int, Float, or String. */
  LE = 31,
  /** `(x y -- bool)` Greater-than on Int, Float, or String. */
  GT = 32,
  /** `(x y -- bool)` Greater-than-or-equal on Int, Float, or String. */
  GE = 33,

  // ---- String Interpolation ----
  /** `(v -- s)` Convert value `v` to String via `show(v)` (raw text for top-level String). */
  TO_STRING = 34,
  /** `(s0 .. s_{a-1} -- s)` Pop `a` strings and concatenate them (heap-accounted). */
  STR_CONCAT = 35,

  // ---- Control Flow ----
  /** `( -- )` Unconditional jump: `pc = a`. */
  JUMP = 40,
  /** `(cond -- )` Pop `cond`; if `false`, `pc = a`. */
  JUMP_IF_FALSE = 41,
  /** `(cond -- )` Pop `cond`; if `true`, `pc = a`. */
  JUMP_IF_TRUE = 42,

  // ---- Data Structures & Field/Element Access ----
  /** `(e0 .. e_{a-1} -- list)` Pop `a` values and construct a List. */
  MAKE_LIST = 50,
  /** `(e0 .. e_{a-1} -- tuple)` Pop `a` values and construct a Tuple. */
  MAKE_TUPLE = 51,
  /** `(v0 .. v_{n-1} -- record)` Pop values for `recordDesc` at `constants[a]` and construct a Record. */
  MAKE_RECORD = 52,
  /** `(base v0 .. v_{n-1} -- record)` Functional record update using field names `fields` at `constants[a]`. */
  UPDATE_RECORD = 53,
  /** `(v0 .. v_{b-1} -- adt)` Pop `b` args and construct ADT for `adtDesc` at `constants[a]`. */
  MAKE_ADT = 54,
  /** `( -- ctor|adt)` Push first-class constructor (or 0-arg ADT value) for `ctor` at `constants[a]`. */
  MAKE_CTOR = 55,
  /** `( -- module)` Build a `Module` namespace object from `moduleDesc` at `constants[a]`. */
  MAKE_MODULE = 56,
  /** `(target -- v)` Pop Record or Module and push field named by string `constants[a]`. */
  GET_FIELD = 57,
  /** `(list -- int)` Pop List and push its length as Int. */
  LIST_LEN = 58,
  /** `(list idx -- v)` Pop Int `idx` and List; push element `list[idx]` (raises IndexOutOfBounds). */
  LIST_GET = 59,
  /** `(list start -- sublist)` Pop Int `start` and List; push tail slice `list[start..]`. */
  LIST_SLICE = 60,
  /** `(tuple -- v)` Pop Tuple and push element at index `a`. */
  TUPLE_GET = 61,
  /** `(adt -- v)` Pop ADT and push field at index `a`. */
  ADT_GET = 62,

  // ---- Pattern Matching Tests ----
  /** `(v -- bool)` Pop `v`; push `true` iff `v` is an ADT matching `adtPattern` at `constants[a]` with arity `b`. */
  IS_ADT = 70,
  /** `(v -- bool)` Pop `v`; push `true` iff `v` is a Record whose typeName equals string `constants[a]`. */
  IS_RECORD = 71,
  /** `(v -- bool)` Pop `v`; push `true` iff `v` is a List with length `== a` (if `b === 1`) or `>= a` (if `b === 0`). */
  IS_LIST_LEN = 72,
  /** `(v -- bool)` Pop `v`; push `true` iff `v` is a Tuple with length `== a`. */
  IS_TUPLE = 73,
  /** `( -- !)` Raise `MatchFailure` (`E0504`) runtime error at the current span. */
  MATCH_FAIL = 74,

  // ---- Functions, Closures, Calls ----
  /** `( -- closure)` Allocate a Closure for `program.chunks[a]`, capturing upvalues per its descriptors. */
  MAKE_CLOSURE = 80,
  /** `(callee arg0 .. arg_{a-1} -- ret)` Invoke closure, native, constructor, or continuation with `a` args. */
  CALL = 81,
  /** `(callee arg0 .. arg_{a-1} -- ret)` Tail-call version of CALL; reuses current frame when safe. */
  TAIL_CALL = 82,
  /** `(v -- )` Return `v` from current frame (invoking handler `returnClause` if exiting a handled body). */
  RETURN = 83,

  // ---- Algebraic Effects ----
  /** `(arg0 .. arg_{b-1} -- ret)` Perform effect operation `effectOp` at `constants[a]` with `b` args. */
  PERFORM = 90,
  /**
   * `(bodyClosure clause0 .. clause_{k-1} retClosureOrUnit -- ret)`
   * Install an effect handler described by `handlerDesc` at `constants[a]` and enter `bodyClosure`.
   */
  PUSH_HANDLER = 91,
}

export const OP_NAMES: Readonly<Record<Op, string>> = {
  [Op.CONST]: 'CONST',
  [Op.UNIT]: 'UNIT',
  [Op.TRUE]: 'TRUE',
  [Op.FALSE]: 'FALSE',
  [Op.POP]: 'POP',
  [Op.DUP]: 'DUP',
  [Op.SWAP]: 'SWAP',
  [Op.GET_LOCAL]: 'GET_LOCAL',
  [Op.SET_LOCAL]: 'SET_LOCAL',
  [Op.MAKE_CELL]: 'MAKE_CELL',
  [Op.GET_CELL]: 'GET_CELL',
  [Op.SET_CELL]: 'SET_CELL',
  [Op.GET_UPVALUE]: 'GET_UPVALUE',
  [Op.GET_UPVALUE_CELL]: 'GET_UPVALUE_CELL',
  [Op.SET_UPVALUE_CELL]: 'SET_UPVALUE_CELL',
  [Op.GET_GLOBAL]: 'GET_GLOBAL',
  [Op.SET_GLOBAL]: 'SET_GLOBAL',
  [Op.ADD]: 'ADD',
  [Op.SUB]: 'SUB',
  [Op.MUL]: 'MUL',
  [Op.DIV]: 'DIV',
  [Op.MOD]: 'MOD',
  [Op.NEG]: 'NEG',
  [Op.NOT]: 'NOT',
  [Op.CONCAT]: 'CONCAT',
  [Op.EQ]: 'EQ',
  [Op.NEQ]: 'NEQ',
  [Op.LT]: 'LT',
  [Op.LE]: 'LE',
  [Op.GT]: 'GT',
  [Op.GE]: 'GE',
  [Op.TO_STRING]: 'TO_STRING',
  [Op.STR_CONCAT]: 'STR_CONCAT',
  [Op.JUMP]: 'JUMP',
  [Op.JUMP_IF_FALSE]: 'JUMP_IF_FALSE',
  [Op.JUMP_IF_TRUE]: 'JUMP_IF_TRUE',
  [Op.MAKE_LIST]: 'MAKE_LIST',
  [Op.MAKE_TUPLE]: 'MAKE_TUPLE',
  [Op.MAKE_RECORD]: 'MAKE_RECORD',
  [Op.UPDATE_RECORD]: 'UPDATE_RECORD',
  [Op.MAKE_ADT]: 'MAKE_ADT',
  [Op.MAKE_CTOR]: 'MAKE_CTOR',
  [Op.MAKE_MODULE]: 'MAKE_MODULE',
  [Op.GET_FIELD]: 'GET_FIELD',
  [Op.LIST_LEN]: 'LIST_LEN',
  [Op.LIST_GET]: 'LIST_GET',
  [Op.LIST_SLICE]: 'LIST_SLICE',
  [Op.TUPLE_GET]: 'TUPLE_GET',
  [Op.ADT_GET]: 'ADT_GET',
  [Op.IS_ADT]: 'IS_ADT',
  [Op.IS_RECORD]: 'IS_RECORD',
  [Op.IS_LIST_LEN]: 'IS_LIST_LEN',
  [Op.IS_TUPLE]: 'IS_TUPLE',
  [Op.MATCH_FAIL]: 'MATCH_FAIL',
  [Op.MAKE_CLOSURE]: 'MAKE_CLOSURE',
  [Op.CALL]: 'CALL',
  [Op.TAIL_CALL]: 'TAIL_CALL',
  [Op.RETURN]: 'RETURN',
  [Op.PERFORM]: 'PERFORM',
  [Op.PUSH_HANDLER]: 'PUSH_HANDLER',
};

export interface Instruction {
  op: Op;
  a: number;
  b: number;
}

export type Constant =
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'recordDesc'; typeName: string; fields: string[] }
  | { kind: 'fields'; fields: string[] }
  | { kind: 'adtDesc'; typeName: string; tag: string }
  | { kind: 'adtPattern'; typeName: string | null; tag: string }
  | { kind: 'ctor'; typeName: string; tag: string; arity: number }
  | { kind: 'moduleDesc'; name: string; exports: { name: string; globalIdx: number }[] }
  | { kind: 'effectOp'; effect: string; op: string }
  | { kind: 'handlerDesc'; ops: { effect: string; op: string }[]; hasReturn: boolean };

export interface UpvalueDesc {
  /** If true, capture from enclosing frame's `locals[index]`; else from enclosing closure's `upvalues[index]`. */
  isLocal: boolean;
  index: number;
  /** True if the captured slot holds a mutable heap Cell. */
  isCell: boolean;
  name: string;
}

export interface Chunk {
  id: number;
  name: string;
  file: string;
  span: Span;
  arity: number;
  localCount: number;
  localNames: string[];
  upvalues: UpvalueDesc[];
  code: Instruction[];
  constants: Constant[];
  /** Per-instruction source span (`spans.length === code.length`). */
  spans: Span[];
  /** Per-instruction 1-based source line (`lines[pc] === spans[pc].line`). */
  lines: number[];
}

export interface GlobalSlotInfo {
  index: number;
  name: string;
  module: string;
  kind: 'native' | 'fn' | 'let' | 'ctor' | 'module';
}

export interface Program {
  entryFile: string;
  entryChunkId: number;
  chunks: Chunk[];
  globals: GlobalSlotInfo[];
}

/** Number of meaningful numeric operands for each opcode (for disassembly & inspection). */
export function opOperandCount(op: Op): 0 | 1 | 2 {
  switch (op) {
    case Op.MAKE_ADT:
    case Op.IS_ADT:
    case Op.IS_LIST_LEN:
    case Op.PERFORM:
      return 2;
    case Op.CONST:
    case Op.GET_LOCAL:
    case Op.SET_LOCAL:
    case Op.MAKE_CELL:
    case Op.GET_CELL:
    case Op.SET_CELL:
    case Op.GET_UPVALUE:
    case Op.GET_UPVALUE_CELL:
    case Op.SET_UPVALUE_CELL:
    case Op.GET_GLOBAL:
    case Op.SET_GLOBAL:
    case Op.STR_CONCAT:
    case Op.JUMP:
    case Op.JUMP_IF_FALSE:
    case Op.JUMP_IF_TRUE:
    case Op.MAKE_LIST:
    case Op.MAKE_TUPLE:
    case Op.MAKE_RECORD:
    case Op.UPDATE_RECORD:
    case Op.MAKE_CTOR:
    case Op.MAKE_MODULE:
    case Op.GET_FIELD:
    case Op.TUPLE_GET:
    case Op.ADT_GET:
    case Op.IS_RECORD:
    case Op.IS_TUPLE:
    case Op.MAKE_CLOSURE:
    case Op.CALL:
    case Op.TAIL_CALL:
    case Op.PUSH_HANDLER:
      return 1;
    default:
      return 0;
  }
}

export function isJumpOp(op: Op): boolean {
  return op === Op.JUMP || op === Op.JUMP_IF_FALSE || op === Op.JUMP_IF_TRUE;
}

export function cloneChunk(chunk: Chunk): Chunk {
  return {
    id: chunk.id,
    name: chunk.name,
    file: chunk.file,
    span: { ...chunk.span },
    arity: chunk.arity,
    localCount: chunk.localCount,
    localNames: [...chunk.localNames],
    upvalues: chunk.upvalues.map((u) => ({ ...u })),
    code: chunk.code.map((ins) => ({ op: ins.op, a: ins.a, b: ins.b })),
    constants: chunk.constants.map((c) => ({ ...c })),
    spans: chunk.spans.map((s) => ({ ...s })),
    lines: [...chunk.lines],
  };
}

export function cloneProgram(program: Program): Program {
  return {
    entryFile: program.entryFile,
    entryChunkId: program.entryChunkId,
    chunks: program.chunks.map(cloneChunk),
    globals: program.globals.map((g) => ({ ...g })),
  };
}
