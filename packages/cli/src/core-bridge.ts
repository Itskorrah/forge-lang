import * as rawCore from '@forge/core';
import type { Diagnostic, Span } from '@forge/core';

export interface CompileOptions {
  optimize?: boolean;
  noOptimize?: boolean;
  maxDepth?: number;
  [key: string]: unknown;
}

export interface RunOptions extends CompileOptions {
  maxSteps?: number;
  maxHeap?: number;
  maxDepth?: number;
  seed?: number;
  stdin?: string | string[];
}

export interface DisasmRow {
  pc: number;
  op: string;
  operands?: string | unknown[];
  text?: string;
  span?: Span;
  line?: number;
}

export interface PassRecord {
  name: string;
  before?: unknown;
  after?: unknown;
  changed?: boolean;
}

export interface StackFrameInfo {
  fn: string;
  file?: string;
  span?: Span;
  pc?: number;
}

export interface RuntimeErrorInfo {
  kind: string;
  code: string;
  message: string;
  file?: string;
  span?: Span;
  trace?: StackFrameInfo[];
}

export interface RunStats {
  steps: number;
  maxDepth: number;
  heap: number;
  compileMs?: number;
  runMs?: number;
}

export interface TokenLike {
  kind: string;
  text?: string;
  lexeme?: string;
  value?: unknown;
  span: Span;
  trivia?: boolean;
  leadingTrivia?: TokenLike[];
  trailingTrivia?: TokenLike[];
}

export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  tokens?: Record<string, TokenLike[]> | TokenLike[];
  ast?: Record<string, unknown> | unknown;
  types?: unknown;
  program?: unknown;
  passes?: PassRecord[];
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  value?: unknown;
  diagnostics?: Diagnostic[];
  error?: RuntimeErrorInfo;
  stats?: RunStats;
}

export interface FormatResultObject {
  ok?: boolean;
  output?: string;
  formatted?: string;
  text?: string;
  diagnostics?: Diagnostic[];
}

export interface CoreApi {
  compile?: (
    files: Record<string, string>,
    entry: string,
    opts?: CompileOptions,
  ) => CompileResult;
  run?: (
    files: Record<string, string>,
    entry: string,
    opts?: RunOptions,
  ) => RunResult;
  format?: (source: string, file?: string) => string | FormatResultObject;
  disassemble?: (program: unknown) => string | DisasmRow[] | unknown;
  disasm?: (program: unknown) => string | DisasmRow[] | unknown;
  parse?: (source: string, file?: string) => { ast: unknown; diagnostics: Diagnostic[]; tokens: TokenLike[] };
  tokenize?: (source: string, file?: string) => { tokens: TokenLike[]; diagnostics: Diagnostic[] } | TokenLike[];
  lex?: (source: string, file?: string) => { tokens: TokenLike[]; diagnostics: Diagnostic[] } | TokenLike[];
}

export function getCoreApi(): CoreApi {
  return rawCore as unknown as CoreApi;
}

export function isCoreRunnable(api: CoreApi = getCoreApi()): boolean {
  return typeof api.compile === 'function' && typeof api.run === 'function';
}

export function formatSourceWithCore(
  api: CoreApi,
  source: string,
  file: string,
): { ok: true; text: string } | { ok: false; diagnostics: Diagnostic[]; message?: string } {
  if (typeof api.format !== 'function') {
    return {
      ok: false,
      diagnostics: [],
      message: '@forge/core does not export format() yet.',
    };
  }
  const res = api.format(source, file);
  if (typeof res === 'string') {
    return { ok: true, text: res };
  }
  const diags = res.diagnostics ?? [];
  const text = res.output ?? res.formatted ?? res.text;
  if (res.ok === false || (diags.some((d) => d.severity === 'error') && text === undefined)) {
    return { ok: false, diagnostics: diags };
  }
  return { ok: true, text: text ?? source };
}

export function renderDisassembly(api: CoreApi, program: unknown): string {
  const fn = api.disassemble ?? api.disasm;
  if (typeof fn === 'function') {
    const out = fn(program);
    if (typeof out === 'string') return out;
    if (Array.isArray(out)) {
      return out
        .map((r: DisasmRow) => r.text ?? `${String(r.pc).padStart(4, '0')}  ${r.op} ${formatOperands(r.operands)}`)
        .join('\n');
    }
    return JSON.stringify(out, null, 2);
  }
  // Fallback: inspect common program chunk layouts
  if (program && typeof program === 'object') {
    const p = program as Record<string, unknown>;
    const chunks = (p.chunks ?? p.functions) as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(chunks)) {
      const sections: string[] = [];
      for (const ch of chunks) {
        const name = String(ch.name ?? '<anonymous>');
        const lines: string[] = [`fn ${name}:`];
        const dis = ch.disasm as DisasmRow[] | undefined;
        if (Array.isArray(dis)) {
          for (const row of dis) {
            lines.push(`  ${row.text ?? `${String(row.pc).padStart(4, '0')}  ${row.op} ${formatOperands(row.operands)}`}`);
          }
        } else if (Array.isArray(ch.code)) {
          ch.code.forEach((instr, i) => {
            lines.push(`  ${String(i).padStart(4, '0')}  ${typeof instr === 'string' ? instr : JSON.stringify(instr)}`);
          });
        }
        sections.push(lines.join('\n'));
      }
      if (sections.length > 0) return sections.join('\n\n');
    }
  }
  return JSON.stringify(program, null, 2);
}

function formatOperands(operands: unknown): string {
  if (operands === undefined || operands === null) return '';
  if (typeof operands === 'string') return operands;
  if (Array.isArray(operands)) return operands.map((o) => String(o)).join(', ');
  return String(operands);
}
