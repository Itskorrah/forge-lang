// Structured runtime errors and internal VM trap mechanism.
// All runtime violations produce clean FORGE errors with code, span, and FORGE stack trace;
// they never escape as uncaught host exceptions.

import type { Span } from '../span.js';

export type RuntimeErrorKind =
  | 'DivisionByZero'
  | 'IntOverflow'
  | 'UnhandledEffect'
  | 'MatchFailure'
  | 'StepLimit'
  | 'DepthLimit'
  | 'HeapLimit'
  | 'IndexOutOfBounds'
  | 'Fail'
  | 'Cancelled'
  | 'TypeError'
  | 'InvalidOperation';

export const RUNTIME_ERROR_CODES: Readonly<Record<RuntimeErrorKind, string>> = {
  DivisionByZero: 'E0501',
  IntOverflow: 'E0502',
  UnhandledEffect: 'E0503',
  MatchFailure: 'E0504',
  StepLimit: 'E0505',
  DepthLimit: 'E0506',
  HeapLimit: 'E0507',
  IndexOutOfBounds: 'E0508',
  Fail: 'E0509',
  Cancelled: 'E0510',
  TypeError: 'E0511',
  InvalidOperation: 'E0512',
};

export interface StackFrameInfo {
  fn: string;
  file: string;
  span: Span;
  pc: number;
}

export interface RuntimeError {
  kind: RuntimeErrorKind;
  code: string;
  message: string;
  file: string;
  span: Span;
  /** FORGE call stack from innermost frame (index 0) to outermost frame. */
  trace: StackFrameInfo[];
}

/**
 * Internal throwable caught exclusively at the VM step boundary to convert
 * into a structured `RuntimeError` with full FORGE stack trace.
 */
export class VMTrap extends Error {
  readonly kind: RuntimeErrorKind;
  constructor(kind: RuntimeErrorKind, message: string) {
    super(message);
    this.name = 'VMTrap';
    this.kind = kind;
  }
}

export function formatRuntimeError(err: RuntimeError): string {
  const lines: string[] = [];
  lines.push(`runtime error[${err.code}] (${err.kind}): ${err.message}`);
  lines.push(` --> ${err.file}:${err.span.line}:${err.span.col}`);
  if (err.trace.length > 0) {
    lines.push('stack trace:');
    for (const f of err.trace) {
      lines.push(`  at ${f.fn} (${f.file}:${f.span.line}:${f.span.col})`);
    }
  }
  return lines.join('\n');
}
