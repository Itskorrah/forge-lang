// Bytecode disassembler with source-span mapping.
// Used by the IDE Compiler Explorer, optimizer pass diffs, and `forge disasm`.

import type { Span } from '../span.js';
import { DUMMY_SPAN } from '../span.js';
import type { Chunk, Constant, Program } from './bytecode.js';
import { Op, OP_NAMES, opOperandCount } from './bytecode.js';

export interface DisasmRow {
  pc: number;
  op: string;
  operands: number[];
  /** Human-readable full instruction line (opcode + resolved operand annotations). */
  text: string;
  span: Span;
  line: number;
}

export interface ChunkDisasm {
  chunkId: number;
  name: string;
  file: string;
  arity: number;
  localCount: number;
  rows: DisasmRow[];
}

export function formatConstant(c: Constant): string {
  switch (c.kind) {
    case 'int':
      return String(c.value);
    case 'float': {
      const s = String(Object.is(c.value, -0) ? 0 : c.value);
      return s.includes('.') || s.includes('e') || s.includes('E') ? s : `${s}.0`;
    }
    case 'string':
      return JSON.stringify(c.value);
    case 'recordDesc':
      return `${c.typeName}{${c.fields.join(', ')}}`;
    case 'fields':
      return `{${c.fields.join(', ')}}`;
    case 'adtDesc':
      return `${c.typeName}::${c.tag}`;
    case 'adtPattern':
      return c.typeName ? `${c.typeName}::${c.tag}` : c.tag;
    case 'ctor':
      return `<ctor ${c.typeName}::${c.tag}/${c.arity}>`;
    case 'moduleDesc':
      return `<module ${c.name} (${c.exports.length} exports)>`;
    case 'effectOp':
      return `${c.effect}.${c.op}`;
    case 'handlerDesc': {
      const ops = c.ops.map((o) => `${o.effect}.${o.op}`).join(', ');
      return `{${ops}${c.hasReturn ? ', return' : ''}}`;
    }
  }
}

export function disasmChunk(chunk: Chunk, program?: Program): DisasmRow[] {
  const rows: DisasmRow[] = [];
  for (let pc = 0; pc < chunk.code.length; pc++) {
    const ins = chunk.code[pc]!;
    const name = OP_NAMES[ins.op] ?? `OP_${ins.op}`;
    const argc = opOperandCount(ins.op);
    const operands = argc === 0 ? [] : argc === 1 ? [ins.a] : [ins.a, ins.b];
    const span = chunk.spans[pc] ?? DUMMY_SPAN;
    const line = chunk.lines[pc] ?? span.line;
    const detail = formatOperands(ins.op, ins.a, ins.b, chunk, program);
    const text = detail ? `${name.padEnd(16)} ${detail}` : name;
    rows.push({ pc, op: name, operands, text, span, line });
  }
  return rows;
}

function formatOperands(
  op: Op,
  a: number,
  b: number,
  chunk: Chunk,
  program?: Program,
): string {
  const constStr = (idx: number): string => {
    const c = chunk.constants[idx];
    return c ? `#${idx} (${formatConstant(c)})` : `#${idx}`;
  };
  const localStr = (slot: number): string => {
    const nm = chunk.localNames[slot];
    return nm ? `$${slot} (${nm})` : `$${slot}`;
  };
  const upStr = (idx: number): string => {
    const u = chunk.upvalues[idx];
    return u ? `^${idx} (${u.name})` : `^${idx}`;
  };
  const globalStr = (idx: number): string => {
    const g = program?.globals[idx];
    return g ? `@${idx} (${g.name})` : `@${idx}`;
  };

  switch (op) {
    case Op.CONST:
    case Op.MAKE_RECORD:
    case Op.UPDATE_RECORD:
    case Op.MAKE_CTOR:
    case Op.MAKE_MODULE:
    case Op.GET_FIELD:
    case Op.IS_RECORD:
    case Op.PUSH_HANDLER:
      return constStr(a);
    case Op.MAKE_ADT:
    case Op.IS_ADT:
    case Op.PERFORM:
      return `${constStr(a)} argc=${b}`;
    case Op.IS_LIST_LEN:
      return `len=${a} ${b ? 'exact' : 'min'}`;
    case Op.GET_LOCAL:
    case Op.SET_LOCAL:
    case Op.MAKE_CELL:
    case Op.GET_CELL:
    case Op.SET_CELL:
      return localStr(a);
    case Op.GET_UPVALUE:
    case Op.GET_UPVALUE_CELL:
    case Op.SET_UPVALUE_CELL:
      return upStr(a);
    case Op.GET_GLOBAL:
    case Op.SET_GLOBAL:
      return globalStr(a);
    case Op.JUMP:
    case Op.JUMP_IF_FALSE:
    case Op.JUMP_IF_TRUE:
      return `-> ${String(a).padStart(4, '0')}`;
    case Op.MAKE_CLOSURE: {
      const target = program?.chunks[a];
      return target ? `fn#${a} (${target.name})` : `fn#${a}`;
    }
    case Op.CALL:
    case Op.TAIL_CALL:
      return `argc=${a}`;
    case Op.MAKE_LIST:
    case Op.MAKE_TUPLE:
    case Op.STR_CONCAT:
    case Op.IS_TUPLE:
      return `n=${a}`;
    case Op.TUPLE_GET:
    case Op.ADT_GET:
      return `idx=${a}`;
    default:
      return '';
  }
}

export function disasmProgram(program: Program): ChunkDisasm[] {
  return program.chunks.map((chunk) => ({
    chunkId: chunk.id,
    name: chunk.name,
    file: chunk.file,
    arity: chunk.arity,
    localCount: chunk.localCount,
    rows: disasmChunk(chunk, program),
  }));
}

export function formatDisasm(program: Program): string {
  const out: string[] = [];
  for (const chunk of program.chunks) {
    const upStr = chunk.upvalues.length
      ? ` upvalues=[${chunk.upvalues.map((u) => `${u.isLocal ? 'L' : 'U'}${u.index}${u.isCell ? '*' : ''}:${u.name}`).join(', ')}]`
      : '';
    out.push(
      `=== fn#${chunk.id} ${chunk.name} (${chunk.file}:${chunk.span.line}) arity=${chunk.arity} locals=${chunk.localCount}${upStr} ===`,
    );
    const rows = disasmChunk(chunk, program);
    let prevLine = -1;
    for (const r of rows) {
      const lineStr = r.line === prevLine ? '    |' : `${String(r.line).padStart(4)} |`;
      prevLine = r.line;
      out.push(`  ${String(r.pc).padStart(4, '0')}  ${lineStr}  ${r.text}`);
    }
    out.push('');
  }
  return out.join('\n');
}
