/**
 * Browse view: a cover grid of TITLES.
 *
 * The search grid asks AniList — a row is a title, and opening it opens that
 * title's page, which is where "where can I watch this" is answered. What this
 * page deleted with that change, in the same commit as its replacement: the
 * per-source result rows (a source's row is not a title), the "N sources have
 * this title" match rows (a title this feed returns has no verified source row
 * yet, so a count over it was a guess about rows the verification rules never
 * accepted), the source-priority ordering OF RESULTS (source priority still
 * orders the source list under a title and Continue Watching, which is why
 * `shared/source-priority.ts` is untouched), and the lazy per-title metadata
 * enrichment that only existed to give the old filters provider metadata about
 * rows they did not have — an AniList row carries its own status, genres,
 * year and episode count, so the filters read the row.
 *
 * What stays, and must keep working untouched: the per-source **Latest** rows
 * (they are feeds, not results), Continue Watching, recent searches, the
 * search bar's place in this page (Step 2 moves it), and the cross-link table
 * that gives the source-level page its "also available on" — that table is now
 * fed by the title page's verified rows instead of by result rows.
 */
import { inContinueWatching } from '../../shared/continue-watching';
import { flashMessage } from '../toast';
import { applyFeedPage, feedSkeletonTile, showFeedSkeleton } from '../feed-row';
import { perFrame, viewScope } from '../lifecycle';
import { attachRowArrows } from '../row-scroller';
import type { AnimeEntry, SourceHealth } from '../../shared/extension-api';
import { attachCover, initialOf, keepAsPlaceholder } from '../cover';
import {
  CardSubject,
  cardEl,
  healthDotFor,
  paintHealthDots,
  setHealthMap
} from './cards';
import { attachLongPress, showActionSheet } from '../mobile-ui';
import { isPhone } from '../mobile';
import type { AnimeMeta } from '../../shared/mal';
import type {
  BrowseTitlesResult,
  DiscoverVia,
  ExtensionInfo,
  LibraryEntryInfo,
  TagValuesResult,
  TagValueInfo,
  GenreEntry,
  DiscoverListResult
} from '../../shared/ipc';
import { badgeForEntry } from '../../shared/watched';
// -2: a row's identity in ONE place, so the library grid, the
// library list, the phone's card, the history rows, the statistics pane and
// THIS Continue Watching row cannot be handed different titles.
import { libraryTitleOf, lastWatchRowOf } from '../../shared/library-identity';
// the Search section's controls are the surface's, so the
// page asks the surface for its words AND its arguments — never its own. An
// option the surface does not have cannot be clicked, and a label can never
// disagree with the argument it sends.
import {
  SEARCH_ALT_NAME_LIMIT,
  SEARCH_DEFAULT_SORT,
  SEARCH_FORMATS,
  SEARCH_SEASONS,
  SEARCH_STATUSES,
  SEARCH_SORTS,
  searchSortLabel,
  type RejectedOption,
  type SearchFilterInput,
  type SearchSortKey
} from '../../shared/search-surface';
import { altNamesForShown } from '../../shared/title-identity';
// the live-typing policy is one module, so the request count
// the section costs is a stated number and not a literal in a DOM listener.
import { createSearchTyping } from '../../shared/search-typing';
import { sourceName } from '../sources';
import { takePendingSearch } from '../pending-search';
import { restoreScroll } from '../scroll-memory';
import { goPlay } from '../play-choice';
import { loadHealthMap } from '../source-health';
import { orderSourceIds } from '../../shared/source-priority';
import { reportProblemButton } from '../report-problem';
import { getMode, type MediaMode } from '../media-mode';
import {
  SEARCH_COUNTRIES,
  SEARCH_MANGA_FORMATS,
  SEARCH_MANGA_STATUSES,
  SEARCH_RANGES,
  SEARCH_SOURCES,
  type SearchRange
} from '../../shared/search-surface';
import type { LinkSourceInfo } from '../../shared/ipc';

/** AniList's advanced filters, as the page holds them. */
interface AdvancedState {
  site: number | null;
  /** anime only (manga has Country in the row) */
  country: string;
  source: string;
  year: SearchRange;
  count: SearchRange;
  size: SearchRange;
  doujin: boolean;
  minTagRank: number | null;
}

function emptyAdvanced(): AdvancedState {
  return {
    site: null,
    country: '',
    source: '',
    year: { min: null, max: null },
    count: { min: null, max: null },
    size: { min: null, max: null },
    doujin: false,
    minTagRank: null
  };
}

const ADV_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>';

/** the words Browse uses, per media (one view, two modes). */
const WORDS: Record<MediaMode, {
  cw: string;
  placeholder: string;
  bottomRow: string;
  statusGroup: string;
  anyStatus: string;
}> = {
  anime: {
    cw: 'Continue watching',
    placeholder: 'Search anime across all sources…',
    bottomRow: 'Airing this season',
    statusGroup: 'Airing status',
    anyStatus: 'Any airing status'
  },
  manga: {
    cw: 'Continue reading',
    placeholder: 'Search manga across all sources…',
    bottomRow: 'Popular manga right now',
    statusGroup: 'Publishing status',
    anyStatus: 'Any publishing status'
  }
};

/** the reader's route for a library entry's saved place. */
export function readerHashOf(sourceId: string, mangaId: string, chapterId: string, page: number): string {
  return `#/read/${encodeURIComponent(sourceId)}/${encodeURIComponent(mangaId)}/${encodeURIComponent(chapterId)}?page=${Math.max(0, Math.floor(page))}`;
}

// Latest-row feeds are cached in memory for 10 minutes (module-level so the
// cache survives view remounts within a session). an earlier version
// the cache is keyed per PAGE of a feed now (`sourceId:page`), because a
// filling row asks a source for pages 2..N as well.
const LATEST_TTL_MS = 10 * 60 * 1000;
const latestCache = new Map<string, { entries: AnimeEntry[]; at: number }>();

// a Feed row must hold AT LEAST enough cards to
// fill its own measured width at any resolution — plus one page more than
// can be shown ("more than visible" is allowed and asked for), under a
// page/card cap so one cold page stays bounded. The feed's own length
// decides honestly below that: an empty page means exhausted.
const LATEST_ROW_BUFFER_CARDS = 12;
const LATEST_ROW_MAX_PAGES = 4;
const LATEST_ROW_MAX_CARDS = 96;



// "Airing this season" is cached in memory for an hour (the season
// changes slowly; no mal_cache write so it never goes stale 7d).
const SEASON_TTL_MS = 60 * 60 * 1000;
const seasonCache = new Map<MediaMode, { entries: AnimeMeta[]; at: number; via: DiscoverVia }>();

/**
 * the Search section survives leaving Browse. Per mode, for the
 * session: whether it was open, the words, the sort and every filter. Only
 * the × (or Esc, or clearing the box) closes it.
 */
interface SearchMemory {
  open: boolean;
  query: string;
  sort: string;
  format: string;
  status: string;
  season: string;
  year: number | null;
  country: string;
  genres: string[];
  tags: string[];
  /** */
  dub: string;
  adv: AdvancedState;
  /** what the grid showed — every page loaded so far, for the exact
   *  question it answered (`rowsKey`), and where the page was scrolled. */
  rows?: AnimeMeta[];
  rowsKey?: string;
  page?: number;
  hasMore?: boolean;
  scroll?: number;
}
const searchMemory = new Map<MediaMode, SearchMemory>();

/**
 * a focus that only comes from the window getting focus back is not
 * the user touching the search box. Browse focuses the box when it opens (so
 * typing works); when the window regains focus the browser focuses it again,
 * and its focus handler used to open Search — the user's "a button on Browse
 * opened Search". `windowAway` stays set for a moment after the window's own
 * focus event, which covers either order of the two events.
 */
let windowAway = false;
if (typeof window !== 'undefined') {
  window.addEventListener('blur', () => {
    windowAway = true;
  });
  window.addEventListener('focus', () => {
    setTimeout(() => {
      windowAway = false;
    }, 80);
  });
}

/** The element that scrolls the page (the content pane; the document on a phone). */
function pageScroller(): HTMLElement {
  const content = document.getElementById('content');
  if (content) {
    const oy = getComputedStyle(content).overflowY;
    if (oy === 'auto' || oy === 'scroll') return content;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

// Idle hint shown in the results status line (also used when the query is
// cleared, which returns to the latest rows — ).
const BROWSE_HINT =
  '<span class="empty-text">Type a title to search AniList.</span>';



/** One cross-source match row: cover + title + a pick button per source. */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)
  );
}

