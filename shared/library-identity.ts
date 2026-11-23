/**
 * One library row's identity, in the words every page shows.
 *
 * A library entry IS an AniList title (`db/db.ts`, migration 24): its `id` is
 * its own, `anilist_id` names the title, and the source rows that can play it
 * are its ALIASES (`source_map`). Six places used to read a row and decide
 * which of those words to show — the library grid, the library list, the
 * phone's card, the history rows, the statistics pane, and Browse's
 * Continue Watching. Six decisions are where six answers can disagree; this
 * module has the words, and the six read them from here.
 *
 * Nothing here guesses. A row with no provider match says it is unmatched —
 * the app must work for a title nothing matched, and must not lie about it
 * — and the title shown is always the row's own words: an alias's
 * words belong to the source that wrote them, and are shown by the alias,
 * never as the title.
 */
import { AliasInfo, LibraryEntryInfo } from '../shared/ipc';
import { orderSourceIds } from './source-priority';

/** The words a source page answers with when the title is ALREADY in the
 * Library ( the Library is one entry per anime, so a second
 *   source's "add" is not a second row — it is the same entry, and the app
 *   says so). Which source the entry came from is a fact the entry carries
 *   (its own row), so naming it is honest; a caller that does not know passes
 *   nothing, and the words stay true. */
export function alreadyInLibraryWords(otherSourceName?: string | null): string {
  const from = String(otherSourceName ?? '').trim();
  if (from === '') return 'Already in your Library';
  return 'Already in your Library — it is there from ' + from;
}

/** Is this a row nothing matched? Every page has to be able to say this one.
 *  `anilist_id IS NULL` is the fact; the sentence is the app's. */
export function unmatchedRow(e: LibraryEntryInfo): boolean {
  return e.anilistId === null || Number(e.anilistId) <= 0;
}

/** The title a row is shown under: the row's own words. Never an alias's —
 *  `Attack on Titan 2nd Season` is what a source wrote, not what this title
 *  is. */
export function libraryTitleOf(e: LibraryEntryInfo): string {
  return String(e.title ?? '');
}

/** The row's own source row first (it is the one this entry was added from),
 *  then the rest in the user's source priority. Source priority is NOT
 *  loosened for this — the same order the source list and Continue Watching
 *  already use. */
export function aliasRowsOf(
  e: LibraryEntryInfo,
  priority: string[] = [],
  defaultSourceId: string | null = null
): AliasInfo[] {
  const rows = Array.isArray(e.aliases) ? e.aliases : [];
  const own = rows.filter((a) => a.sourceId === e.sourceId && a.animeId === e.animeId);
  const rest = rows.filter((a) => !own.includes(a));
  const ordered = orderSourceIds(
    rest.map((a) => a.sourceId),
    Array.isArray(priority) ? priority : [],
    defaultSourceId
  );
  const rank = new Map(ordered.map((id, i) => [id, i]));
  return [
    ...own,
    ...rest.slice().sort(
      (a, b) =>
        (rank.get(a.sourceId) ?? 0) - (rank.get(b.sourceId) ?? 0) ||
        a.animeId.localeCompare(b.animeId)
    )
  ];
}

/** The OTHER source rows that carry this title — the source-level page's and
 *  the card's "also available on". The row being looked at is excluded; the
 *  words of each other row are that source's own. */
export function otherSourcesOf(
  e: LibraryEntryInfo,
  sourceId: string,
  priority: string[] = [],
  defaultSourceId: string | null = null
): AliasInfo[] {
  return aliasRowsOf(e, priority, defaultSourceId).filter(
    (a) => a.sourceId !== sourceId || a.animeId !== e.animeId
  );
}

/** How many source rows carry this title, in words that never imply a match
 *  for a title nothing matched. */
export function sourcesCountWords(e: LibraryEntryInfo): string {
  if (unmatchedRow(e)) return 'no provider matched this title';
  const n = new Set(
    (Array.isArray(e.aliases) ? e.aliases : []).map((a) => `${a.sourceId}/${a.animeId}`)
  ).size;
  return `${n} source${n === 1 ? '' : 's'} carry this title`;
}

/** The source row an entry’s last episode actually came from (
 *   the entry is one title, and the last watch may be on any of its rows — so
 *   “continue” has to name the row it was on, since an episode id belongs to
 *   the source that listed it). An entry that never recorded one keeps its own
 *   row: that row IS the row the record was made against (migration 25 fills
 *   older rows the same way), so nothing here is guessed. */
export interface LastWatchRow {
  sourceId: string;
  animeId: string;
}

export function lastWatchRowOf(e: LibraryEntryInfo): LastWatchRow {
  return {
    sourceId: String(e.lastSourceId ?? e.sourceId ?? ''),
    animeId: String(e.lastAnimeId ?? e.animeId ?? '')
  };
}

/**
 * Item 7: what a failed playback can offer instead.
 *
 * One entry is one title, and the rows it carries are the same show at other
 * sources. When the row being watched cannot answer — a server that failed, a
 * stream that died twice — the answer is not a dead end: another row's detail
 * page is the app's one existing surface that asks for a source and a server,
 * so the offer points there rather than inventing a chooser. An entry with no
 * other row has nothing to offer, and saying "another source" for one would
 * be a control that answers nothing.
 */
export interface OtherSourceOffer {
  label: string;
  /** The other row's detail page: the surface that asks source + server. */
  hash: string;
}

export function otherSourceOfferOf(
  e: LibraryEntryInfo,
  playingSourceId: string,
  playingAnimeId: string
): OtherSourceOffer | null {
  const rows: Array<{ sourceId: string; animeId: string }> = [
    { sourceId: String(e.sourceId ?? ''), animeId: String(e.animeId ?? '') },
    ...(Array.isArray(e.aliases)
      ? e.aliases.map((a) => ({ sourceId: String(a.sourceId ?? ''), animeId: String(a.animeId ?? '') }))
      : [])
  ];
  for (const r of rows) {
    if (r.sourceId === '' || r.animeId === '') continue;
    if (r.sourceId === playingSourceId && r.animeId === playingAnimeId) continue;
    return {
      label: 'Try another source',
      hash: `#/detail/${encodeURIComponent(r.sourceId)}/${encodeURIComponent(r.animeId)}`
    };
  }
  return null;
}
