/**
 * Pure fuzzy matching for the command palette.
 * No DOM, no I/O — testable with node:test.
 */

/**
 * Score `needle` against `haystack`.
 * Returns null when the needle is empty or is not a (ordered) subsequence
 * of the haystack. Higher score = better match. Substring matches always
 * outrank subsequence matches; earlier substrings outrank later ones.
 */
export function fuzzyMatch(needle: string, haystack: string): number | null {
  const n = needle.trim().toLowerCase();
  if (n.length === 0) return null;
  const h = haystack.toLowerCase();
  const sub = h.indexOf(n);
  if (sub >= 0) return 10000 - sub; // substring: earlier position wins
  let i = 0;
  let score = 0;
  let streak = 0;
  for (let j = 0; j < h.length && i < n.length; j++) {
    if (h[j] === n[i]) {
      streak += 1;
      score += 1 + streak; // consecutive matches bonus
      if (j === 0 || !isWordChar(h[j - 1])) score += 8; // word-start bonus
      i += 1;
    } else {
      streak = 0;
    }
  }
  return i === n.length ? score : null;
}

function isWordChar(c: string): boolean {
  return /[a-z0-9]/i.test(c);
}

export interface FuzzyHit<T> {
  item: T;
  score: number;
  /** Original index in the input array (for stable ordering). */
  index: number;
}

/**
 * Filter and rank items by the fuzzy score of key(item).
 * Returns hits sorted by score descending (stable for ties), capped at
 * `limit` when given.
 */
export function fuzzyFilter<T>(
  items: readonly T[],
  key: (t: T) => string,
  needle: string,
  limit?: number
): FuzzyHit<T>[] {
  const out: FuzzyHit<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    const s = fuzzyMatch(needle, key(items[i]));
    if (s !== null) out.push({ item: items[i], score: s, index: i });
  }
  out.sort((a, b) => b.score - a.score || a.index - b.index);
  return limit === undefined ? out : out.slice(0, limit);
}
