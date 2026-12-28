/**
 * Pure filtering/sorting for the library grid (status, bookshelf, tag and
 * favorite filters; title, score and date sorts).
 * All functions are pure so they can be unit-tested without a database
 * (tests/library-filter.test.ts).
 */
import type {
  LibraryEntryInfo,
  LibrarySort,
  LibraryStatus,
  LibraryViewPhoneState,
  LibraryViewState
} from './ipc';
import { unwatchedCount } from './watched';

export const VALID_STATUSES: LibraryStatus[] = [
  'watching',
  'plan_to_watch',
  'completed',
  'on_hold',
  'dropped'
];

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: 'last-watched', label: 'Last watched' },
  { value: 'title-asc', label: 'Title A-Z' },
  { value: 'title-desc', label: 'Title Z-A' },
  { value: 'date-added', label: 'Date added' },
  { value: 'unwatched', label: 'Unwatched count' },
  { value: 'score-desc', label: 'Score (high to low)' },
  { value: 'score-asc', label: 'Score (low to high)' },
  { value: 'started-desc', label: 'Started (most recent)' },
  { value: 'started-asc', label: 'Started (oldest)' },
  { value: 'finished-desc', label: 'Finished (most recent)' },
  { value: 'finished-asc', label: 'Finished (oldest)' }
];

export const DEFAULT_SORT: LibrarySort = 'last-watched';

/** In-memory library view: persisted state plus the transient search text. */
export interface LibraryView extends LibraryViewState {
  search: string;
}

export function defaultLibraryView(): LibraryView {
  return {
    search: '',
    statuses: [],
    bookshelf: null,
    sort: DEFAULT_SORT,
    tags: [],
    favoritesOnly: false,
    gridSize: 'medium',
    viewMode: 'grid',
    badges: { unwatched: true, status: true, score: true }
  };
}

/** Default phone view state: grid, medium cards. */
export function defaultLibraryViewPhone(): LibraryViewPhoneState {
  return { viewMode: 'grid', gridSize: 'medium' };
}

/**
 * Defensively parse persisted phone view state. settings.json is
 * user-reachable, so missing or malformed values fall back to defaults
 * instead of throwing.
 */
export function sanitizeLibraryViewPhone(
  raw: unknown
): LibraryViewPhoneState {
  const out = defaultLibraryViewPhone();
  if (!raw || typeof raw !== 'object') return out;
  const o = raw as Record<string, unknown>;
  if (o.viewMode === 'grid' || o.viewMode === 'list')
    out.viewMode = o.viewMode;
  if (
    o.gridSize === 'small' ||
    o.gridSize === 'medium' ||
    o.gridSize === 'large'
  )
    out.gridSize = o.gridSize;
  return out;
}

/**
 * View mode + card size the current layout should use:
 * the phone layout reads libraryViewPhone, the desktop reads libraryView.
 */
export function selectViewFields(settings: {
  libraryView?: unknown;
  libraryViewPhone?: unknown;
}, phone: boolean): LibraryViewPhoneState {
  if (!phone) {
    const sv = sanitizeLibraryView(settings.libraryView);
    return { viewMode: sv.viewMode, gridSize: sv.gridSize };
  }
  return sanitizeLibraryViewPhone(settings.libraryViewPhone);
}

/**
 * Split a shared view state for persistence by the phone layout:
 * the phone's viewMode/gridSize go into libraryViewPhone, and the desktop
 * key keeps its own viewMode/gridSize untouched.
 */
export function splitPhoneViewPersist(
  shared: LibraryViewState,
  desktopStored: unknown
): {
  libraryView: LibraryViewState;
  libraryViewPhone: LibraryViewPhoneState;
} {
  const desktop = sanitizeLibraryView(desktopStored);
  return {
    libraryView: {
      ...shared,
      viewMode: desktop.viewMode,
      gridSize: desktop.gridSize
    },
    libraryViewPhone: {
      viewMode: shared.viewMode,
      gridSize: shared.gridSize
    }
  };
}