export function browseView(root: HTMLElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'browse';
  // the Anime / Manga switch decides what this Browse shows; the
  // page is the same page in both (only sources, some filters and words differ).
  const media: MediaMode = getMode();
  const isManga = media === 'manga';
  const W = WORDS[media];
  wrap.dataset.media = media;

  // is Browse in its Search section? The question belongs to
  // the page — the sidebar's `Browse` item stays active either way — and the
  // answer is decided by the search box this view builds. There is no new nav
  // item and no new hash route. Declared first because the feed's visibility
  // rules read it while the view is being built.
  let sectionOn = false;

  const cwSec = document.createElement('div');
  cwSec.className = 'cw';
  cwSec.hidden = true;
  wrap.appendChild(cwSec);

  void loadContinue();

  // Health dots next to source names in the rows below.
  void loadHealthMap().then((m) => {
    setHealthMap(m);
    paintHealthDots(wrap);
  });

  async function loadContinue(): Promise<void> {
    try {
      const [all, settings] = await Promise.all([
        window.sakuga.listLibrary(null, media),
        window.sakuga.getSettings()
      ]);
      // Watching, minus the cards the user removed (they come
      // back when the title is watched again — shared/continue-watching.ts).
      const entries = all.filter((e) => inContinueWatching(e));
      // Source priority order: default source first, then the
      // user's order, then the rest.
      if (entries.length > 1) {
        const rank = new Map(
          orderSourceIds(
            [...new Set(entries.map((e) => e.sourceId))],
            settings.sourcePriority ?? [],
            settings.defaultExtensionId
          ).map((id, i) => [id, i] as const)
        );
        entries.sort(
          (a, b) =>
            (rank.get(a.sourceId) ?? Number.MAX_SAFE_INTEGER) -
            (rank.get(b.sourceId) ?? Number.MAX_SAFE_INTEGER)
        );
      }
      cwSec.innerHTML = '';
      if (entries.length === 0) {
        cwAvailable = false;
        showLatest(); // the rule that decides visibility, run from one place
        return;
      }
      cwAvailable = true;
      const head = document.createElement('div');
      head.className = 'latest-header';
      const st = document.createElement('h2');
      st.className = 'latest-name section-title';
      st.textContent = W.cw;
      const acts = document.createElement('div');
      acts.className = 'latest-actions';
      head.append(st, acts);
      cwSec.appendChild(head);
      const row = document.createElement('div');
      row.className = 'cw-row';
      for (const e of entries) row.appendChild(cwCard(e));
      cwSec.appendChild(row);
      attachRowArrows(acts, row, W.cw);
    } catch {
      cwAvailable = false;
    }
    showLatest();
  }

  /** Take one card off the row; the row goes when it was the last one. */
  function dropCwCard(card: HTMLElement): void {
    const row = card.parentElement;
    card.remove();
    if (row && row.querySelectorAll('.cw-card').length === 0) {
      cwSec.innerHTML = '';
      cwAvailable = false;
      showLatest();
    }
  }

  function cwCard(e: LibraryEntryInfo): HTMLElement {
    const c = document.createElement('div');
    c.className = 'cw-card';
    const img = document.createElement('img');
    img.className = 'cw-cover';
    img.alt = '';
    img.loading = 'lazy';
    attachCover(img, e.cover);
    img.onerror = () => keepAsPlaceholder(img);
    c.appendChild(img);
    const t = document.createElement('div');
    t.className = 'cw-title';
    // the row's own words, from the one place the six consumers read.
    t.textContent = libraryTitleOf(e);
    c.appendChild(t);
    const ep = document.createElement('div');
    ep.className = 'cw-ep';
    if (isManga) {
      // "Chapter 12 · page 4 of 20" (a manga entry's pointer: chapter, then
      // page / page count in the position fields).
      const chapter = e.lastEpisodeNumber != null ? `Chapter ${e.lastEpisodeNumber}` : 'Chapter 1';
      ep.textContent =
        e.lastDuration > 0
          ? `${chapter} · page ${Math.min(e.lastDuration, Math.floor(e.lastPosition) + 1)} of ${e.lastDuration}`
          : chapter;
    } else {
      ep.textContent =
        e.lastEpisodeNumber != null
          ? `Episode ${e.lastEpisodeNumber}`
          : 'Episode 1';
    }
    c.appendChild(ep);
    if (e.lastDuration > 0 && e.lastPosition > 0) {
      const pb = document.createElement('div');
      pb.className = 'cw-progress';
      const fill = document.createElement('div');
      fill.className = 'cw-progress-fill';
      fill.style.width =
        `${Math.min(100, (e.lastPosition / e.lastDuration) * 100).toFixed(1)}%`;
      pb.appendChild(fill);
      c.appendChild(pb);
    }
    // New-episode badges come from the anime episode refresh (anime only).
    const badge = isManga ? null : badgeForEntry(e);
    if (badge) {
      const bd = document.createElement('span');
      bd.className = 'ep-badge' + (badge.cls ? ` ${badge.cls}` : '');
      bd.textContent = badge.text;
      c.appendChild(bd);
    }
    const play = (): void => {
      if (e.lastEpisodeId) {
        // the episode id belongs to the source row it was
        // watched on, so “continue” names THAT row — shared/library-identity’s
        // one rule, not a second guess here.
        const last = lastWatchRowOf(e);
        const hash = isManga
          ? readerHashOf(last.sourceId, last.animeId, e.lastEpisodeId, e.lastPosition)
          : `#/play/${encodeURIComponent(last.sourceId)}/` +
            `${encodeURIComponent(last.animeId)}/` +
            `${encodeURIComponent(e.lastEpisodeId)}`;
        // a downloaded episode may play the download
        goPlay(hash, {
          media: isManga ? 'manga' : 'anime',
          anilistId: Number(e.anilistId ?? 0) > 0 ? Number(e.anilistId) : null,
          number: e.lastEpisodeNumber === null ? null : Number(e.lastEpisodeNumber),
          sourceId: last.sourceId
        });
      } else {
        detail();
      }
    };
    const detail = (): void => {
      // imported from AniList with no source yet: its title page
      if (e.sourceId === 'anilist' && Number(e.anilistId ?? 0) > 0) {
        location.hash = `#/title/${Number(e.anilistId)}`;
        return;
      }
      location.hash =
        `#/${isManga ? 'manga' : 'detail'}/${encodeURIComponent(e.sourceId)}/` +
        `${encodeURIComponent(e.animeId)}`;
    };
    c.addEventListener('click', () => {
      if (e.lastEpisodeId) play();
      else detail();
    });
    // remove the card from the row; the library entry stays.
    const remove = (): void => {
      void window.sakuga
        .setContinueHidden(e.sourceId, e.animeId, true)
        .then(() => {
          dropCwCard(c);
          flashMessage(`Removed from ${W.cw}`, false, {
            label: 'Undo',
            onClick: () => {
              void window.sakuga
                .setContinueHidden(e.sourceId, e.animeId, false)
                .then(() => loadContinue())
                .catch(() => flashMessage('Could not undo that.', true));
            }
          });
        })
        .catch(() => flashMessage(`Could not remove it from ${W.cw}.`, true));
    };
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'cw-remove';
    rm.title = `Remove from ${W.cw}`;
    rm.setAttribute('aria-label', `Remove ${libraryTitleOf(e)} from ${W.cw}`);
    rm.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    rm.addEventListener('click', (ev) => {
      ev.stopPropagation();
      remove();
    });
    c.appendChild(rm);
    // Phone: long-press opens an action sheet instead of navigating.
    attachLongPress(c, () => {
      showActionSheet(W.cw, [
        {
          label: isManga ? 'Resume reading' : 'Resume playing',
          icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>',
          onClick: play
        },
        {
          label: 'Open details',
          icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 11v5"></path><path d="M12 8h.01"></path></svg>',
          onClick: detail
        },
        {
          label: `Remove from ${W.cw}`,
          icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
          onClick: remove
        }
      ]);
    });
    return c;
  }

  // ---- Latest rows: one section per source with a getLatest
  // feed, default source first, rows load in parallel, per-row inline
  // errors, 10-minute in-memory cache, refresh bypasses the cache. ----
  // rows fill to their measured width; `showLatest` is the
  // one place that decides the Feed is visible, so it is also the one place
  // that hands the built rows their fill hook — a page opened with the
  // Search section showing must fill the rows the moment the user closes
  // it, not only on a resize.
  const rowFillHooks: Array<() => void> = [];
  const latestSec = document.createElement('div');
  latestSec.className = 'latest';
  latestSec.hidden = true; // stays hidden until rows load AND the Feed is showing
  wrap.appendChild(latestSec);

  // ONE resize listener per mount, throttled to a frame and
  // removed with the view's scope — it used to be one window listener per
  // source row per visit, never removed.
  viewScope().on(window, 'resize', perFrame(() => {
    for (const hook of rowFillHooks) hook();
  }));

  void loadLatestRows();

  async function loadLatestRows(): Promise<void> {
    let settings;
    let exts;
    try {
      [settings, exts] = await Promise.all([
        window.sakuga.getSettings(),
        isManga
          ? // manga sources, in the shape the rows read (id, name, feed)
            window.sakuga.mangaSources().then((list) =>
              list.map((m) => ({ ...m, enabled: m.enabled && !m.loadError }) as unknown as ExtensionInfo)
            )
          : window.sakuga.listExtensions()
      ]);
    } catch {
      latestSec.hidden = true;
      return;
    }
    const defaultId = isManga ? null : settings.defaultExtensionId;
    if (!exts.some((e) => e.id !== 'local')) {
      // no source installed at all: say so, and offer them
      latestAvailable = true;
      latestSec.replaceChildren(noSourcesNote(isManga));
      showLatest();
      return;
    }
    const sources = exts.filter((e) => e.enabled && e.hasLatest);
    latestAvailable = sources.length > 0;
    if (!latestAvailable) {
      showLatest();
      return;
    }
    // Default source always first, then the user's source priority order
    //, then the remaining sources alphabetically by name.
    const order = orderSourceIds(
      sources.map((s) => s.id),
      settings.sourcePriority ?? [],
      defaultId
    );
    const byId = new Map(sources.map((s) => [s.id, s] as const));
    const srcs = order
      .map((id) => byId.get(id))
      .filter((s): s is ExtensionInfo => s !== undefined);
    latestSec.innerHTML = '';
    for (const src of srcs) {
      latestSec.appendChild(buildLatestSection(src, defaultId));
    }
    showLatest();
  }

  function buildLatestSection(
    src: ExtensionInfo,
    defaultId: string | null
  ): HTMLElement {
    const sec = document.createElement('section');
    sec.className = 'latest-section';
    const header = document.createElement('div');
    header.className = 'latest-header';
    const name = document.createElement('span');
    name.className = 'latest-name';
    name.textContent = src.name;
    name.prepend(healthDotFor(src.id));
    if (src.id === defaultId) {
      const chip = document.createElement('span');
      chip.className = 'latest-chip';
      chip.textContent = 'default';
      name.appendChild(chip);
    }
    header.appendChild(name);
    const actions = document.createElement('div');
    actions.className = 'latest-actions';
    const more = document.createElement('button');
    more.className = 'latest-btn';
    more.type = 'button';
    more.textContent = 'Show more';
    more.addEventListener('click', () => openMore(src, feed));
    const refresh = document.createElement('button');
    refresh.className = 'latest-btn';
    refresh.type = 'button';
    refresh.title = 'Refresh';
    refresh.setAttribute('aria-label', `Refresh ${src.name}`);
    refresh.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 1.5v3h-3"/></svg>';
    actions.appendChild(more);
    actions.appendChild(refresh);
    header.appendChild(actions);
    sec.appendChild(header);

    const row = document.createElement('div');
    row.className = 'latest-row';
    sec.appendChild(row);
    attachRowArrows(actions, row, src.name);
    const err = document.createElement('div');
    err.className = 'latest-error';
    err.hidden = true;
    sec.appendChild(err);

    // fill-driven feed loading. The row must hold
    // at least as many cards as its OWN measured width needs, plus one
    // page more than can be shown (loading more than visible is allowed —
    // the row's horizontal scrollbar is part of that design), capped per
    // source by a page/card cap so one cold page stays bounded. The feed's
    // own length caps the rest honestly: an empty page means the feed is
    // exhausted and "Show more" has nothing left to offer, so it is hidden.
    const feed = {
      pagesLoaded: 0,
      loaded: 0,
      exhausted: false,
      busy: false
    };

    const fillRow = async (force: boolean): Promise<void> => {
      if (feed.busy) return; // one fill at a time per source
      feed.busy = true;
      try {
        await loadFeedPages(force);
      } finally {
        feed.busy = false;
        more.hidden = feed.exhausted; // no lying: a row that shows the
        // feed's whole length offers nothing "more" to show
        // the dot was painted once when the page
        // opened — before any source had answered, so it read "not checked
        // yet" (grey) until the next visit. The row's own load just counted
        // toward the source's health; repaint its dot from a fresh read.
        void loadHealthMap(true).then((m) => {
          setHealthMap(m);
          paintHealthDots(sec);
        });
      }
    };

    async function loadFeedPages(force: boolean): Promise<void> {
      if (force) {
        feed.pagesLoaded = 0;
        feed.loaded = 0;
        feed.exhausted = false;
      }
      // placeholders are the empty row's loading state only — the
      // first page REPLACES them (applyFeedPage(..., true) below).
      if (feed.pagesLoaded === 0) showFeedSkeleton(row, 12, feedSkeletonTile);
      err.hidden = true;
      err.textContent = '';
      while (
        !feed.exhausted &&
        feed.pagesLoaded < LATEST_ROW_MAX_PAGES &&
        feed.loaded < LATEST_ROW_MAX_CARDS
      ) {
        if (feed.pagesLoaded > 0) {
          const need = rowSlotsNeeded(row);
          if (need <= 0) break; // hidden or detached row: load nothing
          if (feed.loaded >= need + LATEST_ROW_BUFFER_CARDS) break;
        }
        const p = feed.pagesLoaded + 1;
        let page: AnimeEntry[];
        try {
          page = await fetchLatestPage(src.id, p, force, media);
        } catch (e) {
          if (feed.loaded === 0) {
            row.innerHTML = '';
            err.textContent =
              e instanceof Error ? e.message : String(e);
            err.hidden = false;
            err.appendChild(reportProblemButton());
          }
          break; // a failed page stops the fill; Refresh retries
        }
        if (page.length === 0) {
          feed.exhausted = true;
          // an empty FIRST page used to leave the twelve placeholder
          // tiles up for ever (a row that looked like it was still loading).
          // Say what happened instead.
          if (feed.loaded === 0) {
            row.replaceChildren();
            err.textContent = `${src.name} returned nothing just now. Refresh to try again.`;
            err.hidden = false;
          }
          break; // the feed's own end — never asked for again
        }
        applyFeedPage(
          row,
          page.map((entry) => cardEl({ entry, sourceId: src.id, onOpen: onOpenEntry })),
          feed.pagesLoaded === 0
        );
        feed.pagesLoaded = p;
        feed.loaded += page.length;
        // The rows the page shows decide where the Search control sits, and
        // this is the moment that changes: the feed arrives asynchronously,
        // so the seat is re-measured whenever rows change.
        writeRest();
      }
    }

    rowFillHooks.push(() => void fillRow(false));
    // stretching the window must keep the row filled —
    // the measured need is re-checked and pages are loaded only when the
    // row holds fewer cards than the wider row needs. A detached (old
    // mount) row measures 0 and loads nothing, so extra listeners are
    // inert, like `ui/offline-banner.ts`'s.
    refresh.addEventListener('click', () => {
      void fillRow(true);
    });
    return sec;
  }

  // ---- "Show more" overlay: a full grid for
  // one source's latest feed + Load more pagination. seeded PAST
  // the row — the row already shows pages 1..N of the feed, so clicking
  // "Show more" must fetch MORE than the row offered (pages N+1 onward),
  // and "Load more" keeps continuing while the feed has pages. An overlay
  // (not a route) so closing it returns to Browse with the scroll position
  // untouched. ----
  function openMore(
    src: ExtensionInfo,
    feed: { pagesLoaded: number; loaded: number }
  ): void {
    const overlay = document.createElement('div');
    overlay.className = 'more-overlay';

    const header = document.createElement('div');
    header.className = 'more-header';
    const back = document.createElement('button');
    back.className = 'latest-btn';
    back.type = 'button';
    back.textContent = 'Back';
    const title = document.createElement('div');
    title.className = 'more-title';
    title.textContent = `${src.name} — Latest`;
    const count = document.createElement('div');
    count.className = 'more-status';
    count.textContent = 'Loading…';
    // search this source only (not AniList); clearing it returns to the feed
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'setting-input more-search';
    search.placeholder = `Search ${src.name}`;
    search.setAttribute('aria-label', `Search ${src.name}`);
    header.append(back, title, search, count);

    const body = document.createElement('div');
    body.className = 'more-body';
    const grid = document.createElement('div');
    grid.className = 'anime-grid';
    showFeedSkeleton(grid, 12, feedSkeletonTile);
    body.appendChild(grid);

    const footer = document.createElement('div');
    footer.className = 'more-footer';
    const err = document.createElement('span');
    err.className = 'latest-error';
    err.hidden = true;
    const loadMore = document.createElement('button');
    loadMore.className = 'btn-primary';
    loadMore.type = 'button';
    loadMore.textContent = 'Load more';
    footer.append(err, loadMore);

    overlay.append(header, body, footer);

    // The row already shows pages 1..feed.pagesLoaded; the overlay's grid
    // continues the feed past that, so it never repeats the row as its
    // "more" answer (the report this fixes is "Show more only shows the
    // same anime already on the row").
    let page = feed.pagesLoaded; // pages already shown in the row
    let total = 0;
    let busy = false;
    let done = false;
    let closed = false;
    let firstGrid = true; // the first appended page replaces the skeleton
    let query = ''; // '' = the source's latest feed
    const shownIds = new Set<string>(); // sites often ignore the page of a search
    let generation = 0; // a search started after a request makes its answer stale
    const fetchPage = async (p: number): Promise<AnimeEntry[]> => {
      if (!query) return fetchLatestPage(src.id, p, false, media);
      if (media === 'manga') return (await window.sakuga.mangaSearch(src.id, query, p)) as unknown as AnimeEntry[];
      const r = await window.sakuga.searchCross({ query, page: p, extensionIds: [src.id] });
      if (r.errors[src.id]) throw new Error(r.errors[src.id]);
      return r.byExtension[src.id] ?? [];
    };
    const restart = (): void => {
      generation++;
      busy = false;
      done = false;
      total = 0;
      firstGrid = true;
      shownIds.clear();
      loadMore.hidden = false;
      title.textContent = query ? `${src.name} — “${query}”` : `${src.name} — Latest`;
      count.textContent = 'Loading…';
      showFeedSkeleton(grid, 12, feedSkeletonTile);
      body.querySelectorAll('.more-loading').forEach((x) => x.remove());
      void loadPage(query ? 1 : feed.pagesLoaded + 1);
    };
    let searchTimer: ReturnType<typeof setTimeout> | null = null;
    search.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        const q = search.value.trim();
        if (q === query || (q.length > 0 && q.length < 2)) return;
        query = q;
        restart();
      }, 450);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && search.value) {
        e.stopPropagation();
        search.value = '';
        query = '';
        restart();
      }
    });

    function close(): void {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') close();
    }

    back.addEventListener('click', close);
    loadMore.addEventListener('click', () => void loadPage(page + 1));

    async function loadPage(p: number): Promise<void> {
      if (busy || done || closed) return;
      busy = true;
      const gen = generation;
      loadMore.disabled = true;
      err.hidden = true;
      err.textContent = '';
      let sk: HTMLElement | null = null;
      if (p > 1) {
        sk = document.createElement('div');
        sk.className = 'anime-grid more-loading';
        showFeedSkeleton(sk, 12, feedSkeletonTile);
        body.appendChild(sk);
      }
      let entries: AnimeEntry[];
      try {
        entries = await fetchPage(p);
      } catch (e) {
        if (gen !== generation) return;
        sk?.remove();
        err.textContent = e instanceof Error ? e.message : String(e);
        err.hidden = false;
        err.appendChild(reportProblemButton());
        busy = false;
        loadMore.disabled = false;
        return;
      }
      if (closed || gen !== generation) return;
      sk?.remove();
      if (firstGrid) {
        grid.innerHTML = '';
        firstGrid = false;
      }
      if (entries.length === 0) {
        if (query && total === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.textContent = `${src.name} has nothing for “${query}”.`;
          grid.appendChild(empty);
          count.textContent = '';
        } else if (query) {
          count.textContent = `${total} result${total === 1 ? '' : 's'}`;
        } else if (feed.pagesLoaded === 0) {
          const empty = document.createElement('div');
          empty.className = 'empty-text';
          empty.textContent = 'No titles from this source yet.';
          grid.appendChild(empty);
          count.textContent = '';
        } else {
          // the row had pages; the feed simply ends past them
          count.textContent = 'Nothing more to show.';
        }
        done = true;
        loadMore.hidden = true;
        busy = false;
        return;
      }
      const fresh = entries.filter((en) => !shownIds.has(String(en.id)));
      for (const en of fresh) shownIds.add(String(en.id));
      if (fresh.length === 0 && total > 0) {
        count.textContent = query ? `${total} result${total === 1 ? '' : 's'}` : 'Nothing more to show.';
        done = true;
        loadMore.hidden = true;
        busy = false;
        return;
      }
      for (const entry of fresh) {
        grid.appendChild(
          cardEl({
            entry,
            sourceId: src.id,
            onOpen: (en, s) => {
              close();
              onOpenEntry(en, s);
            }
          })
        );
      }
      page = p;
      total += fresh.length;
      count.textContent = query ? `${total} result${total === 1 ? '' : 's'}` : `${total} title${total === 1 ? '' : 's'}`;
      busy = false;
      loadMore.disabled = false;
    }

    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
    back.focus();
    void loadPage(feed.pagesLoaded + 1);
  }

  // ---- "Airing this season" row: MAL entries, not source
  // entries — clicking one runs a normal cross-source search for the title.
  // The section stays hidden while loading so an unavailable feed can't
  // cause a layout shift; it only appears once content exists.
  const seasonSec = document.createElement('section');
  seasonSec.className = 'latest-section season-section';
  seasonSec.hidden = true;
  wrap.appendChild(seasonSec);

  async function loadSeason(): Promise<void> {
    await Promise.resolve(); // let view state finish initializing
    try {
      let entries: AnimeMeta[];
      let seasonVia: DiscoverVia;
      const hit = seasonCache.get(media);
      if (hit && Date.now() - hit.at < SEASON_TTL_MS) {
        entries = hit.entries;
        seasonVia = hit.via;
      } else {
        // Anime: this season's titles. Manga: AniList's trending manga.
        const seasonRes = isManga
          ? await window.sakuga.discoverTop('trending', 1, 'manga').then((r) => ({
              ...r,
              entries: r.entries.map(
                (t) => ({ anilistId: t.anilistId ?? null, malId: t.malId, title: t.title, coverUrl: t.cover }) as AnimeMeta
              )
            }))
          : await window.sakuga.getSeasonNow();
        entries = seasonRes.entries;
        seasonVia = seasonRes.via;
        seasonCache.set(media, { entries, at: Date.now(), via: seasonVia });
      }
      if (entries.length === 0) return; // nothing airing -> no row
      seasonSec.innerHTML = '';
      const header = document.createElement('div');
      header.className = 'latest-header';
      const name = document.createElement('span');
      name.className = 'latest-name';
      name.textContent = W.bottomRow;
      const chip = document.createElement('span');
      chip.className = 'latest-chip';
      // The Discover chain answers season rows from AniList first, the
      // official MyAnimeList API second.
      chip.textContent = seasonVia === 'mal' ? 'MyAnimeList' : 'AniList';
      name.appendChild(chip);
      header.appendChild(name);
      const seasonActs = document.createElement('div');
      seasonActs.className = 'latest-actions';
      header.appendChild(seasonActs);
      seasonSec.appendChild(header);
      const row = document.createElement('div');
      row.className = 'latest-row';
      attachRowArrows(seasonActs, row, W.bottomRow);
      // the whole page AniList answered (25), so a maximized
      // window's row is full; it scrolls like the source rows.
      for (const m of entries.slice(0, 50)) {
        const card = document.createElement('div');
        card.className = 'anime-card';
        card.innerHTML = `
          <div class="card-cover">
            <img loading="lazy" alt="">
          </div>
          <div class="card-title">${esc(m.title)}</div>
        `;
        const malImg = card.querySelector('img');
        const coverBox = card.querySelector<HTMLElement>('.card-cover');
        if (coverBox) coverBox.dataset.initial = initialOf(m.title);
        if (malImg) attachCover(malImg, m.coverUrl);
        const pick = (): void => {
          // an AniList row opens its title page (pick an episode or
          // chapter, then a source), like a search result does.
          const id = Number(m.anilistId ?? 0);
          if (id > 0) {
            location.hash = `#/title/${id}`;
            return;
          }
          input.value = m.title;
          typing.flush(m.title); // no AniList id: ask for it by name
        };
        card.tabIndex = 0;
        card.setAttribute('role', 'link');
        card.setAttribute('aria-label', m.title);
        card.addEventListener('click', pick);
        card.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            pick();
          }
        });
        row.appendChild(card);
      }
      seasonSec.appendChild(row);
      seasonAvailable = true;
      showLatest();
    } catch {
      seasonSec.hidden = true; // unavailable -> row simply not shown
    }
  }

  void loadSeason();

  const searchRow = document.createElement('div');
  searchRow.className = 'search-row';
  searchRow.innerHTML = `
    <input id="browse-input" type="text" placeholder="${W.placeholder}" autocomplete="off">
    <button id="browse-btn" class="btn-primary">Search</button>
    <button id="browse-close" type="button" class="icon-btn search-close" title="Close search" aria-label="Close search">${CLOSE_ICON}</button>
  `;
  // the row is one element anchored to the top of the page; a
  // transform decides where it sits, so the Search section's state change moves
  // one thing (the control) and never reflows the feed. It is FIRST in the
  // document because that is where the section puts it — Tab order follows the
  // state, which is what the keyboard user expects when the section is up.
  wrap.insertBefore(searchRow, wrap.firstChild);

  // Recent-searches dropdown: absolutely positioned, so it takes
  // no space on the page while closed.
  const recentEl = document.createElement('div');
  recentEl.className = 'recent';
  recentEl.hidden = true;
  searchRow.appendChild(recentEl);

  const status = document.createElement('div');
  status.className = 'browse-status';
  wrap.appendChild(status);

  const grid = document.createElement('div');
  grid.className = 'browse-grid';
  wrap.appendChild(grid);

  // The pagination affordance: the provider says whether
  // another page exists (`pageInfo.hasNextPage`, the only paging signal read),
  // so a "Load more" control exists only when it does.
  const moreFoot = document.createElement('div');
  moreFoot.className = 'browse-more';
  moreFoot.hidden = true;
  wrap.appendChild(moreFoot);

  // ---- The Search section's controls ----
  // Five filters and seven sorts, and every value is the provider's own: the
  // genres come from AniList's `GenreCollection`, the tags from its
  // `MediaTagCollection`, and the seasons/formats/statuses/sorts are the enums
  // `shared/search-surface.ts` measured against the live API. Nothing is a
  // hand-written list here, because a control that can name something AniList
  // does not know is a control that answers with nothing.
  //
  // The panel is NOT a section of its own: it belongs to the Search section
  // inside Browse, and it is only in the page while that section is. It sits
  // directly BELOW the search bar — the controls answer the question the bar
  // asked, so they belong under it, above the status line
  // and the grid. (The controls that used to live in Settings > nothing have
  // no other home.)
  const panelEl = document.createElement('div');
  panelEl.className = 'search-panel';
  panelEl.hidden = true;
  wrap.insertBefore(panelEl, status);

  root.appendChild(wrap);

  const input = searchRow.querySelector<HTMLInputElement>('#browse-input')!;
  const btn = searchRow.querySelector<HTMLButtonElement>('#browse-btn')!;
  writeRest(); // the Feed's seat, measured once the rows exist
  input.focus(); // the view's own focus, so typing works: it is NOT the user
  // touching the control, and it happens before the focus listener below exists
  // for exactly that reason — opening Browse must not open its Search section.
  searchRow.addEventListener('keydown', onEscapeKey);
  // The control being touched is what engages the section — on desktop by the
  // click/focus the request names, on the phone by the same focus its Ctrl+K
  // path performs (`ui/mobile-ui.ts`'s `focusBrowseSearch` focuses this input).
  searchRow.addEventListener('click', (e) => {
    // the × closes the section; every other touch of the bar opens it
    if ((e.target as HTMLElement).closest('.search-close')) return;
    setSection(true);
  });
  searchRow.querySelector<HTMLButtonElement>('#browse-close')!.addEventListener('click', (e) => {
    e.stopPropagation();
    closeRecent();
    clearSearch();
    input.blur();
  });

  // ---- The page's own state ----
  // There is no per-view request counter any more: the Search section's
  // request sequence is the typing sink's (shared/search-typing.ts), which is
  // what makes "this answer belongs to the text and parameters the user
  // changed away from" a decision one module makes rather than one the page
  // compares integers about.
  let latestAvailable = false; // true once loadLatestRows finds sources with feeds
  let queryActive = false; // true while the search box holds a query
  let seasonAvailable = false; // true once the season row has content
  let defaultSourceId: string | null = null;
  // Settings are fetched once per view; the default source's section is
  // rendered first in results (phase 7).
  void window.sakuga
    .getSettings()
    .then((s) => {
      defaultSourceId = s.defaultExtensionId;
    })
    .catch(() => {});

  // ---- The Feed: Continue Watching, the
  // per-source Latest rows and the airing-this-season row are one thing to
  // this page — the content Browse shows when it is not in its Search section.
  // One rule decides all of it, so "the section replaces the Feed" and "Esc
  // puts the Feed back" are the same statement run either way, and the seat
  // the search control keeps is measured after it. ----
  let cwAvailable = false; // Continue Watching has rows
  function showLatest(): void {
    cwSec.hidden = !cwAvailable || queryActive || sectionOn;
    latestSec.hidden = !latestAvailable || queryActive || sectionOn;
    seasonSec.hidden = !seasonAvailable || queryActive || sectionOn;
    // The rows the page shows decide where the control sits (it is anchored to
    // the top and pushed down), so the seat is re-measured whenever the
    // Feed's size changes — a new week of rows, or a window resize.
    writeRest();
    // becoming visible is exactly when a row's width becomes
    // measurable, so the same rule that shows the Feed also lets the rows
    // fill to it (already-filled rows measure and stop immediately).
    if (!latestSec.hidden) {
      for (const fill of rowFillHooks) void fill();
    }
  }

  // ---- The Search section ----
  /** Where the control belongs while the Feed is showing: exactly the seat it
   *  had in this page's flow. The element that followed the row in the flow is
   *  `.browse-status` (the idle hint), so its top IS the seat — it moves with
   *  the rows on every window size, every week, and every theme, and it is the
   *  only measurement that cannot drift (measuring the rows themselves would
   *  be measuring the page's guess about its own layout). */
  function feedSeat(): number {
    const seat = status.getBoundingClientRect();
    const top = wrap.getBoundingClientRect().top;
    if (seat.width === 0 && seat.height === 0) return 0; // not laid out yet
    return Math.max(0, Math.round(seat.top - top));
  }

  function writeRest(): void {
    // The row is found, not named: the Feed's rules can run this before the
    // control exists, and "the control, if the page has one" is what is true.
    const row = wrap.querySelector<HTMLElement>('.search-row');
    if (row === null) return;
    // A phone's bar has its sticky place (mobile.css) and no Feed to fly over,
    // so the page writes no seat for it — the sheet's rule owns that layout.
    if (isPhone()) {
      row.style.removeProperty('transform');
      return;
    }
    // the bar lives at the top of Browse in normal flow; opening the
    // Search section swaps what is under it (the Feed fades out, the panel
    // and grid fade in) instead of flying the bar up from below the Feed.
    // The seat measurement is kept for the record but no longer moves it.
    void feedSeat;
    row.style.removeProperty('transform');
  }

  function setSection(on: boolean, ask = true): void {
    if (sectionOn === on) return;
    sectionOn = on;
    remember();
    // One order: the section's reserve first (it decides where the content
    // starts), then the Feed's visibility (it decides the seat), then the row's
    // seat (the transition animates from the old value to the new one), then
    // the grid the section asks for.
    wrap.classList.toggle('search-open', on);
    showLatest();
    if (on && ask) {
      // The section's default state is the grid of every top title, so opening
      // it with nothing typed asks the question that answers it — with the
      // section's own sort, never "no sort" (that is a call for nothing).
      void doSearch(input.value.trim());
    }
  }

  function onEscapeKey(e: KeyboardEvent): void {
    if (!sectionOn) return;
    // The recent-searches dropdown keeps its own Esc (it is the nearer thing
    // the user is doing); the section reverses once that is closed.
    if (recentOpen) return;
    // Esc leaves the section: the query it was asked with is over, so the box
    // is cleared and the Feed comes back. Leaving a typed query in the box
    // while showing the Feed would be two answers from one page.
    clearSearch();
  }

  function clearSearch(): void {
    typing.invalidate(); // any answer on its way belongs to the old text/params
    searchPage = 1;
    shownRows = []; // a closed section keeps no grid to come back to
    shownKey = '';
    hasMore = false;
    panelEl.hidden = true;
    closeSearchPop(genrePop);
    closeSearchPop(tagPop);
    closeSearchPop(advPop);
    grid.innerHTML = '';
    // the section's Load more goes with it (it was left under the
    // feed, pointing at a search that was over).
    moreBtn.hidden = true;
    moreFoot.hidden = true;
    input.value = ''; // the query the section was asked with is over
    queryActive = false;
    setSection(false); // leaving the section: the row's transform reverses
    status.innerHTML = BROWSE_HINT;
    showLatest();
  }

  // ---- Recent searches dropdown ----
  let recentList: string[] = [];
  let recentOpen = false;
  let recentActive = -1;
  let recentSeq = 0;

  function visibleRecent(): string[] {
    const q = input.value.trim().toLowerCase();
    const all = recentList.slice(0, 10);
    if (q === '') return all;
    return all.filter((r) => r.toLowerCase().startsWith(q));
  }

  function renderRecent(): void {
    const items = visibleRecent();
    if (!recentOpen || items.length === 0) {
      recentEl.hidden = true;
      recentActive = -1;
      return;
    }
    recentEl.hidden = false;
    recentEl.innerHTML = '';
    items.forEach((q, i) => {
      const item = document.createElement('div');
      item.className = 'recent-item' + (i === recentActive ? ' active' : '');
      const t = document.createElement('span');
      t.className = 'recent-text';
      t.textContent = q;
      const x = document.createElement('button');
      x.className = 'recent-x';
      x.type = 'button';
      x.setAttribute('aria-label', `Remove "${q}" from recent searches`);
      x.innerHTML =
        '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg>';
      x.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        void removeRecent(q);
      });
      item.append(t, x);
      item.addEventListener('mousedown', () => runRecent(q));
      recentEl.appendChild(item);
    });
    const foot = document.createElement('div');
    foot.className = 'recent-foot';
    const clear = document.createElement('button');
    clear.className = 'recent-clear';
    clear.type = 'button';
    clear.textContent = 'Clear all';
    clear.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      void clearAllRecent();
    });
    foot.appendChild(clear);
    recentEl.appendChild(foot);
  }

  async function openRecent(): Promise<void> {
    const my = ++recentSeq;
    recentOpen = true;
    try {
      const list = await window.sakuga.listRecentSearches(media);
      if (my !== recentSeq) return;
      recentList = list.map((r) => r.query);
    } catch {
      if (my !== recentSeq) return;
      recentList = [];
    }
    renderRecent();
  }

  function closeRecent(): void {
    recentSeq++;
    recentOpen = false;
    recentActive = -1;
    recentEl.hidden = true;
  }

  /** keep the words in the box as a recent search (a finished search). */
  function keepSearch(): void {
    const q = input.value.trim();
    if (q !== '') void window.sakuga.recordSearch(q, media).catch(() => {});
  }

  function runRecent(q: string): void {
    input.value = q;
    keepSearch();
    closeRecent();
    typing.flush(q);
  }

  async function removeRecent(q: string): Promise<void> {
    await window.sakuga.removeRecentSearch(q, media).catch(() => {});
    const list = await window.sakuga.listRecentSearches(media).catch(() => null);
    if (list) recentList = list.map((r) => r.query);
    renderRecent();
  }

  async function clearAllRecent(): Promise<void> {
    await window.sakuga.clearRecentSearches(media).catch(() => {});
    recentList = [];
    renderRecent();
  }

  async function doSearch(query: string, nextPage?: number): Promise<void> {
    // A token for this request. Anything that changes the text or a
    // control makes it stale, which is what keeps the grid the user was
    // looking at on screen while the new answer is coming — the grid is only
    // swapped when an answer that is still current arrives.
    const my = typing.beginRequest();
    // a question is page 1; only Load more asks for a later page, and
    // the page number moves when that page has arrived (a new search after
    // Load more used to ask for page 3 of the new words).
    const more = nextPage !== undefined;
    const page = more ? nextPage : 1;
    if (!more) searchPage = 1;
    remember();
    // The section's grid asks with no text ("every top title"); a question
    // with no words is not something to offer again later.
    // a search is recorded when it is finished (Enter, Search, a recent
    // search picked, or a result opened), not on every pause while typing.
    // The grid already on the screen stays there while this request is
    // flying. Clearing it here is what would flash an empty page to a user
    // who is typing; a page that has never answered shows the skeleton.
    if (!more && grid.querySelector('.anime-card') === null) grid.innerHTML = skeleton(8);
    if (!more) status.textContent = '';
    if (more) setMoreBusy(true);
    // AniList's shared budget can make an answer wait; say so rather
    // than leave a skeleton that looks like nothing is happening.
    const slow = setTimeout(() => {
      if (!typing.isCurrent(my)) return;
      if (more) moreBtn.textContent = 'Waiting for AniList…';
      else status.textContent = 'Waiting for AniList…';
    }, 4000);
    // the grid asks AniList for titles. The states a search
    // can be in are the ones this page can name honestly: asking (the
    // skeleton), nothing found, and what AniList said when it did not answer.
    let got: BrowseTitlesResult;
    try {
      got = await window.sakuga.browseTitles({
        query,
        page,
        sort: sortKey,
        filters: searchParams(),
        altNames: altNamesForShown(lastRows, query, SEARCH_ALT_NAME_LIMIT),
        media: isManga ? 'MANGA' : 'ANIME'
      });
    } catch (e) {
      clearTimeout(slow);
      if (more) setMoreBusy(false);
      if (!typing.isCurrent(my)) return;
      const msg = e instanceof Error ? e.message : String(e);
      if (more) {
        // a failed later page keeps the grid; the button asks again
        moreNote.textContent = `Page ${page} did not load: ${msg}`;
        return;
      }
      grid.innerHTML = '';
      panelEl.hidden = true;
      status.textContent = msg;
      status.appendChild(reportProblemButton());
      return;
    }
    clearTimeout(slow);
    if (more) setMoreBusy(false);
    if (!typing.isCurrent(my)) return; // stale: a newer text or parameters won
    if (more && got.error) {
      moreNote.textContent = `Page ${page} did not load: ${got.error}`;
      return;
    }
    if (more) searchPage = page;
    showTitles(query, got);
  }

  // Offline banner: on reconnect, re-run what the user is
  // looking at — the active search, or the latest rows. Failed rows have
  // no cache entry, so they refetch; healthy rows keep their cache.
  function onReconnect(): void {
    if (queryActive) void doSearch(input.value.trim());
    else void loadLatestRows();
  }
  window.addEventListener('sakuga:reconnect', onReconnect);

  // ---- The Search section's parameters and controls ----
  //
  // Every control changes what the section ASKS — the arguments arrive with
  // the request, and 2a measured that one document carries every filter. The
  // client-side filters this page used to run over one page are gone with this
  // (named in the same commit as their replacement): they rendered "N of M
  // titles", where M is one page of a list the provider never said was
  // complete, and an unseen title cannot be filtered by a row the grid never
  // got. Their replacement is the same five questions asked as arguments, so
  // the grid shows what the provider answers and the count says what it
  // answered.
  let sortKey: SearchSortKey | string = SEARCH_DEFAULT_SORT;
  let searchPage = 1;
  let hasMore = false; // the provider said there is another page
  // The titles the section is showing right now. reads them for
  // the names of a title the user typed another of its names: some spellings
  // answer nothing at the provider, and the page is the only place those names
  // exist. `altNamesForShown` only offers names when the typed text is one of
  // them, so an unrelated search costs nothing extra.
  let lastRows: AnimeMeta[] = [];
  // every row of every page on screen, and the question they answer
  // (kept in the section's memory so coming back shows the same grid).
  let shownRows: AnimeMeta[] = [];
  let shownKey = '';
  const SHOWN_ROWS_CAP = 1200;
  const pickGenre = new Set<string>(); // GenreCollection names
  const pickTag = new Set<string>(); // MediaTagCollection spellings
  // Format and Airing status became single-pick dropdowns
  // (the Season/Year machinery) — the page keeps ONE picked value each,
  // '' meaning "any". The provider's arguments stay list-shaped (`format_in`
  // and `status_in`, measured), so searchParams below still sends a one-item
  // list when something is picked.
  let formatPick = ''; // one MediaFormat name, '' = any format
  let statusPick = ''; // one MediaStatus name, '' = any airing status
  let seasonPick = ''; // `season:` answers one MediaSeason (measured)
  let yearPick: number | null = null; // `seasonYear: Int` — one year, no range
  let countryPick = ''; // manga: one CountryCode ('' = any country)
  // English dub (anime) and AniList's advanced filters
  let dubPick = ''; // '' | 'dub' | 'nodub'
  let adv: AdvancedState = emptyAdvanced();
  // adult tags show only with the adult setting for this media
  let adultTags = false;
  void window.sakuga
    .getSettings()
    .then((st) => {
      adultTags = isManga ? st.mangaAdult === true : st.anilistAdult === true;
    })
    .catch(() => {});
  // The provider's own values, fetched the first time a control needs them.
  let genreNames: string[] | null = null;
  let tagValues: TagValueInfo[] | null = null;
  let valuesError: string | null = null; // why a control has no values

  // The live-typing policy is one module (unit-tested in
  // tests/search-typing.test.ts), so the section's request count is a stated
  // number rather than a literal inside a DOM listener. The view hands it a
  // keystroke or a press of Enter, and it asks for the text the user paused on.
  const typing = createSearchTyping({
    ask: (q: string) => void applySearchInput(q)
  });

  function searchParams(): SearchFilterInput {
    return {
      genres: pickGenre.size > 0 ? [...pickGenre] : null,
      tags: pickTag.size > 0 ? [...pickTag] : null,
      year: yearPick,
      season: seasonPick === '' ? null : seasonPick,
      formats: formatPick === '' ? null : [formatPick],
      status: statusPick === '' ? null : [statusPick],
      country: isManga ? (countryPick === '' ? null : countryPick) : adv.country === '' ? null : adv.country,
      dub: !isManga && (dubPick === 'dub' || dubPick === 'nodub') ? dubPick : null,
      licensedBy: adv.site !== null ? [adv.site] : null,
      source: adv.source === '' ? null : [adv.source],
      yearRange: adv.year.min !== null || adv.year.max !== null ? adv.year : null,
      countRange: adv.count.min !== null || adv.count.max !== null ? adv.count : null,
      sizeRange: adv.size.min !== null || adv.size.max !== null ? adv.size : null,
      doujin: adv.doujin ? true : null,
      minTagRank: adv.minTagRank
    };
  }

  function activeFilters(): number {
    return (
      pickGenre.size +
      pickTag.size +
      (formatPick === '' ? 0 : 1) +
      (statusPick === '' ? 0 : 1) +
      (seasonPick === '' ? 0 : 1) +
      (yearPick === null ? 0 : 1) +
      (countryPick === '' ? 0 : 1) +
      (dubPick === '' ? 0 : 1) +
      advancedCount()
    );
  }

  /** how many advanced filters are on (the button's count). */
  function advancedCount(): number {
    return (
      (adv.site !== null ? 1 : 0) +
      (adv.country !== '' ? 1 : 0) +
      (adv.source !== '' ? 1 : 0) +
      (adv.year.min !== null || adv.year.max !== null ? 1 : 0) +
      (adv.count.min !== null || adv.count.max !== null ? 1 : 0) +
      (adv.size.min !== null || adv.size.max !== null ? 1 : 0) +
      (adv.doujin ? 1 : 0) +
      (adv.minTagRank !== null ? 1 : 0)
    );
  }

  /** Any control moved: ask again with the new arguments. One request, the
   *  same document, a different argument set — which is what 2a measured as
   *  the cost of a Search interaction. The grid on screen is not cleared here,
   *  so a change never flashes an empty page while the new one is coming. */
  function applySearchParams(): void {
    if (!sectionOn) return; // a control the page is not showing changes nothing
    searchPage = 1;
    // doSearch() takes a fresh token, which is what makes an answer that is
    // still on its way for the OLD parameters stale.
    void doSearch(input.value.trim());
  }

  /** One control group: a title line and the controls under it. One builder,
   *  so six controls cannot drift apart in shape. */
  function searchGroup(title: string): HTMLElement {
    const g = document.createElement('div');
    g.className = 'search-group';
    const head = document.createElement('div');
    head.className = 'search-group-title';
    head.textContent = title;
    g.appendChild(head);
    panelEl.appendChild(g);
    return g;
  }

  /** A chip the section toggles. `word` is what the user reads and `value`
   *  what the provider is asked for; both come from one table in
   *  shared/search-surface.ts, so a label can never disagree with the argument
   *  it sends — and a value the provider does not know is not in the table,
   *  so it cannot be clicked (that is the thing 2b's test guards). */
  function searchChip(word: string, value: string, chosen: Set<string>): HTMLElement {
    const c = document.createElement('button');
    c.type = 'button';
    c.className = 'chip chip-btn search-chip' + (chosen.has(value) ? ' active' : '');
    c.textContent = word;
    c.addEventListener('click', (e) => {
      e.stopPropagation();
      if (chosen.has(value)) void chosen.delete(value);
      else chosen.add(value);
      c.classList.toggle('active', chosen.has(value));
      void applySearchParams();
    });
    return c;
  }

  /** A control whose API argument answers exactly one value (`season:` and
   *  `seasonYear:` are single-value arguments, measured — `year: String`, the
   *  range form, does not exist), so its UI control is a select: chips would
   *  offer a combination the provider cannot answer. */
  function searchSelect(
    label: string,
    options: { value: string; word: string }[]
  ): HTMLSelectElement {
    const sel = document.createElement('select');
    sel.className = 'setting-select filter-select';
    sel.setAttribute('aria-label', label);
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.word;
      sel.appendChild(opt);
    }
    return sel;
  }

  // ---- Sort: exactly the seven the surface has, with the surface's labels --
  // There is no eighth option here and no date-added one: the surface has no
  // enum for it (2a read MediaSort out of the schema), and a control named
  // after something the provider cannot answer is the thing that step refused
  // to build.
  const sortGroup = searchGroup('Sort');
  const sortSel = searchSelect(
    'Sort the grid by',
    SEARCH_SORTS.map((s) => ({ value: s.key, word: s.label }))
  );
  sortGroup.appendChild(sortSel);
  const defaultSortIndex = SEARCH_SORTS.map((s) => s.key).indexOf(SEARCH_DEFAULT_SORT);
  if (defaultSortIndex >= 0) sortSel.selectedIndex = defaultSortIndex;
  sortSel.addEventListener('change', () => {
    const asked = sortSel.value;
    sortKey = SEARCH_SORTS.some((s) => s.key === asked) ? asked : SEARCH_DEFAULT_SORT;
    void applySearchParams();
  });

  // ---- Genres: the provider's own names (GenreCollection) ----
  async function fillGenreChips(): Promise<void> {
    if (genreNames === null) {
      try {
        const got = await window.sakuga.discoverGenres();
        genreNames = got.entries
          .map((g) => (typeof g.name === 'string' ? g.name.trim() : ''))
          .filter((n) => n !== '');
      } catch (e) {
        valuesError = e instanceof Error ? e.message : String(e);
        return;
      }
    }
    genrePop.innerHTML = '';
    for (const name of genreNames) genrePop.appendChild(searchChip(name, name, pickGenre));
    if (genreNames.length === 0) {
      const note = document.createElement('div');
      note.className = 'search-note';
      note.textContent = valuesError || 'AniList gave no genres.';
      genrePop.appendChild(note);
    }
  }

  const genreGroup = searchGroup('Genres');
  const genreBtn = document.createElement('button');
  genreBtn.type = 'button';
  genreBtn.className = 'btn-ghost filter-select search-toggle';
  genreBtn.textContent = 'Genres';
  genreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSearchPop(genrePop, genreGroup, () => void fillGenreChips());
  });
  genreGroup.appendChild(genreBtn);
  const genrePop = document.createElement('div');
  genrePop.className = 'search-pop';
  genrePop.hidden = true;
  genreGroup.appendChild(genrePop);

  // ---- Tags (an earlier version the provider's whole tag list in ONE wide
  //      grid with a filter line — this supersedes the old letter index) ----
  // The user's second report asks for AniList's own tag page: every tag in
  // one uniform grid you scroll (the right-hand scrollbar is a control you
  // can grab), plus a filter line at the top of the section. Reaching a tag
  // is therefore scrolling and typing, never a letter question: the letter
  // index is gone, and the tag list stays ONE provider call
  // (`searchTagValues`) whatever the filter line says — filtering is local,
  // so typing never re-asks the provider and never clears a picked tag.
  const tagGroup = searchGroup('Tags');
  /* Item 6 asked for a WIDE grid: the pop takes its width from the group
   *  it hangs from (`.search-pop` is `left: 0; right: 0` of its positioned
   *  group), so the Tags group is told to be the content column — a group
   *  holding one control would otherwise shrink-wrap to that control. */
  tagGroup.classList.add('search-tag-group');
  const tagBtn = document.createElement('button');
  tagBtn.type = 'button';
  tagBtn.className = 'btn-ghost filter-select search-toggle';
  tagBtn.textContent = 'Tags';
  tagBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSearchPop(tagPop, tagGroup, () => void renderTagGrid());
  });
  tagGroup.appendChild(tagBtn);
  const tagPop = document.createElement('div');
  tagPop.className = 'search-pop search-tag-pop';
  tagPop.hidden = true;
  tagGroup.appendChild(tagPop);

  // The filter line: a real text field (the section's own control, not the
  // page's search bar) whose value is a local question — "which of the tags
  // I can already see do I mean". Empty means all of them, so nothing is
  // hidden behind an empty box, and a value that matches nothing says so
  // rather than showing an empty grid.
  const tagFilter = document.createElement('input');
  tagFilter.type = 'text';
  tagFilter.className = 'search-tag-filter';
  tagFilter.setAttribute('aria-label', 'Filter the tag list — empty shows every tag');
  const tagFilterChanged = (): void => {
    // The filter line's value is read here and nowhere else: it is never
    // part of the search request, only of the list of chips drawn below it.
    const typed = typeof tagFilter.value === 'string' ? tagFilter.value : '';
    if (typed === tagQuery) return;
    tagQuery = typed;
    void renderTagGrid();
  };
  tagFilter.addEventListener('change', tagFilterChanged);
  tagFilter.addEventListener('input', tagFilterChanged);

  // The grid itself: every tag that matches, as the same equal-cell chips
  // Genres uses (one cell metric, one gap token — the two lists read the
  // same). The pop is height-capped and the grid scrolls inside it down a
  // visible track (`ui/app.css`: `overflow` on both axes, styled
  // ::-webkit-scrollbar thumb + track), so a long tag list grows sideways
  // and scrolls short instead of making the PAGE long.
  const tagGrid = document.createElement('div');
  tagGrid.className = 'search-tag-grid';

  /** The filter line's current value ('' = every tag). Local only: it is
   *  never sent to the provider — the tag list is fetched once, and typing
   *  in the line re-renders the grid from that list. */
  let tagQuery = '';

  function tagMatches(name: string): boolean {
    if (tagQuery === '') return true;
    return name.toLowerCase().indexOf(tagQuery.toLowerCase().trim()) >= 0;
  }

  async function renderTagGrid(): Promise<void> {
    // the line and the grid are in the pop at once; the chips follow
    // when the provider answers (a slow answer showed an empty pop).
    if (!tagPop.contains(tagGrid)) {
      tagPop.replaceChildren(tagFilter, tagGrid);
    }
    if (tagValues === null) {
      try {
        const got = await window.sakuga.searchTagValues();
        if (got.error !== null) valuesError = got.error;
        else tagValues = got.values;
      } catch (e) {
        valuesError = e instanceof Error ? e.message : String(e);
      }
    }
    // the filter line stays in place while typing (re-adding it took
    // the caret away after every letter); only the chips and notes change.
    if (tagFilter.parentElement !== tagPop) tagPop.prepend(tagFilter);
    if (tagGrid.parentElement !== tagPop) tagPop.insertBefore(tagGrid, tagFilter.nextSibling);
    for (const n of Array.from(tagPop.querySelectorAll(':scope > .search-note'))) n.remove();
    tagGrid.innerHTML = '';
    if (tagValues === null) {
      const note = document.createElement('div');
      note.className = 'search-note';
      const why = typeof valuesError === 'string' ? valuesError : '';
      note.textContent =
        why === ''
          ? 'Anime data is unavailable right now.'
          : 'Anime data is unavailable right now \u2014 ' + why;
      tagPop.appendChild(note);
      return;
    }
    // grouped by AniList's own categories (its Advanced Genre & Tag
    // Filters); adult tags only with the adult setting for this media.
    const allowed = (t: TagValueInfo): boolean => adultTags || t.isAdult !== true || pickTag.has(t.name);
    const total = tagValues.filter(allowed).length;
    const shown = tagValues.filter((t) => typeof t.name === 'string' && tagMatches(t.name) && allowed(t));
    const names = shown.map((t) => t.name);
    const groups = new Map<string, string[]>();
    for (const t of shown) {
      const cat = (t.category || 'Other').replace(/-/g, ' / ');
      const list = groups.get(cat) ?? [];
      list.push(t.name);
      groups.set(cat, list);
    }
    for (const [cat, list] of groups) {
      const head = document.createElement('div');
      head.className = 'search-tag-cat';
      head.textContent = cat;
      tagGrid.appendChild(head);
      for (const n of list) tagGrid.appendChild(searchChip(n, n, pickTag));
    }
    const note = document.createElement('div');
    note.className = 'search-note';
    note.textContent =
      names.length === 0 && tagQuery !== ''
        ? `No tag of the ${total} the provider knows matches "${tagQuery}" — clear the filter line to see the rest.`
        : tagQuery === ''
          ? `${total} tags the provider knows — pick a chip to ask for it. The grid scrolls (wheel, drag, keyboard) and the filter line narrows it; a picked tag stays picked whatever the filter says.`
          : `${names.length} of the ${total} tags match "${tagQuery}" — pick a chip to ask for it.`;
    tagPop.appendChild(note);
  }

  // ---- Format / Season / Year / Airing status ----
  // (Season and year answer single-value arguments, so they were selects.
  // Format and Airing status are dropdowns now too — the
  // provider's arguments stay lists, but the UI question is one value at a
  // time, which matches how the API is actually filtered in practice.)
  // manga has its own formats and statuses (AniList's own enums),
  // a Country of origin, and no Season.
  const FORMATS: ReadonlyArray<{ value: string; label: string }> = isManga ? SEARCH_MANGA_FORMATS : SEARCH_FORMATS;
  const STATUSES: ReadonlyArray<{ value: string; label: string }> = isManga ? SEARCH_MANGA_STATUSES : SEARCH_STATUSES;
  const formatGroup = searchGroup('Format');
  const formatSel = searchSelect(
    'Format',
    [
      { value: '', word: 'Any format' },
      ...FORMATS.map((f) => ({ value: f.value, word: f.label }))
    ]
  );
  formatGroup.appendChild(formatSel);
  formatSel.addEventListener('change', () => {
    const asked = formatSel.value;
    formatPick =
      FORMATS.some((f) => f.value === asked) ? asked : '';
    void applySearchParams();
  });

  const seasonGroup = searchGroup('Season');
  if (isManga) seasonGroup.remove();
  const seasonSel = searchSelect(
    'Season',
    [
      { value: '', word: 'Any season' },
      ...SEARCH_SEASONS.map((s) => ({ value: s.value, word: s.label }))
    ]
  );
  seasonGroup.appendChild(seasonSel);
  seasonSel.addEventListener('change', () => {
    seasonPick = SEARCH_SEASONS.some((s) => s.value === seasonSel.value)
      ? seasonSel.value
      : '';
    void applySearchParams();
  });

  // The years are a range the user types, not a list of provider values:
  // `seasonYear: Int` is an Int (measured), and `year: String` — the
  // "2010-2012" range form the release request's table guessed — does not
  // exist, so the control asks for one year and never draws a range band.
  const yearGroup = searchGroup('Year');
  const yearOptions = [{ value: '', word: 'Any year' }];
  for (
    let y = new Date().getFullYear();
    y >= 1985;
    y--
  ) {
    yearOptions.push({ value: String(y), word: String(y) });
  }
  const yearSel = searchSelect('Year', yearOptions);
  yearGroup.appendChild(yearSel);
  yearSel.addEventListener('change', () => {
    const n = Number(yearSel.value);
    yearPick = Number.isInteger(n) && n >= 1000 && n <= 9999 ? n : null;
    void applySearchParams();
  });

  const statusGroup = searchGroup(W.statusGroup);
  const statusSel = searchSelect(
    W.statusGroup,
    [
      { value: '', word: W.anyStatus },
      ...STATUSES.map((s) => ({ value: s.value, word: s.label }))
    ]
  );
  statusGroup.appendChild(statusSel);
  statusSel.addEventListener('change', () => {
    const asked = statusSel.value;
    statusPick =
      STATUSES.some((s) => s.value === asked) ? asked : '';
    void applySearchParams();
  });

  let countrySelRef: HTMLSelectElement | null = null;
  if (isManga) {
    const countryGroup = searchGroup('Country');
    const countrySel = searchSelect('Country of origin', [
      { value: '', word: 'Any country' },
      ...SEARCH_COUNTRIES.map((c) => ({ value: c.value, word: c.label }))
    ]);
    countryGroup.appendChild(countrySel);
    countrySel.addEventListener('change', () => {
      const asked = countrySel.value;
      countryPick = SEARCH_COUNTRIES.some((c) => c.value === asked) ? asked : '';
      void applySearchParams();
    });
    countrySelRef = countrySel;
  }

  // ---- English dub (anime). Whether a title HAS a dub is the
  // community MAL-Dubs list's answer (core/dubs.ts), never a source's. ----
  let dubSelRef: HTMLSelectElement | null = null;
  if (!isManga) {
    const dubGroup = searchGroup('Dub');
    const dubSel = searchSelect('English dub', [
      { value: '', word: 'Any' },
      { value: 'dub', word: 'English dub' },
      { value: 'nodub', word: 'No English dub' }
    ]);
    dubSel.title = 'From the MAL-Dubs list of anime with an English dub. A title with no MyAnimeList id cannot be known either way, so it is left out when this is set.';
    dubGroup.appendChild(dubSel);
    dubSel.addEventListener('change', () => {
      dubPick = dubSel.value === 'dub' || dubSel.value === 'nodub' ? dubSel.value : '';
      void applySearchParams();
    });
    dubSelRef = dubSel;
  }

  // ---- AniList's advanced filters, behind a small square button
  // (AniList's own pattern) so the row stays one row. ----
  const advGroup = searchGroup('');
  advGroup.classList.add('search-adv-group');
  advGroup.querySelector('.search-group-title')?.remove();
  const advBtn = document.createElement('button');
  advBtn.type = 'button';
  advBtn.className = 'btn-ghost search-adv-btn';
  advBtn.title = 'Advanced filters';
  advBtn.setAttribute('aria-label', 'Advanced filters');
  advBtn.innerHTML = ADV_ICON + '<span class="search-adv-count" hidden></span>';
  advGroup.appendChild(advBtn);
  const advPop = document.createElement('div');
  advPop.className = 'search-pop search-adv-pop';
  advPop.hidden = true;
  advGroup.appendChild(advPop);
  advBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSearchPop(advPop, advGroup, () => void renderAdvanced());
  });
  let linkSites: LinkSourceInfo[] | null = null;

  function paintAdvCount(): void {
    const n = advancedCount();
    const c = advBtn.querySelector<HTMLElement>('.search-adv-count');
    if (c) {
      c.hidden = n === 0;
      c.textContent = String(n);
    }
    advBtn.classList.toggle('active', n > 0);
  }

  function applyAdvanced(): void {
    paintAdvCount();
    void applySearchParams();
  }

  /** One labelled cell of the sheet. */
  function advCell(label: string): HTMLElement {
    const cell = document.createElement('div');
    cell.className = 'search-adv-cell';
    const t = document.createElement('div');
    t.className = 'search-group-title';
    t.textContent = label;
    cell.appendChild(t);
    return cell;
  }

  /** A two-handle range (AniList's sliders). Ends mean "any"; the top end
   *  means "and more". Asks on release, shows the numbers while dragging. */
  function rangeCell(
    label: string,
    ends: { min: number; max: number },
    value: SearchRange,
    set: (r: SearchRange) => void
  ): HTMLElement {
    const cell = advCell(label);
    const words = document.createElement('span');
    words.className = 'search-range-words';
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'search-range-clear';
    clear.setAttribute('aria-label', `Reset ${label}`);
    clear.textContent = '×';
    const headRow = cell.firstElementChild as HTMLElement;
    headRow.append(words, clear);
    const box = document.createElement('div');
    box.className = 'search-range';
    const lo = document.createElement('input');
    const hi = document.createElement('input');
    for (const [inp, which] of [[lo, 'from'], [hi, 'to']] as const) {
      inp.type = 'range';
      inp.min = String(ends.min);
      inp.max = String(ends.max);
      inp.step = '1';
      inp.setAttribute('aria-label', `${label} ${which}`);
      box.appendChild(inp);
    }
    lo.value = String(value.min ?? ends.min);
    hi.value = String(value.max ?? ends.max);
    const read = (): SearchRange => {
      let a = Number(lo.value);
      let b = Number(hi.value);
      if (a > b) [a, b] = [b, a];
      return { min: a > ends.min ? a : null, max: b < ends.max ? b : null };
    };
    const paint = (): void => {
      const r = read();
      const on = r.min !== null || r.max !== null;
      words.textContent = on ? `${r.min ?? ends.min} – ${r.max === null ? ends.max + '+' : r.max}` : '';
      clear.hidden = !on;
      const span = ends.max - ends.min || 1;
      const a = ((Math.min(Number(lo.value), Number(hi.value)) - ends.min) / span) * 100;
      const b = ((Math.max(Number(lo.value), Number(hi.value)) - ends.min) / span) * 100;
      box.style.setProperty('--lo', `${a}%`);
      box.style.setProperty('--hi', `${b}%`);
    };
    for (const inp of [lo, hi]) {
      inp.addEventListener('input', paint);
      inp.addEventListener('change', () => {
        set(read());
        applyAdvanced();
      });
    }
    clear.addEventListener('click', (e) => {
      e.stopPropagation();
      lo.value = String(ends.min);
      hi.value = String(ends.max);
      paint();
      set({ min: null, max: null });
      applyAdvanced();
    });
    paint();
    cell.appendChild(box);
    return cell;
  }

  async function renderAdvanced(): Promise<void> {
    advPop.replaceChildren();
    const grid = document.createElement('div');
    grid.className = 'search-adv-grid';
    advPop.appendChild(grid);

    // Streaming on / Readable on: the sites AniList lists for the medium.
    const siteCell = advCell(isManga ? 'Readable on' : 'Streaming on');
    const siteSel = searchSelect(isManga ? 'Readable on' : 'Streaming on', [{ value: '', word: 'Any' }]);
    siteCell.appendChild(siteSel);
    grid.appendChild(siteCell);
    const fillSites = (): void => {
      for (const l of linkSites ?? []) {
        const o = document.createElement('option');
        o.value = String(l.id);
        o.textContent = isManga && l.language ? `${l.site} (${l.language})` : l.site;
        siteSel.appendChild(o);
      }
      siteSel.value = adv.site === null ? '' : String(adv.site);
    };
    if (linkSites) fillSites();
    else {
      void window.sakuga
        .searchLinkSources(isManga ? 'MANGA' : 'ANIME')
        .then((l) => {
          linkSites = l;
          fillSites();
        })
        .catch(() => {
          siteSel.disabled = true;
          siteSel.title = 'AniList did not answer with its list of sites.';
        });
    }
    siteSel.addEventListener('change', () => {
      const n = Number(siteSel.value);
      adv.site = Number.isInteger(n) && n > 0 ? n : null;
      applyAdvanced();
    });

    if (!isManga) {
      const cc = advCell('Country of origin');
      const sel = searchSelect('Country of origin', [
        { value: '', word: 'Any' },
        ...SEARCH_COUNTRIES.map((c) => ({ value: c.value, word: c.label }))
      ]);
      sel.value = adv.country;
      sel.addEventListener('change', () => {
        adv.country = SEARCH_COUNTRIES.some((c) => c.value === sel.value) ? sel.value : '';
        applyAdvanced();
      });
      cc.appendChild(sel);
      grid.appendChild(cc);
    }

    const srcCell = advCell('Source material');
    const srcSel = searchSelect('Source material', [
      { value: '', word: 'Any' },
      ...SEARCH_SOURCES.map((x) => ({ value: x.value, word: x.label }))
    ]);
    srcSel.value = adv.source;
    srcSel.addEventListener('change', () => {
      adv.source = SEARCH_SOURCES.some((x) => x.value === srcSel.value) ? srcSel.value : '';
      applyAdvanced();
    });
    srcCell.appendChild(srcSel);
    grid.appendChild(srcCell);

    grid.appendChild(rangeCell('Year range', SEARCH_RANGES.year, adv.year, (r) => (adv.year = r)));
    grid.appendChild(
      rangeCell(isManga ? 'Chapters' : 'Episodes', isManga ? SEARCH_RANGES.chapters : SEARCH_RANGES.episodes, adv.count, (r) => (adv.count = r))
    );
    grid.appendChild(
      rangeCell(isManga ? 'Volumes' : 'Duration (minutes)', isManga ? SEARCH_RANGES.volumes : SEARCH_RANGES.duration, adv.size, (r) => (adv.size = r))
    );

    // Minimum tag percentage: how strongly a picked tag must apply.
    const rankCell = advCell('Minimum tag percentage');
    const rankWords = document.createElement('span');
    rankWords.className = 'search-range-words';
    (rankCell.firstElementChild as HTMLElement).appendChild(rankWords);
    const rank = document.createElement('input');
    rank.type = 'range';
    rank.className = 'search-rank';
    rank.min = '0';
    rank.max = '100';
    rank.value = String(adv.minTagRank ?? 0);
    rank.setAttribute('aria-label', 'Minimum tag percentage');
    const paintRank = (): void => {
      rankWords.textContent = Number(rank.value) > 0 ? `${rank.value}%` : 'Any';
    };
    rank.addEventListener('input', paintRank);
    rank.addEventListener('change', () => {
      const n = Number(rank.value);
      adv.minTagRank = n > 0 ? n : null;
      applyAdvanced();
    });
    paintRank();
    rankCell.appendChild(rank);
    const rankNote = document.createElement('div');
    rankNote.className = 'search-note';
    rankNote.textContent = 'Applies to the tags you pick.';
    rankCell.appendChild(rankNote);
    grid.appendChild(rankCell);

    const dj = advCell('Doujin');
    const djLabel = document.createElement('label');
    djLabel.className = 'search-check';
    const djBox = document.createElement('input');
    djBox.type = 'checkbox';
    djBox.checked = adv.doujin;
    djBox.addEventListener('change', () => {
      adv.doujin = djBox.checked;
      applyAdvanced();
    });
    djLabel.append(djBox, document.createTextNode(' Doujin only (not licensed)'));
    dj.appendChild(djLabel);
    grid.appendChild(dj);

    const foot = document.createElement('div');
    foot.className = 'search-adv-foot';
    const clearAll = document.createElement('button');
    clearAll.type = 'button';
    clearAll.className = 'btn-ghost';
    clearAll.textContent = 'Clear advanced filters';
    clearAll.addEventListener('click', (e) => {
      e.stopPropagation();
      adv = emptyAdvanced();
      applyAdvanced();
      void renderAdvanced();
    });
    foot.appendChild(clearAll);
    advPop.appendChild(foot);
  }

  /** The grid: one card per title, the shared card builder. A row IS a title,
   *  so its click opens that title's page — not a source's page. */
  function makeGrid(rows: AnimeMeta[]): HTMLElement {
    const g = document.createElement('div');
    g.className = 'anime-grid';
    for (const m of rows) {
      g.appendChild(
        cardEl({
          entry: {
            id: String(m.anilistId ?? ''),
            title: m.title,
            cover: m.coverUrl
          },
          sourceId: '',
          onOpen: (card) => {
            const id = Number(card.id);
            // A row AniList did not give an id for has no title page to name.
            if (id > 0) {
              keepSearch(); // the search that found it was a real one
              location.hash = `#/title/${id}`;
            }
          }
        })
      );
    }
    return g;
  }

  /** Paint one answer. The provider's rows are the grid: nothing here filters
   *  them locally any more, because the filter is in the request (see
   *  applySearchParams), and a page of results the app then trimmed would
   *  describe a list the provider never said was complete. */
  function renderTitles(rows: AnimeMeta[], error: string | null, query: string): void {
    if (searchPage === 1) grid.innerHTML = ''; // a new search replaces the
    // grid; a later page joins the one the user is already looking at.
    if (error !== null) {
      status.innerHTML = `<span class="error-text">${esc(error)}</span>`;
      status.appendChild(reportProblemButton());
      panelEl.hidden = true;
      return;
    }
    panelEl.hidden = false;
    if (rows.length === 0) {
      const none = document.createElement('div');
      none.className = 'empty-text';
      none.textContent =
        query === ''
          ? 'No title matches the current search.'
          : `No title matches "${query}".`;
      grid.appendChild(none);
      status.textContent = '0 titles';
      return;
    }
    // a later page joins the grid already on screen. A second grid
    // per page left the first page's last row short (blank cells).
    const existing = searchPage > 1 ? grid.querySelector<HTMLElement>(':scope > .anime-grid') : null;
    if (existing) existing.append(...Array.from(makeGrid(rows).children));
    else grid.appendChild(makeGrid(rows));
    const shown = grid.querySelectorAll('.anime-card').length;
    status.textContent =
      `${searchSortLabel(sortKey)} · ${shown} title${shown === 1 ? '' : 's'}` +
      (searchPage > 1 ? ` · page ${searchPage}` : '') +
      (activeFilters() > 0 ? ` · ${activeFilters()} filter${activeFilters() === 1 ? '' : 's'} on` : '');
  }

  /** The answer is painted, and the provider's own paging signal decides
   *  whether a "Load more" control exists at all (`pageInfo.hasNextPage` is
   *  the only paging signal read). */
  function showTitles(query: string, got: BrowseTitlesResult): void {
    const rows = Array.isArray(got.entries) ? got.entries : [];
    // What the next typed query may read names from.
    lastRows = searchPage === 1 ? rows : [...lastRows, ...rows].slice(0, 48);
    hasMore = got.hasNextPage === true;
    if (!got.error) {
      shownRows = searchPage === 1 ? rows.slice() : [...shownRows, ...rows].slice(0, SHOWN_ROWS_CAP);
      shownKey = askKey();
    }
    renderTitles(rows, got.error, query);
    // A control the provider could not be asked about is shown, not dropped:
    // a grid that quietly ignores a filter the user switched on is a lie.
    for (const r of Array.isArray(got.rejected) ? got.rejected : []) {
      const note = document.createElement('div');
      note.className = 'search-note';
      note.textContent = `AniList cannot be asked for "${r.value}" (${r.control}).`;
      status.appendChild(note);
    }
    moreBtn.hidden = !hasMore;
    moreFoot.hidden = !hasMore;
    moreNote.textContent = '';
    remember();
  }

  // The pagination affordance: it only ever exists in the page while the
  // provider says another page exists (same rule as Discover's Top tab).
  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'btn-primary';
  moreBtn.textContent = 'Load more';
  moreBtn.hidden = true;
  // busy while asking (a second click no longer skips a page) and a
  // note beside it when a page fails, the grid kept.
  let moreBusy = false;
  const moreNote = document.createElement('span');
  moreNote.className = 'browse-more-note';
  moreNote.setAttribute('role', 'status');
  function setMoreBusy(on: boolean): void {
    moreBusy = on;
    moreBtn.disabled = on;
    moreBtn.textContent = on ? 'Loading…' : 'Load more';
    if (on) moreNote.textContent = '';
  }
  moreBtn.addEventListener('click', () => {
    if (!hasMore || moreBusy) return;
    void doSearch(input.value.trim(), searchPage + 1);
  });
  moreFoot.append(moreBtn, moreNote);

  // ---- Search popovers (the open/close affordance the Genres popover
  // already had; this gives Tags the exact same shape, so the
  // machinery is one, not a copy per feature) ----
  const popHandlers = new Map<HTMLElement, PopClose>();

  function toggleSearchPop(
    pop: HTMLElement,
    group: HTMLElement,
    fill: () => void
  ): void {
    if (popHandlers.has(pop)) {
      closeSearchPop(pop);
      return;
    }
    pop.hidden = false;
    const outside = (e: MouseEvent): void => {
      if (group.contains(e.target as Node)) return;
      closeSearchPop(pop);
    };
    popHandlers.set(pop, outside);
    document.addEventListener('click', outside);
    fill();
  }

  function closeSearchPop(pop: HTMLElement): void {
    const handler = popHandlers.get(pop);
    if (handler !== undefined) {
      document.removeEventListener('click', handler);
      popHandlers.delete(pop);
    }
    pop.hidden = true;
  }

  // A card's click carries the row's own words (`CardSubject`), which is what
  // opening a source's page needs: its id and the source it came from.
  function onOpenEntry(entry: CardSubject, sourceId: string): void {
    location.hash = `#/${isManga ? 'manga' : 'detail'}/${encodeURIComponent(sourceId)}/${encodeURIComponent(entry.id)}`;
  }

  function applySearchInput(q: string): void {
    if (q === '') {
      // an emptied box is the section's own default grid (top titles
      // by the chosen sort and filters). Leaving the section is the × or Esc.
      queryActive = false;
      searchPage = 1;
      if (sectionOn) void doSearch('');
      return;
    }
    queryActive = true;
    setSection(true); // typing is being in the section (2c: engage on click /
    // focus / Ctrl+K — a focused input with no text yet is the same state).
    showLatest();
    void doSearch(q);
  }

  input.addEventListener('input', () => {
    // Typing is not one request per character — the shared policy asks for
    // the text the user paused on, at most once per SEARCH_TYPING_DEBOUNCE_MS.
    if (input.value.trim() === '') {
      // nothing to wait for: the default grid comes back at once (key('')
      // also drops any words still queued from before the delete)
      typing.key('');
      applySearchInput('');
    } else {
      typing.key(input.value);
    }
    void openRecent();
  });
  input.addEventListener('focus', () => {
    // the window getting focus back re-focuses the box; that is not
    // the user asking for Search (a click on the bar still opens it).
    if (windowAway) return;
    void openRecent();
    setSection(true);
  });
  input.addEventListener('blur', () => closeRecent());
  input.addEventListener('keydown', (e) => {
    if (recentOpen) {
      const items = visibleRecent();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (items.length > 0) {
          e.preventDefault();
          recentActive =
            ((recentActive + (e.key === 'ArrowDown' ? 1 : -1)) %
              items.length +
              items.length) %
            items.length;
          renderRecent();
          return;
        }
      } else if (e.key === 'Escape') {
        closeRecent();
        return;
      } else if (
        e.key === 'Enter' &&
        recentActive >= 0 &&
        recentActive < items.length
      ) {
        e.preventDefault();
        runRecent(items[recentActive]);
        return;
      }
    }
    if (e.key === 'Enter') {
      keepSearch();
      submit();
    }
  });
  btn.addEventListener('click', () => {
    keepSearch();
    submit();
  });

  /** Enter / Search. with an empty box this asks the section's default
   *  grid; `flush('')` alone dropped the request in flight and asked nothing,
   *  which left the skeleton up until the section was closed and reopened. */
  function submit(): void {
    if (input.value.trim() !== '') {
      typing.flush(input.value);
      return;
    }
    typing.invalidate();
    queryActive = false;
    if (sectionOn) void doSearch('');
    else setSection(true);
  }

  // Initial state: hint until the user searches.
  status.innerHTML = BROWSE_HINT;

  // Cross-view search request: run it
  // exactly like a typed search.
  const pending = takePendingSearch();
  const kept = searchMemory.get(media);
  if (pending) {
    input.value = pending;
    typing.flush(pending);
  } else if (kept && kept.open) {
    // back on Browse with the Search section as it was left.
    restore(kept);
    queryActive = kept.query !== '';
    // the same grid — every page loaded, at the same place — when the
    // rows answer exactly this question; otherwise ask again.
    if (kept.rows && kept.rows.length > 0 && kept.rowsKey === askKey()) {
      // the kept grid is in place before anything writes the memory again
      shownRows = kept.rows.slice();
      shownKey = kept.rowsKey;
      lastRows = shownRows.slice(-48);
      searchPage = kept.page ?? 1;
      hasMore = kept.hasMore === true;
      setSection(true, false);
      searchPage = 1;
      renderTitles(shownRows, null, kept.query);
      searchPage = kept.page ?? 1;
      remember();
      moreBtn.hidden = !hasMore;
      moreFoot.hidden = !hasMore;
      const shown = shownRows.length;
      status.textContent =
        `${searchSortLabel(sortKey)} · ${shown} title${shown === 1 ? '' : 's'}` +
        (searchPage > 1 ? ` · page ${searchPage}` : '') +
        (activeFilters() > 0 ? ` · ${activeFilters()} filter${activeFilters() === 1 ? '' : 's'} on` : '');
      if ((kept.scroll ?? 0) > 0) restoreScroll(pageScroller(), kept.scroll!);
    } else {
      setSection(true);
    }
  }

  /** The question the grid answers: words, sort and every parameter. */
  function askKey(): string {
    return JSON.stringify({ q: input.value.trim(), s: String(sortKey), p: searchParams() });
  }

  function remember(): void {
    searchMemory.set(media, {
      open: sectionOn,
      query: input.value.trim(),
      sort: String(sortKey),
      format: formatPick,
      status: statusPick,
      season: seasonPick,
      year: yearPick,
      country: countryPick,
      genres: [...pickGenre],
      tags: [...pickTag],
      dub: dubPick,
      adv: JSON.parse(JSON.stringify(adv)) as AdvancedState,
      rows: shownRows,
      rowsKey: shownKey,
      page: searchPage,
      hasMore,
      scroll: searchMemory.get(media)?.scroll ?? 0
    });
  }

  function restore(m: SearchMemory): void {
    input.value = m.query;
    sortKey = SEARCH_SORTS.some((x) => x.key === m.sort) ? m.sort : SEARCH_DEFAULT_SORT;
    sortSel.value = String(sortKey);
    formatPick = FORMATS.some((f) => f.value === m.format) ? m.format : '';
    formatSel.value = formatPick;
    statusPick = STATUSES.some((x) => x.value === m.status) ? m.status : '';
    statusSel.value = statusPick;
    seasonPick = !isManga && SEARCH_SEASONS.some((x) => x.value === m.season) ? m.season : '';
    seasonSel.value = seasonPick;
    yearPick = m.year;
    yearSel.value = m.year === null ? '' : String(m.year);
    countryPick = isManga && SEARCH_COUNTRIES.some((c) => c.value === m.country) ? m.country : '';
    if (countrySelRef) countrySelRef.value = countryPick;
    pickGenre.clear();
    for (const g of m.genres) pickGenre.add(g);
    pickTag.clear();
    for (const t of m.tags) pickTag.add(t);
    dubPick = !isManga && (m.dub === 'dub' || m.dub === 'nodub') ? m.dub : '';
    if (dubSelRef) dubSelRef.value = dubPick;
    adv = m.adv ? (JSON.parse(JSON.stringify(m.adv)) as AdvancedState) : emptyAdvanced();
    paintAdvCount();
  }

  wrap.destroy = () => {
    window.removeEventListener('sakuga:reconnect', onReconnect);
    // where the Search grid was scrolled, for coming back by any route
    const m = searchMemory.get(media);
    if (m) m.scroll = sectionOn ? pageScroller().scrollTop : 0;
  };
  return wrap;
}

