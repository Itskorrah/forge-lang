import type { Diagnostic } from '@forge/core';
import type { CompileResult, RunResult } from './core-bridge.js';

export interface ExpectedDiagClause {
  /** Exact code (e.g. "E0301") or prefix (e.g. "E03"). */
  code?: string;
  /** Expected 1-based line number. */
  line?: number;
  /** Optional case-insensitive substring in message. */
  contains?: string;
  /** Optional filename (for multi-file module errors). */
  file?: string;
}

export type Expectation =
  | {
      kind: 'stdout';
      stdout: string;
    }
  | {
      kind: 'compile-error';
      errors: ExpectedDiagClause[];
    }
  | {
      kind: 'runtime-error';
      code?: string;
      errorKind?: string;
      line?: number;
      contains?: string;
      stdout?: string;
    };

export interface VerificationResult {
  passed: boolean;
  reason?: string;
  expectedSummary?: string;
  actualSummary?: string;
}

/**
 * Parse a `.expected` file.
 *
 * Plain stdout expectation: any file not starting with `ERROR: compile` or `ERROR: runtime`.
 *
 * Compile error expectation:
 *   ERROR: compile
 *   code: E03
 *   line: 4
 *   contains: expected Int
 *   # or multiple error clauses:
 *   error: code=E01 line=2
 *   error: code=E01 line=5
 *
 * Runtime error expectation:
 *   ERROR: runtime
 *   code: E0501
 *   kind: DivisionByZero
 *   line: 3
 *   contains: division
 *   stdout:
 *   partial output before error
 */
export function parseExpectation(raw: string): Expectation {
  const normalized = raw.replace(/\r\n/g, '\n');
  const firstNewline = normalized.indexOf('\n');
  const firstLine = (firstNewline === -1 ? normalized : normalized.slice(0, firstNewline)).trim();

  if (firstLine === 'ERROR: compile') {
    const rest = firstNewline === -1 ? '' : normalized.slice(firstNewline + 1);
    const lines = rest.split('\n');
    const explicitClauses: ExpectedDiagClause[] = [];
    const single: ExpectedDiagClause = {};
    let hasSingleField = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('error:')) {
        explicitClauses.push(parseInlineClause(line.slice('error:'.length).trim()));
        continue;
      }
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      if (key === 'code') {
        single.code = val;
        hasSingleField = true;
      } else if (key === 'line') {
        const n = Number(val);
        if (Number.isInteger(n) && n > 0) {
          single.line = n;
          hasSingleField = true;
        }
      } else if (key === 'contains') {
        single.contains = val;
        hasSingleField = true;
      } else if (key === 'file') {
        single.file = val;
        hasSingleField = true;
      }
    }

    const errors = hasSingleField ? [single, ...explicitClauses] : explicitClauses;
    if (errors.length === 0) {
      errors.push({});
    }
    return { kind: 'compile-error', errors };
  }

  if (firstLine === 'ERROR: runtime') {
    const rest = firstNewline === -1 ? '' : normalized.slice(firstNewline + 1);
    const lines = rest.split('\n');
    const out: Extract<Expectation, { kind: 'runtime-error' }> = { kind: 'runtime-error' };
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i]!;
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line === 'stdout:') {
        out.stdout = lines.slice(i + 1).join('\n');
        break;
      }
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      if (key === 'code') out.code = val;
      else if (key === 'kind') out.errorKind = val;
      else if (key === 'line') {
        const n = Number(val);
        if (Number.isInteger(n) && n > 0) out.line = n;
      } else if (key === 'contains') out.contains = val;
    }
    return out;
  }

  return { kind: 'stdout', stdout: normalized };
}

function parseInlineClause(spec: string): ExpectedDiagClause {
  const clause: ExpectedDiagClause = {};
  const parts = spec.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).toLowerCase();
    let val = part.slice(eq + 1);
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key === 'code') clause.code = val;
    else if (key === 'line') {
      const n = Number(val);
      if (Number.isInteger(n) && n > 0) clause.line = n;
    } else if (key === 'contains') clause.contains = val;
    else if (key === 'file') clause.file = val;
  }
  return clause;
}

function matchesCode(actual: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true;
  if (!actual) return false;
  return actual === expected || actual.startsWith(expected);
}

function matchDiagClause(d: Diagnostic, c: ExpectedDiagClause): boolean {
  if (d.severity !== 'error') return false;
  if (!matchesCode(d.code, c.code)) return false;
  if (c.line !== undefined && d.span.line !== c.line) return false;
  if (c.file !== undefined && d.file !== c.file) return false;
  if (c.contains !== undefined && !d.message.toLowerCase().includes(c.contains.toLowerCase())) {
    return false;
  }
  return true;
}