/**
 * Defensively parse persisted view state. settings.json is user-reachable
 * (the file can be edited by hand), so anything malformed falls back to
 * defaults instead of throwing.
 */
export function sanitizeLibraryView(raw: unknown): LibraryViewState {
  const out: LibraryViewState = {
    statuses: [],
    bookshelf: null,
    sort: DEFAULT_SORT,
    tags: [],
    favoritesOnly: false,
    gridSize: 'medium',
    viewMode: 'grid',
    badges: { unwatched: true, status: true, score: true }
  };
  if (!raw || typeof raw !== 'object') return out;
  const o = raw as Record<string, unknown>;
  if (Array.isArray(o.statuses)) {
    out.statuses = o.statuses.filter(
      (s): s is LibraryStatus =>
        typeof s === 'string' && (VALID_STATUSES as string[]).includes(s)
    );
  }
  if (Array.isArray(o.tags)) {
    const seen = new Set<string>();
    for (const t of o.tags) {
      if (typeof t !== 'string') continue;
      const name = t.trim();
      if (name !== '' && !seen.has(name)) {
        seen.add(name);
        out.tags.push(name);
      }
    }
  }
  if (o.favoritesOnly === true) out.favoritesOnly = true;
  if (
    o.gridSize === 'small' ||
    o.gridSize === 'medium' ||
    o.gridSize === 'large'
  )
    out.gridSize = o.gridSize;
  if (o.viewMode === 'grid' || o.viewMode === 'list')
    out.viewMode = o.viewMode;
  if (o.badges && typeof o.badges === 'object') {
    const b = o.badges as Record<string, unknown>;
    if (typeof b.unwatched === 'boolean') out.badges.unwatched = b.unwatched;
    if (typeof b.status === 'boolean') out.badges.status = b.status;
    if (typeof b.score === 'boolean') out.badges.score = b.score;
  }
  if (o.bookshelf === 'none') out.bookshelf = 'none';
  else if (typeof o.bookshelf === 'number' && Number.isInteger(o.bookshelf))
    out.bookshelf = o.bookshelf;
  if (
    typeof o.sort === 'string' &&
    LIBRARY_SORTS.some((s) => s.value === o.sort)
  )
    out.sort = o.sort as LibrarySort;
  return out;
}

/**
 * Applies the search, status, bookshelf, tag and favorites filters. Empty
 * search = match all; empty statuses = All; bookshelf null = All; empty tags
 * = no tag filter (an entry matches if it carries any of the selected tags);
 * favoritesOnly false = show everything.
 */
export function filterLibrary(
  entries: LibraryEntryInfo[],
  view: LibraryView
): LibraryEntryInfo[] {
  const q = view.search.trim().toLowerCase();
  return entries.filter((e) => {
    // The search box matches the shown title AND every name the entry
    // answers to (searchTitles: stored words + the AniList variants), so a
    // row is findable in any language the title-language setting could show
    // it in.
    if (q && !entryMatchesSearch(e, q)) return false;
    if (view.statuses.length > 0 && !view.statuses.includes(e.status))
      return false;
    if (view.bookshelf === 'none') {
      if (e.bookshelfIds.length !== 0) return false;
    } else if (
      typeof view.bookshelf === 'number' &&
      !e.bookshelfIds.includes(view.bookshelf)
    ) {
      return false;
    }
    if (view.tags.length > 0) {
      const entryTags = e.tags ?? [];
      if (!view.tags.some((t) => entryTags.includes(t))) return false;
    }
    if (view.favoritesOnly && !e.favorite) return false;
    return true;
  });
}

/** The shown title, or any recorded name of the entry: a row must be
 *  findable in every language it could be shown in, not only the one the
 *  setting happens to display. */
function entryMatchesSearch(e: LibraryEntryInfo, q: string): boolean {
  if (String(e.title ?? '').toLowerCase().includes(q)) return true;
  const extra = Array.isArray(e.searchTitles) ? e.searchTitles : [];
  return extra.some((t) => String(t ?? '').toLowerCase().includes(q));
}