function skeleton(n: number): string {
  let s = '<div class="anime-grid">';
  for (let i = 0; i < n; i++) {
    s += '<div class="skeleton"><div class="sk-cover"></div><div class="sk-title"></div></div>';
  }
  return s + '</div>';
}

/**
 * Fetch one page of a source's latest feed. The 10-minute in-memory cache
 * serves every page of a feed (a filling row asks for pages 2..N of the
 * same source); `force` skips the cache read (the row's
 * refresh button).
 */
async function fetchLatestPage(
  sourceId: string,
  page: number,
  force = false,
  media: MediaMode = 'anime'
): Promise<AnimeEntry[]> {
  const p = Number.isInteger(page) && page > 0 ? page : 1;
  const key = `${media}:${sourceId}:${p}`;
  if (!force) {
    const cached = latestCache.get(key);
    if (cached && Date.now() - cached.at < LATEST_TTL_MS) return cached.entries;
  }
  const entries =
    media === 'manga'
      ? ((await window.sakuga.mangaLatest(sourceId, p)) as unknown as AnimeEntry[])
      : await window.sakuga.getLatest(sourceId, p);
  latestCache.set(key, { entries, at: Date.now() });
  return entries;
}

/**
 * Measured-DOM discipline (the same kind `feedSeat` keeps): how many cards
 * THIS row would need to be filled at its current width. One real card in
 * the row gives its exact outer width, and the row's own computed style
 * gives the gap — no guesses about card sizes live here. 0 means
 * "not measurable" (an empty, hidden, or detached row): the caller must
 * load nothing on a 0.
 */
