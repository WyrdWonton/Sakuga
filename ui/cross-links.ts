/**
 * Session-level cross-source link table (phase 6).
 *
 * Remembers every anime seen in browse searches (from all sources) so
 * the detail page can offer "also available on" links to the same title
 * on other sources. Purely in-memory: the table is repopulated as the
 * user searches, so no persistence is needed.
 */
import { titleSim } from './match';

export interface SourceRef {
  sourceId: string;
  animeId: string;
  title: string;
  /** Cover url (for richer UI later). */
  cover?: string;
}

/** Titles this similar (or closer) are treated as the same show. */
const SIM_MIN = 0.8;

const store: SourceRef[] = [];

/** Merge search results into the session table (dedup by source+anime). */
export function recordSearch(items: SourceRef[]): void {
  for (const it of items) {
    const i = store.findIndex(
      (x) => x.sourceId === it.sourceId && x.animeId === it.animeId
    );
    if (i >= 0) store[i] = it;
    else store.push(it);
  }
}

/**
 * Other sources that (likely) carry this title, best match first.
 * `excludeSourceId` is the source the current page belongs to.
 */
export function findMatches(
  title: string,
  excludeSourceId?: string
): SourceRef[] {
  const out: { ref: SourceRef; score: number }[] = [];
  for (const ref of store) {
    if (excludeSourceId && ref.sourceId === excludeSourceId) continue;
    const score = titleSim(title, ref.title);
    if (score >= SIM_MIN) out.push({ ref, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.map((x) => x.ref);
}

/** Drop all remembered links (used by tests). */
export function clearCrossLinks(): void {
  store.length = 0;
}

/** How many titles are remembered (diagnostics/tests). */
export function crossLinkCount(): number {
  return store.length;
}