function cmpTitle(a: LibraryEntryInfo, b: LibraryEntryInfo): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
}

/** 1 when the value is missing/null (sorted last), 0 otherwise. */
function nullRank(v: number | null): number {
  return v == null ? 1 : 0;
}

/** Field comparator for one sort order; nulls/unknowns sort last. */
function compareBy(
  sort: LibrarySort,
  a: LibraryEntryInfo,
  b: LibraryEntryInfo
): number {
  switch (sort) {
    case 'title-asc':
      return cmpTitle(a, b);
    case 'title-desc':
      return cmpTitle(b, a);
    case 'date-added':
      return b.addedAt - a.addedAt;
    case 'last-watched':
      return b.lastWatchedAt - a.lastWatchedAt;
    case 'unwatched': {
      const bu = unwatchedCount(b.knownEpisodeCount, b.completedEpisodes) ?? -1;
      const au = unwatchedCount(a.knownEpisodeCount, a.completedEpisodes) ?? -1;
      return bu !== au ? bu - au : b.lastWatchedAt - a.lastWatchedAt;
    }
    case 'score-desc':
      // Null scores rank last (-1 is below any score >= 1).
      return (b.score ?? -1) - (a.score ?? -1) || cmpTitle(a, b);
    case 'score-asc':
      return (
        nullRank(a.score) - nullRank(b.score) ||
        (a.score ?? 0) - (b.score ?? 0) ||
        cmpTitle(a, b)
      );
    case 'started-desc':
      return (b.startedAt ?? 0) - (a.startedAt ?? 0) || cmpTitle(a, b);
    case 'started-asc':
      return (
        nullRank(a.startedAt) - nullRank(b.startedAt) ||
        (a.startedAt ?? 0) - (b.startedAt ?? 0) ||
        cmpTitle(a, b)
      );
    case 'finished-desc':
      return (b.finishedAt ?? 0) - (a.finishedAt ?? 0) || cmpTitle(a, b);
    case 'finished-asc':
      return (
        nullRank(a.finishedAt) - nullRank(b.finishedAt) ||
        (a.finishedAt ?? 0) - (b.finishedAt ?? 0) ||
        cmpTitle(a, b)
      );
  }
}

/**
 * Returns a new array sorted per the given order (input is not mutated).
 * When favoritesFirst is true, favorites sort to the top within the chosen
 * order ("Show favorites first" setting, default on).
 */
export function sortEntries(
  entries: LibraryEntryInfo[],
  sort: LibrarySort,
  favoritesFirst: boolean = false
): LibraryEntryInfo[] {
  const out = [...entries];
  const field = (a: LibraryEntryInfo, b: LibraryEntryInfo): number =>
    compareBy(sort, a, b);
  if (favoritesFirst) {
    out.sort(
      (a, b) =>
        Number(b.favorite ?? false) - Number(a.favorite ?? false) || field(a, b)
    );
  } else {
    out.sort(field);
  }
  return out;
}

/** Filter then sort — the single entry point the library view uses. */
export function applyLibraryView(
  entries: LibraryEntryInfo[],
  view: LibraryView,
  favoritesFirst: boolean = false
): LibraryEntryInfo[] {
  return sortEntries(filterLibrary(entries, view), view.sort, favoritesFirst);
}

/** True when any of search/status/bookshelf/tags/favorites is active. */
export function libraryViewActive(view: LibraryView): boolean {
  return (
    view.search.trim() !== '' ||
    view.statuses.length > 0 ||
    view.bookshelf !== null ||
    view.tags.length > 0 ||
    view.favoritesOnly
  );
}

/** Resets the filters, keeping the sort. */
export function clearLibraryFilters(view: LibraryView): LibraryView {
  return { ...view, search: '', statuses: [], bookshelf: null, tags: [], favoritesOnly: false };
}
