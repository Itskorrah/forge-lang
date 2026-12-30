import type { InferenceStepView } from '../debugger/types';

export interface SubstitutionEntry {
  typeVar: string;
  directTarget: string;
  resolvedTarget: string;
  introducedAtStep: number;
  isNewAtCurrentStep: boolean;
}

export interface TypeToken {
  kind: 'forall' | 'tvar' | 'prim' | 'ctor' | 'arrow' | 'punct' | 'constraint' | 'text';
  text: string;
}

const PRIMITIVE_TYPES = new Set(['Int', 'Float', 'Bool', 'String', 'Unit', 'Never']);
const TYPE_VAR_RE = /^(?:'[a-z][a-zA-Z0-9_]*|t\d+|\?\d+|[a-z]\d*)$/;

/**
 * Applies a substitution map transitively (with cycle protection) so
 * `{ t0 -> List[t1], t1 -> Int }` displays `t0 -> List[Int]`.
 */
export function applySubstToTypeString(
  typeStr: string,
  subst: ReadonlyMap<string, string>,
  maxDepth = 8,
): string {
  let current = typeStr;
  for (let depth = 0; depth < maxDepth; depth++) {
    let changed = false;
    const next = current.replace(/(?:'[a-z][a-zA-Z0-9_]*|\bt\d+\b|\?\d+)/g, (tok) => {
      const rep = subst.get(tok);
      if (rep && rep !== tok) {
        changed = true;
        return rep;
      }
      return tok;
    });
    current = next;
    if (!changed) break;
  }
  return current;
}

/**
 * Accumulates the Hindley-Milner substitution environment from step 0 through
 * `stepIndex` (inclusive), highlighting bindings introduced on the current step.
 */
export function buildSubstitutionAtStep(
  trace: readonly InferenceStepView[],
  stepIndex: number,
): SubstitutionEntry[] {
  if (trace.length === 0 || stepIndex < 0) return [];
  const limit = Math.min(stepIndex, trace.length - 1);

  const direct = new Map<string, string>();
  const introducedAt = new Map<string, number>();

  for (let i = 0; i <= limit; i++) {
    const step = trace[i]!;
    if (step.subst) {
      for (const [k, v] of Object.entries(step.subst)) {
        direct.set(k, v);
        introducedAt.set(k, i);
      }
    }
  }

  const entries: SubstitutionEntry[] = [];
  for (const [typeVar, directTarget] of direct.entries()) {
    const resolvedTarget = applySubstToTypeString(directTarget, direct);
    const intro = introducedAt.get(typeVar) ?? 0;
    entries.push({
      typeVar,
      directTarget,
      resolvedTarget,
      introducedAtStep: intro,
      isNewAtCurrentStep: intro === limit,
    });
  }

  // Sort newly added first, then numerically/lexicographically by type variable.
  entries.sort((a, b) => {
    if (a.isNewAtCurrentStep !== b.isNewAtCurrentStep) {
      return a.isNewAtCurrentStep ? -1 : 1;
    }
    return compareTypeVars(a.typeVar, b.typeVar);
  });

  return entries;
}

function compareTypeVars(a: string, b: string): number {
  const na = /^t(\d+)$/.exec(a);
  const nb = /^t(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Tokenizes an HM type signature string for clear semantic syntax coloring:
 * e.g. `forall a. fn(List[a], fn(a) -> Bool) -> List[a]`
 */
export function tokenizeTypeString(input: string): TypeToken[] {
  const tokens: TypeToken[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) j++;
      tokens.push({ kind: 'text', text: input.slice(i, j) });
      i = j;
      continue;
    }

    if (input.startsWith('->', i) || input.startsWith('=>', i) || input.startsWith('~', i) || input.startsWith('↦', i)) {
      const op = input.startsWith('->', i) ? '->' : input.startsWith('=>', i) ? '=>' : ch;
      tokens.push({ kind: 'arrow', text: op });
      i += op.length;
      continue;
    }

    if ('()[]{},.:|'.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch });
      i++;
      continue;
    }

    if (ch === "'" || ch === '?' || /[a-zA-Z_]/.test(ch)) {
      let j = i + 1;
      while (j < input.length && /[a-zA-Z0-9_]/.test(input[j]!)) j++;
      const word = input.slice(i, j);
      if (word === 'forall' || word === '∀' || word === 'fn') {
        tokens.push({ kind: 'forall', text: word });
      } else if (word === 'Num' || word === 'Eq' || word === 'Ord' || word === 'Concat') {
        tokens.push({ kind: 'constraint', text: word });
      } else if (PRIMITIVE_TYPES.has(word)) {
        tokens.push({ kind: 'prim', text: word });
      } else if (/^[A-Z]/.test(word)) {
        tokens.push({ kind: 'ctor', text: word });
      } else if (TYPE_VAR_RE.test(word)) {
        tokens.push({ kind: 'tvar', text: word });
      } else {
        tokens.push({ kind: 'text', text: word });
      }
      i = j;
      continue;
    }

    tokens.push({ kind: 'text', text: ch });
    i++;
  }
  return tokens;
}