export function verifyExpectation(
  exp: Expectation,
  compileRes: CompileResult,
  runRes?: RunResult,
): VerificationResult {
  if (exp.kind === 'compile-error') {
    const errorDiags = compileRes.diagnostics.filter((d) => d.severity === 'error');
    if (compileRes.ok && errorDiags.length === 0) {
      return {
        passed: false,
        reason: 'Expected compile error, but compilation succeeded.',
        expectedSummary: JSON.stringify(exp.errors),
        actualSummary: runRes ? `ok (stdout=${JSON.stringify(runRes.stdout)})` : 'compile ok',
      };
    }

    const used = new Set<number>();
    for (const clause of exp.errors) {
      const idx = errorDiags.findIndex((d, i) => !used.has(i) && matchDiagClause(d, clause));
      if (idx === -1) {
        return {
          passed: false,
          reason: `No compile diagnostic matched ${JSON.stringify(clause)}.`,
          expectedSummary: JSON.stringify(clause),
          actualSummary: errorDiags
            .map((d) => `${d.file}:${d.span.line}:${d.span.col} [${d.code}] ${d.message}`)
            .join('\n'),
        };
      }
      used.add(idx);
    }
    return { passed: true };
  }

  // Expect compilation to succeed for stdout and runtime-error cases
  const compileErrors = compileRes.diagnostics.filter((d) => d.severity === 'error');
  if (!compileRes.ok || compileErrors.length > 0) {
    return {
      passed: false,
      reason: `Unexpected compile error (${compileErrors.length} error(s)).`,
      expectedSummary: exp.kind === 'stdout' ? `stdout:\n${exp.stdout}` : `runtime error ${exp.code ?? exp.errorKind ?? ''}`,
      actualSummary: compileErrors
        .map((d) => `${d.file}:${d.span.line}:${d.span.col} [${d.code}] ${d.message}`)
        .join('\n'),
    };
  }

  if (!runRes) {
    return {
      passed: false,
      reason: 'Program compiled, but runtime execution did not run.',
    };
  }

  if (exp.kind === 'runtime-error') {
    if (runRes.ok || !runRes.error) {
      return {
        passed: false,
        reason: 'Expected runtime error, but program succeeded.',
        expectedSummary: `runtime error code=${exp.code ?? '*'} kind=${exp.errorKind ?? '*'} line=${exp.line ?? '*'}`,
        actualSummary: `ok (stdout=${JSON.stringify(runRes.stdout)})`,
      };
    }
    const err = runRes.error;
    if (!matchesCode(err.code, exp.code)) {
      return {
        passed: false,
        reason: `Runtime error code mismatch: expected ${exp.code}, got ${err.code} (${err.kind}: ${err.message}).`,
        expectedSummary: exp.code,
        actualSummary: `${err.code} (${err.kind}): ${err.message}`,
      };
    }
    if (exp.errorKind && err.kind.toLowerCase() !== exp.errorKind.toLowerCase()) {
      return {
        passed: false,
        reason: `Runtime error kind mismatch: expected ${exp.errorKind}, got ${err.kind} (${err.message}).`,
        expectedSummary: exp.errorKind,
        actualSummary: `${err.kind}: ${err.message}`,
      };
    }
    if (exp.line !== undefined) {
      const errLine = err.span?.line ?? err.trace?.[0]?.span?.line;
      if (errLine !== exp.line) {
        return {
          passed: false,
          reason: `Runtime error line mismatch: expected line ${exp.line}, got line ${errLine ?? 'unknown'}.`,
          expectedSummary: `line ${exp.line}`,
          actualSummary: `line ${errLine ?? 'unknown'} (${err.kind}: ${err.message})`,
        };
      }
    }
    if (exp.contains && !err.message.toLowerCase().includes(exp.contains.toLowerCase())) {
      return {
        passed: false,
        reason: `Runtime error message did not contain ${JSON.stringify(exp.contains)}.`,
        expectedSummary: exp.contains,
        actualSummary: err.message,
      };
    }
    if (exp.stdout !== undefined && runRes.stdout.replace(/\r\n/g, '\n') !== exp.stdout) {
      return {
        passed: false,
        reason: 'Partial stdout before runtime error did not match.',
        expectedSummary: exp.stdout,
        actualSummary: runRes.stdout,
      };
    }
    return { passed: true };
  }

  // exp.kind === 'stdout'
  if (!runRes.ok || runRes.error) {
    const err = runRes.error;
    return {
      passed: false,
      reason: err
        ? `Unexpected runtime error [${err.code}] (${err.kind}): ${err.message}`
        : 'Program failed at runtime without error payload.',
      expectedSummary: exp.stdout,
      actualSummary: err
        ? `${err.code} ${err.kind}: ${err.message}\nstdout so far:\n${runRes.stdout}`
        : runRes.stdout,
    };
  }

  const actualStdout = runRes.stdout.replace(/\r\n/g, '\n');
  if (actualStdout !== exp.stdout) {
    return {
      passed: false,
      reason: 'Stdout mismatch.',
      expectedSummary: exp.stdout,
      actualSummary: actualStdout,
    };
  }

  return { passed: true };
}
