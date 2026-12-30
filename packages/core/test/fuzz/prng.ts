// Deterministic pseudo-random number generator and minimal-repro shrinker
// for FORGE fuzzing and property testing.

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }

  /** Returns a uniform float in [0, 1). */
  next(): number {
    // mulberry32
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Returns true with probability p (default 0.5). */
  bool(p = 0.5): boolean {
    return this.next() < p;
  }

  /** Picks a random element from a non-empty readonly array. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick called on empty array');
    return items[this.int(0, items.length - 1)]!;
  }

  /** Picks from weighted choices: [weight, value]. */
  weighted<T>(choices: readonly (readonly [number, T])[]): T {
    let total = 0;
    for (const [w] of choices) total += w;
    let r = this.next() * total;
    for (const [w, val] of choices) {
      r -= w;
      if (r <= 0) return val;
    }
    return choices[choices.length - 1]![1];
  }

  /** Forks a child PRNG with an independent deterministic stream. */
  fork(): Rng {
    return new Rng((this.int(0, 0x7fffffff) ^ 0x5bd1e995) >>> 0);
  }
}

export function getFuzzSeed(fallback = 0x464f5247): number {
  const raw = process.env['FORGE_FUZZ_SEED'];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed >>> 0 : fallback;
}

export function getFuzzIters(defaultIters: number): number {
  const raw = process.env['FORGE_FUZZ_ITERS'];
  if (!raw) return defaultIters;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultIters;
}

/**
 * Delta-debugging shrinker for source strings.
 * Given a predicate `fails(src)` that returns true when the bug reproduces,
 * iteratively deletes line chunks, then token/character chunks, to produce a
 * minimal repro suitable for bug reports.
 */
export function shrinkSource(
  source: string,
  fails: (candidate: string) => boolean,
  maxSteps = 400,
): string {
  if (!fails(source)) return source;
  let best = source;
  let steps = 0;

  // Phase 1: ddmin over lines
  const shrinkUnits = (units: string[], joiner: string): string[] => {
    let cur = units;
    let n = 2;
    while (cur.length >= 2 && steps < maxSteps) {
      let reduced = false;
      const chunkSize = Math.max(1, Math.ceil(cur.length / n));
      // Try complements (remove chunk i)
      for (let i = 0; i < cur.length && steps < maxSteps; i += chunkSize) {
        const next = cur.slice(0, i).concat(cur.slice(i + chunkSize));
        steps++;
        if (fails(next.join(joiner))) {
          cur = next;
          n = Math.max(n - 1, 2);
          reduced = true;
          break;
        }
      }
      if (!reduced) {
        if (n >= cur.length) break;
        n = Math.min(cur.length, n * 2);
      }
    }
    return cur;
  };

  const lines = best.split('\n');
  if (lines.length > 1) {
    best = shrinkUnits(lines, '\n').join('\n');
  }

  // Phase 2: ddmin over characters
  if (best.length > 1 && steps < maxSteps) {
    const chars = Array.from(best);
    best = shrinkUnits(chars, '').join('');
  }

  return best;
}
