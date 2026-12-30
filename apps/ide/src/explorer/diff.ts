import type { DisasmRowView } from '../debugger/types';

export type DiffRowKind = 'equal' | 'removed' | 'added';

export interface DiffRow {
  kind: DiffRowKind;
  before?: DisasmRowView;
  after?: DisasmRowView;
}

export interface DisasmDiffResult {
  rows: DiffRow[];
  added: number;
  removed: number;
  unchanged: number;
  changed: boolean;
}

function rowSignature(r: DisasmRowView): string {
  // Compare instruction opcode + normalized operands (ignoring PC shifts so
  // removed instructions don't mark every subsequent line as changed).
  return `${r.op}\t${r.operands}`;
}

/**
 * Computes a clean instruction-level LCS diff between two disassembly sequences.
 * Falls back to a linear prefix/suffix diff for very large chunks (> 1200 rows)
 * so the UI always stays responsive.
 */
export function diffDisasmRows(
  before: readonly DisasmRowView[],
  after: readonly DisasmRowView[],
): DisasmDiffResult {
  const n = before.length;
  const m = after.length;

  // Trim shared prefix and suffix first to keep the DP table tiny.
  let prefix = 0;
  while (prefix < n && prefix < m && rowSignature(before[prefix]!) === rowSignature(after[prefix]!)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    rowSignature(before[n - 1 - suffix]!) === rowSignature(after[m - 1 - suffix]!)
  ) {
    suffix++;
  }

  const midBefore = before.slice(prefix, n - suffix);
  const midAfter = after.slice(prefix, m - suffix);
  const rows: DiffRow[] = [];

  for (let i = 0; i < prefix; i++) {
    rows.push({ kind: 'equal', before: before[i], after: after[i] });
  }

  const mn = midBefore.length;
  const mm = midAfter.length;

  if (mn === 0 && mm === 0) {
    // identical
  } else if (mn * mm > 600_000) {
    // Bounded fallback for gigantic chunks
    for (const r of midBefore) rows.push({ kind: 'removed', before: r });
    for (const r of midAfter) rows.push({ kind: 'added', after: r });
  } else {
    const bSigs = midBefore.map(rowSignature);
    const aSigs = midAfter.map(rowSignature);
    const stride = mm + 1;
    const dp = new Int32Array((mn + 1) * stride);

    for (let i = mn - 1; i >= 0; i--) {
      const rowOff = i * stride;
      const nextOff = (i + 1) * stride;
      for (let j = mm - 1; j >= 0; j--) {
        if (bSigs[i] === aSigs[j]) {
          dp[rowOff + j] = dp[nextOff + j + 1]! + 1;
        } else {
          const down = dp[nextOff + j]!;
          const right = dp[rowOff + j + 1]!;
          dp[rowOff + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < mn && j < mm) {
      if (bSigs[i] === aSigs[j]) {
        rows.push({ kind: 'equal', before: midBefore[i], after: midAfter[j] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        rows.push({ kind: 'removed', before: midBefore[i] });
        i++;
      } else {
        rows.push({ kind: 'added', after: midAfter[j] });
        j++;
      }
    }
    while (i < mn) {
      rows.push({ kind: 'removed', before: midBefore[i] });
      i++;
    }
    while (j < mm) {
      rows.push({ kind: 'added', after: midAfter[j] });
      j++;
    }
  }

  for (let i = 0; i < suffix; i++) {
    rows.push({
      kind: 'equal',
      before: before[n - suffix + i],
      after: after[m - suffix + i],
    });
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const r of rows) {
    if (r.kind === 'added') added++;
    else if (r.kind === 'removed') removed++;
    else unchanged++;
  }

  return {
    rows,
    added,
    removed,
    unchanged,
    changed: added > 0 || removed > 0,
  };
}
