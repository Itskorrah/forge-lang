// Typed Web Worker message protocol for FORGE IDE compile, check, format, hover, and run.

import type { Diagnostic, Span } from '@forge/core';

export interface RunLimits {
  maxSteps: number;
  maxHeap: number;
  maxDepth: number;
  seed: number;
}

export interface StackFrameInfo {
  fn: string;
  file: string;
  span: Span;
  pc: number;
}

export interface RuntimeErrorInfo {
  kind: string;
  code: string;
  message: string;
  file: string;
  span: Span;
  trace: StackFrameInfo[];
}

export interface RunStats {
  steps: number;
  maxDepth: number;
  heap: number;
  compileMs: number;
  runMs: number;
}

export interface HoverInfo {
  file: string;
  span: Span;
  type: string;
  name?: string;
  kind?: string;
  doc?: string;
}

export interface ScopeSymbol {
  name: string;
  kind: 'fn' | 'type' | 'ctor' | 'effect' | 'var' | 'module' | 'stdlib';
  type?: string;
  doc?: string;
  file?: string;
  span?: Span;
}

export interface LexTokenSpan {
  kind: string;
  start: number;
  end: number;
  text: string;
}

export type WorkerRequest =
  | {
      id: number;
      type: 'check';
      files: Record<string, string>;
      entry: string;
      activeFile: string;
    }
  | {
      id: number;
      type: 'run';
      files: Record<string, string>;
      entry: string;
      stdin: string;
      limits: RunLimits;
    }
  | {
      id: number;
      type: 'format';
      source: string;
    }
  | {
      id: number;
      type: 'hover';
      files: Record<string, string>;
      entry: string;
      file: string;
      offset: number;
    }
  | {
      id: number;
      type: 'tokenize';
      source: string;
      file: string;
    }
  | {
      id: number;
      type: 'stdlib';
    };

export type WorkerResponse =
  | {
      id: number;
      type: 'check_result';
      ok: boolean;
      coreReady: boolean;
      diagnostics: Diagnostic[];
      hovers: HoverInfo[];
      symbols: ScopeSymbol[];
      tokens?: LexTokenSpan[];
      compileMs: number;
    }
  | {
      id: number;
      type: 'run_result';
      ok: boolean;
      coreReady: boolean;
      stdout: string;
      value?: string;
      diagnostics: Diagnostic[];
      error?: RuntimeErrorInfo;
      stats: RunStats;
    }
  | {
      id: number;
      type: 'format_result';
      ok: boolean;
      formatted: string;
      error?: string;
    }
  | {
      id: number;
      type: 'hover_result';
      hover: HoverInfo | null;
    }
  | {
      id: number;
      type: 'tokenize_result';
      tokens: LexTokenSpan[];
      fromCore: boolean;
    }
  | {
      id: number;
      type: 'stdlib_result';
      entries: Array<{ name: string; sig: string; doc: string; category?: string }>;
      fromCore: boolean;
    }
  | {
      id: number;
      type: 'error';
      message: string;
    };
