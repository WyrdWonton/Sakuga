/**
 * Cross-source title matching (phase 6); shared between the renderer
 * cross-links and the MAL matcher.
 *
 * Pure helpers that recognize the same anime across
 * different sources after a browse search:
 *   - normalizeTitle: case/diacritic/punctuation-insensitive key
 *   - titleSim: symmetric token (Jaccard) similarity in [0, 1]
 *   - groupMatches: bucket search results that are likely the same show
 *
 * Deliberately conservative: only very similar titles are grouped, so
 * distinct shows that share words ("Naruto" vs "Naruto Shippuden")
 * stay in separate groups.
 */

/** Lowercase, strip diacritics, keep only alphanumerics and spaces. */
export function normalizeTitle(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSet(s: string): Set<string> {
  const out = new Set<string>();
  for (const t of normalizeTitle(s).split(' ')) {
    if (t) out.add(t);
  }
  return out;
}

/** Symmetric similarity in [0, 1]; 1 means identical token sets. */
export function titleSim(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const A = tokenSet(na);
  const B = tokenSet(nb);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const uni = A.size + B.size - inter;
  return uni === 0 ? 0 : inter / uni;
}

export interface MatchItem {
  sourceId: string;
  animeId: string;
  title: string;
}

export interface MatchGroup {
  /** Normalized title of the group representative. */
  key: string;
  /** Highest-scoring item in the group. */
  best: MatchItem;
  /** Similarity of the query to the representative title. */
  queryScore: number;
  /** All items in the group (at least one). */
  items: MatchItem[];
}

/** Results scoring below this against the query are not considered. */
const QUERY_SCORE_MIN = 0.5;
/** Two titles this similar (or closer) are grouped as the same show. */
const GROUP_SIM_MIN = 0.75;

/**
 * Bucket `items` into groups of (likely) the same anime, ranked by how
 * well the group's best title matches the query. Only items whose title
 * matches the query well enough are included; everything else is left
 * for the normal per-source grids.
 */
export function groupMatches(
  query: string,
  items: MatchItem[]
): MatchGroup[] {
  const q = normalizeTitle(query);
  if (!q || items.length === 0) return [];
  const scored: { item: MatchItem; key: string; score: number }[] = [];
  for (const item of items) {
    const key = normalizeTitle(item.title);
    if (!key) continue;
    const score = titleSim(q, key);
    if (score >= QUERY_SCORE_MIN) scored.push({ item, key, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const groups: MatchGroup[] = [];
  for (const { item, key, score } of scored) {
    const g = groups.find((x) => titleSim(x.key, key) >= GROUP_SIM_MIN);
    if (g) {
      g.items.push(item);
    } else {
      groups.push({ key, best: item, queryScore: score, items: [item] });
    }
  }
  return groups;
}

/** A true cross-source match spans at least two distinct sources. */
export function isCrossSourceGroup(g: MatchGroup): boolean {
  const sources = new Set<string>();
  for (const it of g.items) sources.add(it.sourceId);
  return g.items.length >= 2 && sources.size >= 2;
}