function rowSlotsNeeded(row: HTMLElement): number {
  const first = row.querySelector<HTMLElement>(':scope > .anime-card');
  if (first === null) return 0;
  const cardW = first.getBoundingClientRect().width;
  if (cardW <= 0) return 0;
  const gap = parseFloat(getComputedStyle(row).columnGap || '0') || 0;
  const width = row.getBoundingClientRect().width;
  if (width <= 0) return 0;
  return Math.ceil(width / (cardW + gap));
}

/** A document-level click handler that closes one search popover. */
type PopClose = (e: MouseEvent) => void;

/** Browse (and a title page) without any source installed. */
export function noSourcesNote(manga: boolean): HTMLElement {
  const box = document.createElement('div');
  box.className = 'no-sources';
  const remote = (window as unknown as { sakugaRemote?: boolean }).sakugaRemote === true;
  const h = document.createElement('p');
  h.className = 'no-sources-title';
  h.textContent = manga ? 'No manga sources installed' : 'No sources installed';
  const p = document.createElement('p');
  p.className = 'xp-hint';
  p.textContent = remote
    ? 'No sources are installed on the computer. Install them there, on the Sources page.'
    : 'Sources are small extensions, one per website, that Sakuga plays and reads from. Searching AniList works without them.';
  box.append(h, p);
  if (!remote) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-primary';
    b.textContent = 'Get sources';
    b.addEventListener('click', () => {
      void import('../get-sources-dialog').then((m) => m.openGetSources());
    });
    box.appendChild(b);
  }
  return box;
}
