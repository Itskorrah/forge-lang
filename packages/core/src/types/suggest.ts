// "Did you mean ...?" fuzzy suggestion helper using optimal string alignment (Damerau-Levenshtein).

/** Compute Damerau-Levenshtein edit distance between two strings (case-insensitive tie-break friendly). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i]![0] = i;
  for (let j = 0; j <= n; j++) d[0]![j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[m]![n]!;
}

/** Return the closest candidate names to `target`, sorted by similarity. */
export function suggestNames(target: string, candidates: Iterable<string>, maxResults = 3): string[] {
  if (!target) return [];
  const maxDist = target.length <= 2 ? 1 : target.length <= 5 ? 2 : 3;
  const targetLower = target.toLowerCase();

  const seen = new Set<string>();
  const scored: { name: string; score: number }[] = [];

  for (const cand of candidates) {
    if (!cand || cand === target || seen.has(cand)) continue;
    seen.add(cand);

    const exact = editDistance(target, cand);
    const lower = editDistance(targetLower, cand.toLowerCase());

    // Prefer case-only differences strongly (e.g. `some` -> `Some`).
    if (lower === 0 && exact > 0) {
      scored.push({ name: cand, score: 0.25 });
      continue;
    }

    const best = Math.min(exact, lower + 0.5);
    if (best <= maxDist && best < Math.max(target.length, cand.length)) {
      scored.push({ name: cand, score: best });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  if (scored.length === 0) return [];
  const bestScore = scored[0]!.score;
  const cutoff = bestScore < 1 ? 1 : bestScore + 0.5;
  return scored
    .filter((s) => s.score <= cutoff)
    .slice(0, maxResults)
    .map((s) => s.name);
}

/** Format a friendly hint like `did you mean \`count\`?`, or `undefined` if no close match exists. */
export function didYouMean(target: string, candidates: Iterable<string>): string | undefined {
  const best = suggestNames(target, candidates, 2);
  if (best.length === 0) return undefined;
  if (best.length === 1) return `did you mean \`${best[0]!}\`?`;
  return `did you mean \`${best[0]!}\` or \`${best[1]!}\`?`;
}
