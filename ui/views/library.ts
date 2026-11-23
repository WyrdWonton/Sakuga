/**
 * Library view: anime in the user's library with a controls bar (search,
 * status multi-select, bookshelf filter, sort, result count, clear —
 * ), a bookshelf management bar,
 * and last-episode + resume position per card. An anime can sit in any
 * number of bookshelves.
 */
import { attachCover, keepAsPlaceholder } from '../cover';
import {
  formatEventTime,
  groupHistoryByDay,
  type HistoryEventInfo
} from '../../shared/history';
// -2: a row's identity in ONE place — the title it is shown
// under, how many source rows carry it, and the sentence for a row nothing
// matched. The grid, the list, the phone's card, the history rows, the
// statistics pane and Browse's Continue Watching read these words from here,
// because six places deciding what to show is six answers that can disagree.
import {
  libraryTitleOf,
  sourcesCountWords
} from '../../shared/library-identity';
import type {
  BookshelfInfo,
  LibraryEntryInfo,
  LibraryStatus,
  SettingsData
} from '../../shared/ipc';
import {
  applyLibraryView,
  clearLibraryFilters,
  defaultLibraryView,
  libraryViewActive,
  LIBRARY_SORTS,
  sanitizeLibraryView,
  selectViewFields,
  splitPhoneViewPersist,
  type LibraryView
} from '../../shared/library-filter';
import { badgeForEntry } from '../../shared/watched';
import { shelfButtonName } from '../../shared/library-shelf';
import { decideLibraryPlay } from '../../shared/library-play';
import {
  createStatusMenu,
  STATUS_LABELS,
  STATUS_ORDER,
  toggleFixedMenu,
  type MenuEntry
} from '../status';
import type { MonthBucket, StatsSummary } from '../../shared/stats';
import {
  attachLongPress,
  isPhone,
  openSheet,
  segmented,
  showActionSheet,
  type ActionItem,
  type Segmented
} from '../mobile-ui';
import { reportProblemButton } from '../report-problem';
import { goPlay, type PlayTarget } from '../play-choice';
import { getMode } from '../media-mode';
import {
  clampStaleThreshold,
  sanitizeStaleDismissals,
  STALE_DISMISS_DAYS,
  STALE_THRESHOLD_DEFAULT,
  staleCandidates
} from '../../shared/stale';
import { entryDetailsPanel } from './entry-details';

const PENCIL_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>';

// three spines on a shelf board. Same stroke style as
// PENCIL_SVG (currentColor, 2px, round caps) so the card's icons match.
const SHELF_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M5 6v11M10 6v11M15 9v8M4 20h16"/></svg>';

/** a manga entry's place in words ("Ch 12 · p. 4/20"). */
function whereWords(e: LibraryEntryInfo): string {
  const ch = e.lastEpisodeNumber != null ? `Ch ${e.lastEpisodeNumber}` : 'Not started';
  return e.lastDuration > 0 ? `${ch} · p. ${Math.min(e.lastDuration, Math.floor(e.lastPosition) + 1)}/${e.lastDuration}` : ch;
}

/** The source-level page of an entry's own row (anime detail or manga page). */
function sourcePageOf(e: LibraryEntryInfo): string {
  // imported from AniList, no source yet: the title page finds them
  if (e.sourceId === 'anilist' && Number(e.anilistId ?? 0) > 0) return `#/title/${Number(e.anilistId)}`;
  return `#/${e.media === 'manga' ? 'manga' : 'detail'}/${encodeURIComponent(e.sourceId)}/${encodeURIComponent(e.animeId)}`;
}

function fmtTime(t: number): string {
  if (!isFinite(t) || t < 0) return '0:00';
  const s = Math.floor(t % 60);
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

function fmtDate(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return '';
  const d = new Date(sec * 1000);
  return d.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

/** what the play choice needs to know about an entry's last episode. */
function playTargetOf(e: LibraryEntryInfo): PlayTarget {
  return {
    media: e.media === 'manga' ? 'manga' : 'anime',
    anilistId: Number(e.anilistId ?? 0) > 0 ? Number(e.anilistId) : null,
    number: e.lastEpisodeNumber === null ? null : Number(e.lastEpisodeNumber),
    sourceId: e.lastSourceId ?? e.sourceId
  };
}

export function libraryView(root: HTMLElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'library';
  root.appendChild(wrap);
  // the same Library for manga (the Anime / Manga switch). History
  // and Statistics are watch events, so manga mode has no such tabs.
  const media = getMode();
  const isManga = media === 'manga';
  const noun = isManga ? 'manga' : 'anime';
  wrap.dataset.media = media;

  let destroyed = false;
  wrap.destroy = () => {
    destroyed = true;
  };

  // ---- header: title + inline new-bookshelf form + status line ----
  const head = document.createElement('div');
  head.className = 'lib-head';
  const h = document.createElement('h2');
  h.className = 'lib-title';
  h.textContent = 'Library';
  const newInput = document.createElement('input');
  newInput.type = 'text';
  newInput.placeholder = 'New bookshelf name';
  newInput.className = 'lib-rename';
  newInput.hidden = true;
  const newBtn = document.createElement('button');
  newBtn.className = 'btn-primary';
  newBtn.textContent = 'New bookshelf';
  const status = document.createElement('span');
  status.className = 'small lib-status';
  status.textContent = '';
  head.appendChild(h);
  head.appendChild(newInput);
  head.appendChild(newBtn);
  // a random title from Plan to Watch / Plan to Read
  const pickBtn = document.createElement('button');
  pickBtn.type = 'button';
  pickBtn.className = 'btn-ghost lib-pick-btn';
  pickBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/><circle cx="15" cy="9" r="1.2" fill="currentColor"/><circle cx="9" cy="15" r="1.2" fill="currentColor"/></svg><span>Pick for me</span>';
  pickBtn.setAttribute('aria-label', 'Pick for me');
  pickBtn.title = isManga ? 'A random title from Plan to Read' : 'A random title from Plan to Watch';
  pickBtn.addEventListener('click', () => openPick());
  head.appendChild(pickBtn);
  // auto bookshelves by AniList genre, for this mode (core/auto-shelves.ts)
  const autoBtn = document.createElement('button');
  autoBtn.type = 'button';
  autoBtn.className = 'btn-ghost lib-auto-btn';
  autoBtn.setAttribute('role', 'switch');
  autoBtn.title = `Put every ${isManga ? 'manga' : 'anime'} with an AniList link on a bookshelf per genre. Turning it off removes only what it added.`;
  let autoOn = false;
  const paintAuto = (): void => {
    autoBtn.setAttribute('aria-checked', autoOn ? 'true' : 'false');
    autoBtn.classList.toggle('active', autoOn);
    autoBtn.innerHTML = `<span class="lib-auto-dot" aria-hidden="true"></span><span>Auto bookshelves: ${autoOn ? 'on' : 'off'}</span>`;
  };
  paintAuto();
  void window.sakuga
    .getSettings()
    .then((st) => {
      autoOn = (isManga ? st.autoShelvesManga : st.autoShelvesAnime) === true;
      paintAuto();
    })
    .catch(() => {});
  autoBtn.addEventListener('click', () => {
    const next = !autoOn;
    autoBtn.disabled = true;
    setStatus(next ? `Sorting your ${noun} into genre bookshelves…` : 'Taking back what auto bookshelves added…');
    window.sakuga
      .setAutoShelves(media, next)
      .then((r) => {
        autoOn = r.on;
        paintAuto();
        if (r.on) {
          const miss = (r.missing ?? 0) > 0 ? ` ${r.missing} could not be read from AniList now; they are tried again later.` : '';
          setStatus(
            `Auto bookshelves on: ${r.added ?? 0} placement${r.added === 1 ? '' : 's'}, ${r.created ?? 0} new ${r.created === 1 ? 'shelf' : 'shelves'} (a shelf you already had with a genre's name is used).${miss}`
          );
        } else {
          setStatus(
            `Auto bookshelves off: ${r.removed ?? 0} automatic placement${r.removed === 1 ? '' : 's'} removed, ${r.deleted ?? 0} empty ${r.deleted === 1 ? 'shelf' : 'shelves'} deleted. Your own shelves and placements are kept.`
          );
        }
        void load();
      })
      .catch((e: Error) => setStatus(`Auto bookshelves: ${e.message}`))
      .finally(() => {
        autoBtn.disabled = false;
      });
  });
  head.appendChild(autoBtn);
  head.appendChild(status);
  wrap.appendChild(head);

  // ---- Library | History | Statistics tabs ----
  const mainEls: HTMLElement[] = [];
  function intoMain(el: HTMLElement): void {
    mainEls.push(el);
    wrap.appendChild(el);
  }
  const tabLibraryBtn = document.createElement('button');
  tabLibraryBtn.type = 'button';
  tabLibraryBtn.className = 'lib-tab active';
  tabLibraryBtn.textContent = 'Library';
  const tabHistoryBtn = document.createElement('button');
  tabHistoryBtn.type = 'button';
  tabHistoryBtn.className = 'lib-tab';
  tabHistoryBtn.textContent = 'History';
  const tabStatsBtn = document.createElement('button');
  tabStatsBtn.type = 'button';
  tabStatsBtn.className = 'lib-tab';
  tabStatsBtn.textContent = 'Statistics';
  const tabBar = document.createElement('div');
  tabBar.className = 'lib-tabs';
  tabBar.appendChild(tabLibraryBtn);
  tabBar.appendChild(tabHistoryBtn);
  tabBar.appendChild(tabStatsBtn);
  wrap.appendChild(tabBar);
  // manga has History and Statistics too (reading events)

  // Phone: segmented control replaces the tab bar.
  let phoneSeg: Segmented<'library' | 'history' | 'stats'> | null = null;
  if (isPhone()) {
    phoneSeg = segmented({
      options: [
        { id: 'library', label: 'Library' },
        { id: 'history', label: 'History' },
        { id: 'stats', label: 'Statistics' }
      ],
      value: 'library',
      onChange: (t) => switchTab(t),
      ariaLabel: 'Library view'
    });
    phoneSeg.classList.add('lib-phoneseg');
    // 2d: the segmented control joins the search field in the first chrome row
    // (moved into .lib-controls once it exists, below).
  }

  // ---- history pane (playback events only) ----
  const histPane = document.createElement('div');
  histPane.className = 'lib-pane hist-pane lib-pane-hidden';
  const histHead = document.createElement('div');
  histHead.className = 'hist-head';
  const histCount = document.createElement('span');
  histCount.className = 'small';
  const clearHistBtn = document.createElement('button');
  clearHistBtn.type = 'button';
  clearHistBtn.className = 'btn-ghost';
  clearHistBtn.textContent = 'Clear history';
  histHead.appendChild(histCount);
  histHead.appendChild(clearHistBtn);
  const histList = document.createElement('div');
  histList.className = 'hist-list';
  const loadMoreBtn = document.createElement('button');
  loadMoreBtn.type = 'button';
  loadMoreBtn.className = 'btn-ghost hist-loadmore';
  loadMoreBtn.textContent = 'Load more';
  loadMoreBtn.hidden = true;
  histPane.appendChild(histHead);
  histPane.appendChild(histList);
  histPane.appendChild(loadMoreBtn);
  wrap.appendChild(histPane);

  // ---- statistics pane ----
  const statsPane = document.createElement('div');
  statsPane.className = 'lib-pane stats-pane lib-pane-hidden';
  const statsBody = document.createElement('div');
  statsBody.className = 'stats-body';
  statsPane.appendChild(statsBody);
  wrap.appendChild(statsPane);
  let statsLoaded = false;

  function statsCard(label: string, value: string, note?: string): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'stats-card';
    const l = document.createElement('span');
    l.className = 'stats-card-label';
    l.textContent = label;
    card.appendChild(l);
    const v = document.createElement('span');
    v.className = 'stats-card-value';
    v.textContent = value;
    card.appendChild(v);
    if (note !== undefined && note !== '') {
      const n = document.createElement('span');
      n.className = 'stats-card-note';
      n.textContent = note;
      card.appendChild(n);
    }
    return card;
  }

  function monthChart(months: MonthBucket[]): SVGSVGElement {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 480 148');
    svg.setAttribute('class', 'stats-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', isManga ? 'Chapters read per month, last 12 months' : 'Episodes watched per month, last 12 months');
    const max = Math.max(1, ...months.map((m) => m.count));
    const barW = 28;
    const gap = (480 - months.length * barW) / (months.length + 1);
    const baseY = 118;
    const chartH = 96;
    months.forEach((m, i) => {
      const x = gap + i * (barW + gap);
      const h = m.count === 0 ? 0 : Math.max(4, (m.count / max) * chartH);
      if (h > 0) {
        const rect = document.createElementNS(svgNS, 'rect');
        rect.setAttribute('x', String(x));
        rect.setAttribute('y', String(baseY - h));
        rect.setAttribute('width', String(barW));
        rect.setAttribute('height', String(h));
        rect.setAttribute('rx', '2');
        rect.setAttribute('class', 'stats-chart-bar');
        svg.appendChild(rect);
        const val = document.createElementNS(svgNS, 'text');
        val.setAttribute('x', String(x + barW / 2));
        val.setAttribute('y', String(baseY - h - 5));
        val.setAttribute('text-anchor', 'middle');
        val.setAttribute('class', 'stats-chart-value');
        val.textContent = String(m.count);
        svg.appendChild(val);
      }
      const label = document.createElementNS(svgNS, 'text');
      label.setAttribute('x', String(x + barW / 2));
      label.setAttribute('y', '140');
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('class', 'stats-chart-label');
      label.textContent = m.label;
      svg.appendChild(label);
    });
    return svg;
  }

  function sectionHead(title: string, note?: string): HTMLDivElement {
    const head = document.createElement('div');
    head.className = 'stats-section-head';
    const h = document.createElement('h3');
    h.className = 'stats-section-title';
    h.textContent = title;
    head.appendChild(h);
    if (note !== undefined) {
      const n = document.createElement('span');
      n.className = 'stats-card-note';
      n.textContent = note;
      head.appendChild(n);
    }
    return head;
  }

  function emptyText(msg: string): HTMLParagraphElement {
    const p = document.createElement('p');
    p.className = 'empty-text';
    p.textContent = msg;
    return p;
  }

  function renderStats(s: StatsSummary): void {
    statsBody.replaceChildren();
    if (s.totalEpisodesWatched === 0 && s.mostWatched.length === 0) {
      statsBody.appendChild(
        emptyText(isManga ? 'No statistics yet — read a few chapters first.' : 'No statistics yet — watch a few episodes first.')
      );
      return;
    }
    const cards = document.createElement('div');
    cards.className = 'stats-cards';
    const hours = Math.round((s.estimatedSeconds / 3600) * 10) / 10;
    cards.appendChild(statsCard(isManga ? 'Chapters read' : 'Episodes watched', String(s.totalEpisodesWatched)));
    if (!isManga) {
      cards.appendChild(
        statsCard(
          'Estimated hours',
          hours > 0 ? `${hours} h` : '0 h',
          s.estimated ? 'estimated' : ''
        )
      );
    }
    const statusNote = STATUS_ORDER.filter((st) => (s.titlesPerStatus[st] ?? 0) > 0)
      .map((st) => `${s.titlesPerStatus[st]} ${STATUS_LABELS[st].toLowerCase()}`)
      .join(' · ');
    cards.appendChild(statsCard('Titles by status', String(s.titles), statusNote));
    cards.appendChild(statsCard('Completed this year', String(s.completedThisYear)));
    statsBody.appendChild(cards);

    const chartSec = document.createElement('div');
    chartSec.className = 'stats-section';
    chartSec.appendChild(sectionHead(isManga ? 'Chapters per month' : 'Episodes per month'));
    if (s.months.every((m) => m.count === 0)) {
      chartSec.appendChild(emptyText(isManga ? 'No chapters read in the last 12 months.' : 'No episodes watched in the last 12 months.'));
    } else {
      chartSec.appendChild(monthChart(s.months));
    }
    statsBody.appendChild(chartSec);

    const genreSec = document.createElement('div');
    genreSec.className = 'stats-section';
    genreSec.appendChild(
      sectionHead(
        'Top genres',
        s.titlesWithMetadata > 0
          ? `based on ${s.titlesWithMetadata} titles with metadata`
          : 'no cached metadata yet'
      )
    );
    if (s.topGenres.length === 0) {
      genreSec.appendChild(
        emptyText(
          s.titlesWithMetadata > 0
            ? 'No genre data yet.'
            : 'Genres appear here once details are loaded.'
        )
      );
    } else {
      const maxG = Math.max(1, ...s.topGenres.map((g) => g.count));
      for (const g of s.topGenres) {
        const row = document.createElement('div');
        row.className = 'stats-genre-row';
        const name = document.createElement('span');
        name.className = 'stats-genre-name';
        name.textContent = g.name;
        const track = document.createElement('div');
        track.className = 'stats-genre-track';
        const fill = document.createElement('div');
        fill.className = 'stats-genre-fill';
        fill.style.width = `${Math.round((g.count / maxG) * 100)}%`;
        track.appendChild(fill);
        const count = document.createElement('span');
        count.className = 'stats-genre-count';
        count.textContent = String(g.count);
        row.appendChild(name);
        row.appendChild(track);
        row.appendChild(count);
        genreSec.appendChild(row);
      }
    }
    if (!isManga) statsBody.appendChild(genreSec); // genres are anime data

    const mostSec = document.createElement('div');
    mostSec.className = 'stats-section';
    mostSec.appendChild(sectionHead(isManga ? 'Most read' : 'Most watched'));
    if (s.mostWatched.length === 0) {
      mostSec.appendChild(emptyText('Nothing watched yet.'));
    } else {
      const list = document.createElement('div');
      list.className = 'stats-mostlist';
      s.mostWatched.forEach((mw, i) => {
        const row = document.createElement('div');
        row.className = 'lib-row hist-row';
        row.style.cursor = 'pointer';
        const rank = document.createElement('span');
        rank.className = 'stats-rank';
        rank.textContent = String(i + 1);
        row.appendChild(rank);
        const cover = document.createElement('img');
        cover.className = 'lib-list-cover';
        cover.alt = '';
        cover.loading = 'lazy';
        attachCover(cover, mw.cover);
        cover.onerror = () => keepAsPlaceholder(cover);
        row.appendChild(cover);
        const main = document.createElement('div');
        main.className = 'lib-row-main';
        const t = document.createElement('div');
        t.className = 'lib-row-title';
        t.textContent = mw.title;
        main.appendChild(t);
        row.appendChild(main);
        const eps = document.createElement('span');
        eps.className = 'small hist-time';
        eps.textContent = isManga ? `${mw.episodes} ch` : `${mw.episodes} eps`;
        row.appendChild(eps);
        row.addEventListener('click', () => {
          location.hash = `#/${isManga ? 'manga' : 'detail'}/${encodeURIComponent(mw.sourceId)}/${encodeURIComponent(mw.animeId)}`;
        });
        list.appendChild(row);
      });
      mostSec.appendChild(list);
    }
    statsBody.appendChild(mostSec);
  }

  async function fetchStats(): Promise<void> {
    if (statsLoaded) return;
    try {
      const s = await window.sakuga.stats(media);
      if (destroyed) return;
      statsLoaded = true;
      renderStats(s);
    } catch (err) {
      if (destroyed) return;
      statsBody.replaceChildren();
      const p = document.createElement('p');
      p.className = 'error-text';
      p.textContent = err instanceof Error ? err.message : String(err);
      statsBody.appendChild(p);
      statsBody.appendChild(reportProblemButton());
    }
  }

  const HIST_PAGE = 50;
  let histLoaded = false;
  let histBusy = false;
  let histDone = false;
  let histCursor: number | null = null;
  let histItems: HistoryEventInfo[] = [];

  function histRow(it: HistoryEventInfo): HTMLElement {
    const row = document.createElement('div');
    row.className = 'lib-row hist-row';
    const cover = document.createElement('img');
    cover.className = 'lib-list-cover';
    cover.alt = '';
    cover.loading = 'lazy';
    attachCover(cover, it.cover);
    cover.onerror = () => keepAsPlaceholder(cover);
    row.appendChild(cover);
    const main = document.createElement('div');
    main.className = 'lib-row-main';
    const t = document.createElement('div');
    t.className = 'lib-row-title';
    t.textContent = it.title;
    const sub = document.createElement('div');
    sub.className = 'small';
    sub.textContent =
      it.episode === null ? (isManga ? 'Read' : 'Watched') : `${isManga ? 'Chapter' : 'Episode'} ${it.episode}`;
    main.appendChild(t);
    main.appendChild(sub);
    row.appendChild(main);
    const time = document.createElement('span');
    time.className = 'small hist-time';
    time.textContent = formatEventTime(it.at);
    row.appendChild(time);
    row.addEventListener('click', () => {
      location.hash = `#/${isManga ? 'manga' : 'detail'}/${encodeURIComponent(it.sourceId)}/${encodeURIComponent(it.animeId)}`;
    });
    return row;
  }

  function renderHistory(): void {
    histList.innerHTML = '';
    if (histItems.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-text';
      p.textContent =
        isManga ? 'No reading history yet — chapters you finish appear here.' : 'No watch history yet — episodes you watch appear here.';
      histList.appendChild(p);
      histCount.textContent = '';
      loadMoreBtn.hidden = true;
      return;
    }
    histCount.textContent =
      histItems.length === 1 ? '1 event' : `${histItems.length} events`;
    const groups = groupHistoryByDay(histItems, Date.now());
    for (const g of groups) {
      const day = document.createElement('div');
      day.className = 'hist-day';
      day.textContent = g.label;
      histList.appendChild(day);
      for (const it of g.items) histList.appendChild(histRow(it));
    }
    loadMoreBtn.hidden = histDone;
  }

  async function fetchHistory(reset: boolean): Promise<void> {
    if (destroyed || histBusy) return;
    histBusy = true;
    if (reset) {
      histItems = [];
      histCursor = null;
      histDone = false;
      renderHistory();
    }
    let page: HistoryEventInfo[] = [];
    try {
      page = await window.sakuga.listHistory(
        HIST_PAGE,
        histCursor ?? undefined,
        media
      );
    } catch (err) {
      if (destroyed) return;
      histBusy = false;
      loadMoreBtn.hidden = true;
      const p = document.createElement('p');
      p.className = 'error-text';
      p.textContent = err instanceof Error ? err.message : String(err);
      histList.appendChild(p);
      histList.appendChild(reportProblemButton());
      return;
    }
    if (destroyed) return;
    histBusy = false;
    histItems = [...histItems, ...page];
    if (page.length > 0) histCursor = page[page.length - 1].id;
    histDone = page.length < HIST_PAGE;
    histLoaded = true;
    renderHistory();
  }

  function switchTab(t: 'library' | 'history' | 'stats'): void {
    phoneSeg?.set(t);
    tabLibraryBtn.classList.toggle('active', t === 'library');
    tabHistoryBtn.classList.toggle('active', t === 'history');
    tabStatsBtn.classList.toggle('active', t === 'stats');
    for (const el of mainEls)
      el.classList.toggle('lib-pane-hidden', t !== 'library');
    histPane.classList.toggle('lib-pane-hidden', t !== 'history');
    statsPane.classList.toggle('lib-pane-hidden', t !== 'stats');
    if (t === 'history' && !histLoaded) void fetchHistory(true);
    if (t === 'stats' && !statsLoaded) void fetchStats();
  }

  tabLibraryBtn.addEventListener('click', () => switchTab('library'));
  tabHistoryBtn.addEventListener('click', () => switchTab('history'));
  tabStatsBtn.addEventListener('click', () => switchTab('stats'));
  loadMoreBtn.addEventListener('click', () => void fetchHistory(false));
  clearHistBtn.addEventListener('click', () => {
    if (!confirm(`Clear all ${isManga ? 'reading' : 'watch'} history? This cannot be undone.`)) return;
    void window.sakuga
      .clearHistory(media)
      .then(() => {
        histItems = [];
        histCursor = null;
        histDone = false;
        histLoaded = true;
        renderHistory();
        setStatus(isManga ? 'Reading history cleared.' : 'Watch history cleared.');
      })
      .catch((err: Error) => setStatus(err.message));
  });

  // ---- Step 12f: stale-title suggestion banner (never automatic) ----
  const staleBanner = document.createElement('div');
  staleBanner.className = 'lib-stale-banner';
  staleBanner.hidden = true;
  intoMain(staleBanner);

  // ---- controls bar: search, sort, result count, clear ----
  const controls = document.createElement('div');
  controls.className = 'lib-controls';
  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Search titles…';
  searchInput.className = 'lib-search';
  searchInput.autocomplete = 'off';
  const sortSel = document.createElement('select');
  sortSel.className = 'lib-sort';
  sortSel.title = 'Sort';
  for (const s of LIBRARY_SORTS) {
    const o = document.createElement('option');
    o.value = s.value;
    o.textContent = s.label;
    sortSel.appendChild(o);
  }
  const viewModeSel = document.createElement('select');
  viewModeSel.className = 'lib-viewmode';
  viewModeSel.title = 'View';
  const gridSizeSel = document.createElement('select');
  gridSizeSel.className = 'lib-gridsel';
  gridSizeSel.title = 'Card size';
  const BADGE_KEYS = [
    { key: 'unwatched', label: 'Unwatched' },
    { key: 'status', label: 'Status' },
    { key: 'score', label: 'Score' }
  ] as const;
  const badgeChips: Record<string, HTMLButtonElement> = {};
  const count = document.createElement('span');
  count.className = 'small lib-count';
  count.textContent = '';
  const clearBtn = document.createElement('button');
  clearBtn.className = 'chip chip-btn';
  clearBtn.textContent = 'Clear filters';
  const selectBtn = document.createElement('button');
  selectBtn.className = 'chip chip-btn';
  selectBtn.textContent = 'Select';
  for (const m of [
    { value: 'grid', label: 'Grid' },
    { value: 'list', label: 'List' }
  ]) {
    const o = document.createElement('option');
    o.value = m.value;
    o.textContent = m.label;
    viewModeSel.appendChild(o);
  }
  for (const m of [
    { value: 'small', label: 'Small' },
    { value: 'medium', label: 'Medium' },
    { value: 'large', label: 'Large' }
  ]) {
    const o = document.createElement('option');
    o.value = m.value;
    o.textContent = m.label;
    gridSizeSel.appendChild(o);
  }
  for (const b of BADGE_KEYS) {
    const c = document.createElement('button');
    c.className = 'chip chip-btn';
    c.textContent = b.label;
    c.title = `Toggle ${b.label.toLowerCase()} badge`;
    c.addEventListener('click', () => {
      view.badges[b.key] = !view.badges[b.key];
      persistView();
      syncViewOptionControls();
      renderGrid();
    });
    badgeChips[b.key] = c;
  }
  intoMain(controls);
  controls.appendChild(searchInput);
  // Phone: sort/view/size/badge controls move into a sheet.
  for (const el of [sortSel, viewModeSel, gridSizeSel])
    el.classList.add('lib-desktop-ctl');
  for (const b of BADGE_KEYS) badgeChips[b.key].classList.add('lib-desktop-ctl');
  const filterBtn = document.createElement('button');
  filterBtn.type = 'button';
  filterBtn.className = 'chip chip-btn lib-filters-btn phone-only';
  filterBtn.textContent = 'Filters & sort';
  filterBtn.addEventListener('click', () => openPhoneFilters());
  controls.appendChild(filterBtn);
  controls.appendChild(sortSel);
  controls.appendChild(viewModeSel);
  controls.appendChild(gridSizeSel);
  for (const b of BADGE_KEYS) controls.appendChild(badgeChips[b.key]);
  controls.appendChild(count);
  controls.appendChild(clearBtn);
  controls.appendChild(selectBtn);
  // 2d: compact phone chrome — row 1: segmented tabs + search field; row 2:
  // one "Filters & sort" button carrying the result count, then the
  // bookshelf chips (moved in from its own row). Status/tag chips live in
  // the Filters sheet on the phone.
  if (phoneSeg) controls.insertAdjacentElement('afterbegin', phoneSeg);
  if (isPhone()) filterBtn.appendChild(count);
  // the phone hides the header, so Pick for me joins the controls
  if (isPhone()) searchInput.insertAdjacentElement('afterend', pickBtn);

  // ---- multi-select action bar ----
  const selectBar = document.createElement('div');
  selectBar.className = 'lib-selectbar';
  selectBar.hidden = true;
  intoMain(selectBar);

  // ---- one filter band, not two stacked rows ----
  // Status chips and tag/favorite chips used to be two block-level rows 40px
  // apart (measured in 3a: Δtop 39-40px at every desktop width, and the
  // Follower chip started 403px to the LEFT of where the last status chip
  // ended, i.e. the two rows overlap horizontally). Both kinds filter the same
  // grid, so they now share one wrapping flex band with a rule between them.
  // The two row elements keep their old class names: the phone rules
  // (mobile.css) and the harness selectors match on them.
  const filters = document.createElement('div');
  filters.className = 'lib-filters';
  const filterDivider = document.createElement('span');
  filterDivider.className = 'lib-filter-div';
  filterDivider.setAttribute('aria-hidden', 'true');

  // ---- status chips (multi-select) ----
  const statusRow = document.createElement('div');
  statusRow.className = 'lib-bookshelves lib-status-row';
  const statusChips: Record<string, HTMLButtonElement> = {};
  for (const s of STATUS_ORDER) {
    const c = document.createElement('button');
    c.className = 'chip';
    c.textContent = STATUS_LABELS[s];
    c.addEventListener('click', () => {
      const i = view.statuses.indexOf(s);
      if (i >= 0) view.statuses.splice(i, 1);
      else view.statuses.push(s);
      persistView();
      renderChips();
      renderControls();
      renderGrid();
    });
    statusChips[s] = c;
    statusRow.appendChild(c);
  }

  // ---- favorites + tag filter chips ----
  const tagRow = document.createElement('div');
  tagRow.className = 'lib-bookshelves lib-tag-row';

  filters.appendChild(statusRow);
  filters.appendChild(filterDivider);
  filters.appendChild(tagRow);
  intoMain(filters);

  // ---- bookshelf chips + management actions ----
  // Not part of the band above: the shelf chips pick the *scope* the grid
  // shows (which subset the counts refer to), while the band picks which
  // entries inside that scope match. Merging them later would read as one
  // filter group and the counts would stop meaning the same thing.
  const shelfBar = document.createElement('div');
  shelfBar.className = 'lib-bookshelves lib-shelf-row';
  intoMain(shelfBar);
  // 2d: on the phone the chips join the Filters & sort row.
  if (isPhone()) controls.appendChild(shelfBar);

  const grid = document.createElement('div');
  grid.className = 'lib-grid';
  intoMain(grid);

  // ---- state ----
  let bookshelves: BookshelfInfo[] = [];
  let entries: LibraryEntryInfo[] = [];
  const view: LibraryView = defaultLibraryView();
  let newMode = false;
  let renameTarget: number | null = null;
  let loadedOnce = false;
  let selectMode = false;
  const selected = new Set<number>();
  let allTags: string[] = [];
  let favoritesFirst = true;
  let staleList: LibraryEntryInfo[] = [];
  let staleThresholdDays = STALE_THRESHOLD_DEFAULT;

  function setStatus(msg: string): void {
    status.textContent = msg;
  }

  function smallBtn(label: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = 'chip chip-btn';
    b.textContent = label;
    return b;
  }

  newBtn.addEventListener('click', () => {
    if (!newMode) {
      newMode = true;
      renameTarget = null;
      newInput.hidden = false;
      newBtn.textContent = 'Add';
      newInput.value = '';
      newInput.focus();
      return;
    }
    const name = newInput.value.trim();
    if (!name) {
      setStatus('Type a bookshelf name first.');
      return;
    }
    void window.sakuga
      .createBookshelf(name)
      .then(() => {
        newMode = false;
        newInput.hidden = true;
        newBtn.textContent = 'New bookshelf';
        setStatus('');
        void load();
      })
      .catch((e: Error) => setStatus(e.message));
  });

  // ---- controls behavior ----
  searchInput.addEventListener('input', () => {
    view.search = searchInput.value;
    renderControls();
    renderGrid();
  });
  sortSel.addEventListener('change', () => {
    view.sort = sortSel.value as LibraryView['sort'];
    persistView();
    renderGrid();
  });
  viewModeSel.addEventListener('change', () => {
    view.viewMode = viewModeSel.value as LibraryView['viewMode'];
    persistView();
    syncViewOptionControls();
    renderGrid();
  });
  gridSizeSel.addEventListener('change', () => {
    view.gridSize = gridSizeSel.value as LibraryView['gridSize'];
    persistView();
    renderGrid();
  });
  function syncViewOptionControls(): void {
    viewModeSel.value = view.viewMode;
    gridSizeSel.value = view.gridSize;
    gridSizeSel.disabled = view.viewMode !== 'grid';
    for (const b of BADGE_KEYS)
      badgeChips[b.key].classList.toggle('active', view.badges[b.key]);
  }
  clearBtn.addEventListener('click', () => {
    const cleared = clearLibraryFilters(view);
    view.search = cleared.search;
    view.statuses = cleared.statuses;
    view.bookshelf = cleared.bookshelf;
    view.tags = cleared.tags;
    view.favoritesOnly = cleared.favoritesOnly;
    searchInput.value = '';
    persistView();
    renderChips();
    renderControls();
    renderGrid();
  });

  // Phone: filters + sort live in a bottom sheet.
  function openPhoneFilters(): void {
    const content = document.createElement('div');
    content.className = 'lib-phone-filters';
    const field = (label: string, el2: HTMLElement): void => {
      const lab = document.createElement('div');
      lab.className = 'sheet-field-label';
      lab.textContent = label;
      content.appendChild(lab);
      content.appendChild(el2);
    };
    const sSel = document.createElement('select');
    sSel.className = 'setting-select';
    for (const s of LIBRARY_SORTS) {
      const o = document.createElement('option');
      o.value = s.value;
      o.textContent = s.label;
      sSel.appendChild(o);
    }
    sSel.value = view.sort;
    sSel.addEventListener('change', () => {
      view.sort = sSel.value as LibraryView['sort'];
      sortSel.value = sSel.value;
      persistView();
      renderGrid();
    });
    field('Sort', sSel);
    field(
      'View',
      segmented({
        options: [
          { id: 'list', label: 'List' },
          { id: 'grid', label: 'Grid' }
        ],
        value: view.viewMode,
        onChange: (v) => {
          view.viewMode = v;
          viewModeSel.value = v;
          persistView();
          syncViewOptionControls();
          renderGrid();
        }
      })
    );
    const gSel = document.createElement('select');
    gSel.className = 'setting-select';
    for (const m of [
      { value: 'small', label: 'Small' },
      { value: 'medium', label: 'Medium' },
      { value: 'large', label: 'Large' }
    ]) {
      const o = document.createElement('option');
      o.value = m.value;
      o.textContent = m.label;
      gSel.appendChild(o);
    }
    gSel.value = view.gridSize;
    gSel.addEventListener('change', () => {
      view.gridSize = gSel.value as LibraryView['gridSize'];
      gridSizeSel.value = gSel.value;
      persistView();
      renderGrid();
    });
    field('Card size', gSel);
    const stWrap = document.createElement('div');
    stWrap.className = 'chip-row';
    for (const s of STATUS_ORDER) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'chip chip-btn' + (view.statuses.includes(s) ? ' active' : '');
      c.textContent = STATUS_LABELS[s];
      c.addEventListener('click', () => {
        const i = view.statuses.indexOf(s);
        if (i >= 0) view.statuses.splice(i, 1);
        else view.statuses.push(s);
        c.classList.toggle('active', view.statuses.includes(s));
        persistView();
        renderChips();
        renderControls();
        renderGrid();
      });
      stWrap.appendChild(c);
    }
    field('Status', stWrap);
    const bdWrap = document.createElement('div');
    bdWrap.className = 'chip-row';
    for (const b of BADGE_KEYS) {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'chip chip-btn' + (view.badges[b.key] ? ' active' : '');
      c.textContent = b.label;
      c.addEventListener('click', () => {
        view.badges[b.key] = !view.badges[b.key];
        c.classList.toggle('active', view.badges[b.key]);
        persistView();
        syncViewOptionControls();
        renderGrid();
      });
      bdWrap.appendChild(c);
    }
    field('Badges', bdWrap);
    // 2d: favorites + tag filters stay reachable on the phone (their chip
    // rows are hidden in the compact chrome).
    const favWrap = document.createElement('div');
    favWrap.className = 'chip-row';
    const favChip = document.createElement('button');
    favChip.type = 'button';
    favChip.className = 'chip chip-btn' + (view.favoritesOnly ? ' active' : '');
    favChip.textContent = 'Favorites only';
    favChip.addEventListener('click', () => {
      view.favoritesOnly = !view.favoritesOnly;
      favChip.classList.toggle('active', view.favoritesOnly);
      persistView();
      renderTagBar();
      renderControls();
      renderGrid();
    });
    favWrap.appendChild(favChip);
    field('Favorites', favWrap);
    if (allTags.length > 0) {
      const tgWrap = document.createElement('div');
      tgWrap.className = 'chip-row';
      for (const name of allTags) {
        const c = document.createElement('button');
        c.type = 'button';
        c.className = 'chip chip-btn' + (view.tags.includes(name) ? ' active' : '');
        c.textContent = name;
        c.addEventListener('click', () => {
          const i = view.tags.indexOf(name);
          if (i >= 0) view.tags.splice(i, 1);
          else view.tags.push(name);
          c.classList.toggle('active', view.tags.includes(name));
          persistView();
          renderTagBar();
          renderControls();
          renderGrid();
        });
        tgWrap.appendChild(c);
      }
      field('Tags', tgWrap);
    }
    const sheetRef = openSheet({
      title: 'Filters & sort',
      content,
      actions: [{ label: 'Done', primary: true, onClick: () => {} }]
    });
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn-ghost';
    clear.textContent = 'Clear filters';
    clear.addEventListener('click', () => {
      clearBtn.click();
      sheetRef.close();
    });
    content.appendChild(clear);
  }

  // Phone: long-press a row/card to enter multi-select.
  function enterSelectionFor(id: number): void {
    if (!selectMode) {
      selectMode = true;
      selectBtn.textContent = 'Done';
    }
    if (!selected.has(id)) selected.add(id);
    renderSelectBar();
    renderGrid();
  }

  // ---- multi-select ----
  selectBtn.addEventListener('click', () => {
    selectMode = !selectMode;
    if (!selectMode) selected.clear();
    selectBtn.textContent = selectMode ? 'Done' : 'Select';
    renderSelectBar();
    renderGrid();
  });

  function selectedEntries(): LibraryEntryInfo[] {
    return entries.filter((e) => selected.has(e.id));
  }

  function renderSelectBar(): void {
    selectBar.hidden = !selectMode;
    document.body.classList.toggle('lib-selecting', selectMode);
    if (!selectMode) return;
    selectBar.innerHTML = '';
    const n = selected.size;
    const label = document.createElement('span');
    label.className = 'small lib-note';
    label.textContent =
      n === 0 ? 'Click cards to select them.' : `${n} selected`;
    selectBar.appendChild(label);
    const mk = (text: string, fn: (ev: MouseEvent) => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.className = 'chip chip-btn';
      b.textContent = text;
      b.disabled = n === 0;
      b.addEventListener('click', fn);
      return b;
    };
    const addBtn = mk('Add to bookshelf', (ev) => {
      ev.stopPropagation();
      toggleFixedMenu(addBtn, (): MenuEntry[] => {
        const list: MenuEntry[] = bookshelves.map((b) => ({
          label: `${b.name} (${b.count})`,
          onPick: () => void batchSetShelf(b.id, true)
        }));
        if (bookshelves.length === 0)
          list.push({ label: 'No bookshelves yet', onPick: () => {} });
        return list;
      });
    });
    const rmShelfBtn = mk('Remove from bookshelf', (ev) => {
      ev.stopPropagation();
      toggleFixedMenu(rmShelfBtn, (): MenuEntry[] => {
        const list: MenuEntry[] = bookshelves.map((b) => ({
          label: `${b.name} (${b.count})`,
          onPick: () => void batchSetShelf(b.id, false)
        }));
        if (bookshelves.length === 0)
          list.push({ label: 'No bookshelves yet', onPick: () => {} });
        return list;
      });
    });
    const statusBtn = mk('Set status', (ev) => {
      ev.stopPropagation();
      toggleFixedMenu(statusBtn, (): MenuEntry[] =>
        STATUS_ORDER.map((s) => ({
          label: STATUS_LABELS[s],
          onPick: () => void batchSetStatus(s)
        }))
      );
    });
    const rmBtn = mk('Remove from library', () => void batchRemove());
    const clearSel = mk('Clear selection', () => {
      selected.clear();
      renderSelectBar();
      renderGrid();
    });
    selectBar.appendChild(addBtn);
    selectBar.appendChild(rmShelfBtn);
    selectBar.appendChild(statusBtn);
    selectBar.appendChild(rmBtn);
    selectBar.appendChild(clearSel);
    // 2d: the Select/Done toggle is hidden on the phone, so the bar itself
    // carries a Done button to leave selection mode.
    if (isPhone()) {
      const done = mk('Done', () => {
        selectMode = false;
        selected.clear();
        selectBtn.textContent = 'Select';
        renderSelectBar();
        renderGrid();
      });
      selectBar.appendChild(done);
    }
  }

  async function finishBatch(): Promise<void> {
    selected.clear();
    selectMode = false;
    selectBtn.textContent = 'Select';
    await load();
    renderSelectBar();
  }

  async function batchSetShelf(shelfId: number, add: boolean): Promise<void> {
    const list = selectedEntries();
    try {
      await Promise.all(
        list.map((e) => {
          const ids = new Set(e.bookshelfIds);
          if (add) ids.add(shelfId);
          else ids.delete(shelfId);
          return window.sakuga.setBookshelves(
            e.sourceId,
            e.animeId,
            [...ids].sort((a, b) => a - b)
          );
        })
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
    await finishBatch();
  }

  async function batchSetStatus(s: LibraryStatus): Promise<void> {
    const list = selectedEntries();
    try {
      await Promise.all(
        list.map((e) =>
          window.sakuga.setLibraryStatus(e.sourceId, e.animeId, s)
        )
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
    await finishBatch();
  }

  async function batchRemove(): Promise<void> {
    const list = selectedEntries();
    if (
      !confirm(
        `Remove ${list.length} title${list.length === 1 ? '' : 's'} from your library? Their watch history is deleted too.`
      )
    )
      return;
    try {
      await Promise.all(
        list.map((e) => window.sakuga.removeLibrary(e.sourceId, e.animeId))
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
    await finishBatch();
  }

  function renderControls(): void {
    const active = libraryViewActive(view);
    clearBtn.hidden = !active;
    const shown = applyLibraryView(entries, view, favoritesFirst).length;
    count.textContent = active
      ? `${shown} of ${entries.length}`
      : entries.length === 1
        ? '1 title'
        : `${entries.length} titles`;
  }

  function renderChips(): void {
    // status chips
    for (const s of STATUS_ORDER) {
      statusChips[s].classList.toggle(
        'active',
        view.statuses.includes(s)
      );
    }
    renderTagBar();
    renderShelfBar();
  }

  function persistView(): void {
    const state = {
      statuses: view.statuses,
      bookshelf: view.bookshelf,
      sort: view.sort,
      tags: view.tags,
      favoritesOnly: view.favoritesOnly,
      gridSize: view.gridSize,
      viewMode: view.viewMode,
      badges: view.badges
    };
    // Best effort: the view always works in memory even if the save fails.
    void window.sakuga
      .getSettings()
      .then((s) => {
        if (isPhone()) {
          // 2a: phone keeps its own viewMode/gridSize; the desktop key's
          // viewMode/gridSize are preserved untouched.
          const split = splitPhoneViewPersist(state, s.libraryView);
          return window.sakuga.saveSettings({
            ...s,
            libraryView: split.libraryView,
            libraryViewPhone: split.libraryViewPhone
          });
        }
        return window.sakuga.saveSettings({ ...s, libraryView: state });
      })
      .catch(() => {});
  }

  /** Step 12d: "Favorites" chip plus one chip per known tag (multi-select). */
  function renderTagBar(): void {
    tagRow.innerHTML = '';
    const favChip = document.createElement('button');
    favChip.className = 'chip' + (view.favoritesOnly ? ' active' : '');
    favChip.textContent = 'Favorites';
    favChip.title = 'Show favorites only';
    favChip.addEventListener('click', () => {
      view.favoritesOnly = !view.favoritesOnly;
      persistView();
      renderTagBar();
      renderControls();
      renderGrid();
    });
    tagRow.appendChild(favChip);
    for (const name of allTags) {
      const c = document.createElement('button');
      c.className = 'chip' + (view.tags.includes(name) ? ' active' : '');
      c.textContent = name;
      c.title = 'Filter by tag';
      c.addEventListener('click', () => {
        const i = view.tags.indexOf(name);
        if (i >= 0) view.tags.splice(i, 1);
        else view.tags.push(name);
        persistView();
        renderTagBar();
        renderControls();
        renderGrid();
      });
      tagRow.appendChild(c);
    }
  }

  function renderShelfBar(): void {
    shelfBar.innerHTML = '';
    const mkChip = (label: string, id: number | 'none' | null): HTMLButtonElement => {
      const b = document.createElement('button');
      b.className = 'chip' + (view.bookshelf === id ? ' active' : '');
      b.textContent = label;
      b.addEventListener('click', () => {
        view.bookshelf = id;
        persistView();
        renderChips();
        renderControls();
        renderGrid();
      });
      return b;
    };
    shelfBar.appendChild(mkChip('All', null));
    for (const f of bookshelves)
      shelfBar.appendChild(mkChip(`${f.name} (${f.count})`, f.id));
    shelfBar.appendChild(mkChip('No bookshelf', 'none'));

    const active = bookshelves.find(
      (f) => f.id === (typeof view.bookshelf === 'number' ? view.bookshelf : -1)
    );
    if (active && !isPhone()) {
      const idx = bookshelves.findIndex((b) => b.id === active.id);
      const upBtn = smallBtn('↑');
      upBtn.title = 'Move up';
      upBtn.disabled = idx <= 0;
      upBtn.addEventListener('click', () => moveShelf(active.id, -1));
      const downBtn = smallBtn('↓');
      downBtn.title = 'Move down';
      downBtn.disabled = idx === bookshelves.length - 1;
      downBtn.addEventListener('click', () => moveShelf(active.id, 1));
      const renameBtn = smallBtn(
        renameTarget === active.id ? 'Cancel' : 'Rename'
      );
      renameBtn.addEventListener('click', () => {
        renameTarget = renameTarget === active.id ? null : active.id;
        renderShelfBar();
        const input = shelfBar.querySelector<HTMLInputElement>('input.lib-rename');
        if (input) input.focus();
      });
      const delBtn = smallBtn('Delete');
      delBtn.addEventListener('click', () => {
        if (
          !confirm(
            `Delete bookshelf "${active.name}"? Its anime stay in your library, they just become ungrouped.`
          )
        )
          return;
        void window.sakuga
          .deleteBookshelf(active.id)
          .then(() => {
            view.bookshelf = null;
            setStatus('');
            void load();
          })
          .catch((e: Error) => setStatus(e.message));
      });
      shelfBar.appendChild(upBtn);
      shelfBar.appendChild(downBtn);
      shelfBar.appendChild(renameBtn);
      shelfBar.appendChild(delBtn);
      if (renameTarget === active.id) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'lib-rename';
        input.value = active.name;
        const ok = smallBtn('Save');
        ok.addEventListener('click', () => {
          const name = input.value.trim();
          if (!name) return;
          void window.sakuga
            .renameBookshelf(active.id, name)
            .then(() => {
              renameTarget = null;
              setStatus('');
              void load();
            })
            .catch((e: Error) => setStatus(e.message));
        });
        shelfBar.appendChild(input);
        shelfBar.appendChild(ok);
      }
    } else if (!isPhone() || bookshelves.length === 0) {
      // 2d: on the phone the hint shows only when there are no bookshelves,
      // as a single muted line.
      const note = document.createElement('span');
      note.className = 'small lib-note' + (bookshelves.length === 0 ? ' lib-shelf-hint' : '');
      note.textContent =
        bookshelves.length > 0
          ? `Select a bookshelf to rename or delete it. Deleting a bookshelf keeps its ${noun} (they just become ungrouped).`
          : isManga
            ? 'Create a bookshelf to group your manga. Manga you add or start reading appear here.'
            : 'Create a bookshelf to group your anime. Anime you start watching appear here automatically.';
      shelfBar.appendChild(note);
    }
  }

  async function load(): Promise<void> {
    if (destroyed) return;
    // Background: refresh last-known episode counts.
    void window.sakuga.kickEpisodeRefresh().catch(() => {});
    try {
      const [f, e, tags, s] = await Promise.all([
        window.sakuga.listBookshelves(media),
        window.sakuga.listLibrary(null, media),
        window.sakuga.listTags(),
        window.sakuga.getSettings()
      ]);
      if (destroyed) return;
      bookshelves = f;
      entries = e;
      allTags = tags;
      // Drop persisted tag filters whose tag no longer exists.
      view.tags = view.tags.filter((t) => allTags.includes(t));
      if (!loadedOnce) {
        loadedOnce = true;
        const sv = sanitizeLibraryView(
          (s as SettingsData | null)?.libraryView
        );
        view.statuses = sv.statuses;
        view.bookshelf = sv.bookshelf;
        view.sort = sv.sort;
        view.tags = sv.tags;
        view.favoritesOnly = sv.favoritesOnly;
        // 2a: view mode + card size come from the layout-matched key.
        const vf = selectViewFields(
          (s as SettingsData | null) ?? {},
          isPhone()
        );
        view.gridSize = vf.gridSize;
        view.viewMode = vf.viewMode;
        view.badges = sv.badges;
        favoritesFirst =
          (s as SettingsData | null)?.showFavoritesFirst !== false;
      }
      // A filtered-to bookshelf may have been deleted behind our back.
      if (
        typeof view.bookshelf === 'number' &&
        !bookshelves.some((x) => x.id === view.bookshelf)
      ) {
        view.bookshelf = null;
      }
      // Step 12f: recompute stale candidates (settings may have changed).
      staleThresholdDays = clampStaleThreshold(s.staleThresholdDays);
      staleList = staleCandidates(
        entries,
        staleThresholdDays,
        Date.now() / 1000,
        sanitizeStaleDismissals(s.staleDismissals)
      );
      // Drop selections whose entry no longer exists.
      for (const id of [...selected]) {
        if (!entries.some((e) => e.id === id)) selected.delete(id);
      }
      sortSel.value = view.sort;
      syncViewOptionControls();
      renderChips();
      renderControls();
      renderSelectBar();
      renderGrid();
      renderStaleBanner();
    } catch (err) {
      if (destroyed) return;
      grid.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'error-text';
      p.textContent = err instanceof Error ? err.message : String(err);
      grid.appendChild(p);
      grid.appendChild(reportProblemButton());
    }
  }

  function moveShelf(id: number, dir: -1 | 1): void {
    const order = bookshelves.map((b) => b.id);
    const i = order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    void window.sakuga
      .reorderBookshelves(order)
      .then(() => load())
      .catch((e: Error) => setStatus(e.message));
  }

  /**
 *. This card button used to print a bookshelf name
 * inside its own box. Measured pre-fix: the label needs 87px, and the
   * small card gave the button 21px (medium 81/84/72px at 1024/1280/1920), so
   * the word was cut mid-glyph at every desktop width. The words move to the
   * accessible name — the menu the button opens already lists the shelves by
   * name — and the box gets an icon plus a count badge. The old
   * `bookshelfLabel()` helper went with them: this button was its only caller
   * (grep in this file: the shelf FILTER chip at mkChip('No bookshelf', …) is a
   * different control and the list view has no shelf button at all).
   *
   * The wording is pure shared logic (shared/library-shelf.ts, unit-tested in
   * tests/library-shelf.test.ts) because the desktop menu and the phone sheet
   * must say the same thing.
   */
  function shelfA11yName(e: LibraryEntryInfo): string {
    return shelfButtonName(e.bookshelfIds, bookshelves);
  }

  function setShelves(e: LibraryEntryInfo, ids: number[]): void {
    void window.sakuga
      .setBookshelves(e.sourceId, e.animeId, ids)
      .then(() => load())
      .catch((err: Error) => setStatus(err.message));
  }

  /** one random Plan to Watch / Read title (the shelf and filters apply). */
  function openPick(): void {
    document.querySelector('.lib-pick')?.remove();
    const inView = applyLibraryView(entries, view, favoritesFirst).filter((e) => e.status === 'plan_to_watch');
    const pool = inView.length > 0 ? inView : entries.filter((e) => e.status === 'plan_to_watch');
    const ov = document.createElement('div');
    ov.className = 'lib-pick';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', 'Pick for me');
    const card = document.createElement('div');
    card.className = 'lib-pick-card';
    ov.appendChild(card);
    const close = (): void => {
      ov.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    ov.addEventListener('click', (e) => {
      if (e.target === ov) close();
    });
    document.addEventListener('keydown', onKey);
    let last: number | null = null;
    const draw = (): void => {
      card.replaceChildren();
      if (pool.length === 0) {
        const p = document.createElement('p');
        p.className = 'empty-text';
        p.textContent = `Nothing in ${STATUS_LABELS.plan_to_watch} yet. Add titles there and this will pick one.`;
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.className = 'btn-primary';
        ok.textContent = 'Close';
        ok.addEventListener('click', close);
        card.append(p, ok);
        return;
      }
      let i = Math.floor(Math.random() * pool.length);
      if (pool.length > 1 && i === last) i = (i + 1) % pool.length;
      last = i;
      const e = pool[i];
      const img = document.createElement('img');
      img.className = 'lib-pick-cover';
      img.alt = '';
      attachCover(img, e.cover);
      const t = document.createElement('h3');
      t.className = 'lib-pick-title';
      t.textContent = e.title;
      const note = document.createElement('p');
      note.className = 'small lib-pick-note';
      note.textContent =
        inView.length > 0
          ? `From ${pool.length} in ${STATUS_LABELS.plan_to_watch}${inView.length !== entries.filter((x) => x.status === 'plan_to_watch').length ? ' (with your filters)' : ''}.`
          : `From ${pool.length} in ${STATUS_LABELS.plan_to_watch} (your filters matched none).`;
      const row = document.createElement('div');
      row.className = 'lib-pick-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn-primary';
      open.textContent = 'Open';
      open.addEventListener('click', () => {
        close();
        location.hash = Number(e.anilistId ?? 0) > 0 ? `#/title/${Number(e.anilistId)}` : sourcePageOf(e);
      });
      const again = document.createElement('button');
      again.type = 'button';
      again.className = 'btn-ghost';
      again.textContent = 'Pick again';
      again.disabled = pool.length < 2;
      again.addEventListener('click', draw);
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'btn-ghost';
      x.textContent = 'Close';
      x.addEventListener('click', close);
      row.append(open, again, x);
      card.append(img, t, note, row);
      open.focus();
    };
    draw();
    document.body.appendChild(ov);
  }

  function renderGrid(): void {
    grid.innerHTML = '';
    grid.className =
      view.viewMode === 'list' ? 'lib-list' : `lib-grid grid-${view.gridSize}`;
    if (entries.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-text';
      p.textContent =
        isManga
          ? 'Your manga library is empty — start reading something and it will appear here.'
          : 'Your library is empty — start watching something and it will appear here.';
      grid.appendChild(p);
      return;
    }
    const shown = applyLibraryView(entries, view, favoritesFirst);
    if (shown.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-text';
      p.textContent = 'Nothing matches your filters.';
      grid.appendChild(p);
      return;
    }
    if (view.viewMode === 'list') {
      for (const e of shown) grid.appendChild(makeRow(e));
    } else {
      for (const e of shown) grid.appendChild(makeCard(e));
    }
  }

  /** Step 12b: the card "details" dialog with the shared entry panel. */
  function openDetails(e: LibraryEntryInfo): void {
    const overlay = document.createElement('div');
    overlay.className = 'lib-details-overlay';
    const card = document.createElement('div');
    card.className = 'lib-details-card';
    const title = document.createElement('h3');
    title.className = 'lib-details-title';
    title.textContent = e.title;
    const panel = document.createElement('div');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn-primary lib-details-close';
    closeBtn.textContent = 'Close';
    card.appendChild(title);
    card.appendChild(panel);
    card.appendChild(closeBtn);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    panel.appendChild(
      entryDetailsPanel(e, (next) => {
        const i = entries.findIndex((x) => x.id === next.id);
        if (i >= 0) entries[i] = next;
        renderGrid();
      })
    );
    let closed = false;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && !closed) {
        ev.preventDefault();
        close();
      }
    };
    function close(): void {
      if (closed) return;
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
    }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) close();
    });
    document.addEventListener('keydown', onKey, true);
  }

  /** Step 12f: banner text + Review button (hidden when nothing is stale). */
  function renderStaleBanner(): void {
    staleBanner.innerHTML = '';
    if (staleList.length === 0) {
      staleBanner.hidden = true;
      return;
    }
    staleBanner.hidden = false;
    const label = document.createElement('span');
    label.className = 'lib-stale-label';
    label.textContent = `${staleList.length} title${
      staleList.length === 1 ? '' : 's'
    } not watched in ${staleThresholdDays}+ days`;
    const reviewBtn = document.createElement('button');
    reviewBtn.type = 'button';
    reviewBtn.className = 'btn-ghost';
    reviewBtn.textContent = 'Review';
    reviewBtn.addEventListener('click', openStaleReview);
    staleBanner.appendChild(label);
    staleBanner.appendChild(reviewBtn);
  }

  /** Step 12f: review panel — Move to On Hold / Keep / Dismiss for 30 days. */
  function openStaleReview(): void {
    const overlay = document.createElement('div');
    overlay.className = 'lib-details-overlay';
    const card = document.createElement('div');
    card.className = 'lib-details-card lib-stale-card';
    const title = document.createElement('h3');
    title.className = 'lib-details-title';
    title.textContent = 'Stale titles';
    const sub = document.createElement('p');
    sub.className = 'small lib-stale-sub';
    sub.textContent =
      `${STATUS_LABELS.watching} titles you have not opened in a while. Nothing is changed automatically.`;
    const list = document.createElement('div');
    list.className = 'lib-stale-list';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn-primary';
    closeBtn.textContent = 'Close';
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(list);
    card.appendChild(closeBtn);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    let closed = false;
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && !closed) {
        ev.preventDefault();
        close();
      }
    };
    function close(): void {
      if (closed) return;
      closed = true;
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
    }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) close();
    });
    document.addEventListener('keydown', onKey, true);

    for (const e of staleList) {
      const row = document.createElement('div');
      row.className = 'lib-stale-row';
      const cover = document.createElement('img');
      cover.className = 'lib-stale-cover';
      cover.alt = '';
      attachCover(cover, e.cover);
      cover.onerror = () => keepAsPlaceholder(cover);
      const main = document.createElement('div');
      main.className = 'lib-row-main';
      const t = document.createElement('div');
      t.className = 'lib-row-title';
      t.textContent = libraryTitleOf(e);
      const when = e.lastWatchedAt > 0 ? e.lastWatchedAt : e.addedAt;
      const subEl = document.createElement('div');
      subEl.className = 'small lib-sub';
      subEl.textContent =
        (
          when > 0 ? `Last watched ${fmtDate(when)}` : 'Never watched'
        ) + ` · ${sourcesCountWords(e)}`;
      main.appendChild(t);
      main.appendChild(subEl);
      const actions = document.createElement('div');
      actions.className = 'lib-stale-actions';
      const mk = (text: string, fn: () => void): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn-ghost';
        b.textContent = text;
        b.addEventListener('click', fn);
        return b;
      };
      const removeRow = (): void => {
        row.remove();
        staleList = staleList.filter((x) => x.id !== e.id);
        renderStaleBanner();
        if (staleList.length === 0) close();
      };
      actions.appendChild(
        mk('Move to On Hold', () => {
          void window.sakuga
            .setLibraryStatus(e.sourceId, e.animeId, 'on_hold')
            .then(() => {
              const i = entries.findIndex((x) => x.id === e.id);
              if (i >= 0)
                entries[i] = { ...entries[i], status: 'on_hold' };
              removeRow();
              renderGrid();
            })
            .catch((err: Error) => setStatus(err.message));
        })
      );
      actions.appendChild(mk('Keep', () => removeRow()));
      actions.appendChild(
        mk('Dismiss for 30 days', () => {
          void window.sakuga
            .getSettings()
            .then((s) => {
              const dismissals = {
                ...(sanitizeStaleDismissals(s.staleDismissals) ?? {})
              };
              dismissals[String(e.id)] =
                Date.now() / 1000 + STALE_DISMISS_DAYS * 86400;
              return window.sakuga.saveSettings({
                ...s,
                staleDismissals: dismissals
              });
            })
            .then(() => removeRow())
            .catch((err: Error) => setStatus(err.message));
        })
      );
      row.appendChild(cover);
      row.appendChild(main);
      row.appendChild(actions);
      list.appendChild(row);
    }
  }

  const STAR_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17l-6.1 3.6 1.4-6.8L2.2 9.1l6.9-.8z"/></svg>';

  /** Step 12e: compact list row (title, status, progress, badges). */
  function makeRow(e: LibraryEntryInfo): HTMLElement {
    const row = document.createElement('div');
    row.className = 'lib-row' + (selected.has(e.id) ? ' selected' : '');

    const cover = document.createElement('img');
    cover.className = 'lib-list-cover';
    cover.alt = '';
    cover.loading = 'lazy';
    attachCover(cover, e.cover);
    cover.onerror = () => keepAsPlaceholder(cover);
    row.appendChild(cover);

    if (isPhone()) {
      // 2c: purpose-built phone list row — 48x68 cover, clamped title, nowrap
      // meta chunks, full-width thin progress, 44px Play + 44px "..." buttons.
      const main = document.createElement('div');
      main.className = 'lib-row-main';
      const t = document.createElement('div');
      t.className = 'lib-row-title';
      t.textContent = libraryTitleOf(e);
      main.appendChild(t);
      const meta = document.createElement('div');
      meta.className = 'lib-row-meta';
      const epChunk = document.createElement('span');
      epChunk.className = 'lib-meta-chunk';
      epChunk.textContent =
        e.lastEpisodeNumber != null
          ? isManga
            ? whereWords(e)
            : `Ep ${e.lastEpisodeNumber}${
                e.lastPosition > 0 ? ' · ' + fmtTime(e.lastPosition) : ''
              }`
          : 'Not started';
      meta.appendChild(epChunk);
      // the row's identity, in the words shared with every other
      // consumer (a row nothing matched says exactly that).
      const idChunk = document.createElement('span');
      idChunk.className = 'lib-meta-chunk';
      idChunk.textContent = sourcesCountWords(e);
      meta.appendChild(idChunk);
      if (view.badges.status) {
        const st = document.createElement('span');
        st.className = 'lib-meta-chunk lib-status-chunk';
        st.textContent = STATUS_LABELS[e.status];
        meta.appendChild(st);
      }
      const badge = view.badges.unwatched ? badgeForEntry(e) : null;
      if (badge) {
        const bd = document.createElement('span');
        bd.className = 'lib-score-chip';
        bd.textContent = badge.text;
        meta.appendChild(bd);
      }
      main.appendChild(meta);
      const bar = document.createElement('div');
      bar.className = 'lib-progress lib-row-progress';
      const fill = document.createElement('div');
      fill.className = 'lib-progress-fill';
      fill.style.width =
        e.lastDuration > 0
          ? `${Math.min(100, (e.lastPosition / e.lastDuration) * 100).toFixed(1)}%`
          : '0%';
      bar.appendChild(fill);
      main.appendChild(bar);
      row.appendChild(main);

      const actions = document.createElement('div');
      actions.className = 'lib-row-actions';
      const cont = buildPlayControl(e, 'svg', true, true);
      const dots = document.createElement('button');
      dots.type = 'button';
      dots.className = 'lib-phone-dots';
      dots.textContent = '⋯';
      dots.title = 'Actions';
      dots.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openCardActions(e);
      });
      actions.appendChild(cont);
      actions.appendChild(dots);
      row.appendChild(actions);

      row.addEventListener('click', (ev) => {
        if (selectMode) {
          if (selected.has(e.id)) selected.delete(e.id);
          else selected.add(e.id);
          renderSelectBar();
          renderGrid();
          return;
        }
        const target = ev.target as HTMLElement;
        if (target.closest('button, select')) return;
        location.hash = sourcePageOf(e);
      });
      attachLongPress(row, () => enterSelectionFor(e.id));
      return row;
    }

    const main = document.createElement('div');
    main.className = 'lib-row-main';
    const t = document.createElement('div');
    t.className = 'lib-row-title';
    t.textContent = libraryTitleOf(e);
    if (view.badges.score && e.score != null) {
      const sc = document.createElement('span');
      sc.className = 'lib-score-chip';
      sc.innerHTML = `${STAR_SVG}<span>${e.score}</span>`;
      t.appendChild(sc);
    }
    const sub = document.createElement('div');
    sub.className = 'small lib-sub';
    sub.textContent =
      (
        e.lastEpisodeNumber != null
          ? isManga
            ? whereWords(e)
            : `Ep ${e.lastEpisodeNumber} · ${fmtTime(e.lastPosition)}`
          : 'Not started'
      ) +
      // the same identity words the grid, the list and the statistics
      // use — a row nothing matched says so on the phone too.
      ` · ${sourcesCountWords(e)}`;
    main.appendChild(t);
    main.appendChild(sub);
    row.appendChild(main);

    if (view.badges.unwatched) {
      const badge = badgeForEntry(e);
      if (badge) {
        const bd = document.createElement('span');
        bd.className = 'lib-score-chip';
        bd.textContent = badge.text;
        row.appendChild(bd);
      }
    }
    if (view.badges.status) {
      const statusTag = createStatusMenu(e.status, (s) => {
        void window.sakuga
          .setLibraryStatus(e.sourceId, e.animeId, s)
          .then(() => load())
          .catch((err: Error) => setStatus(err.message));
      });
      row.appendChild(statusTag);
    }

    const bar = document.createElement('div');
    bar.className = 'lib-progress lib-row-progress';
    const fill = document.createElement('div');
    fill.className = 'lib-progress-fill';
    fill.style.width =
      e.lastDuration > 0
        ? `${Math.min(100, (e.lastPosition / e.lastDuration) * 100).toFixed(1)}%`
        : '0%';
    bar.appendChild(fill);
    row.appendChild(bar);

    const actions = document.createElement('div');
    actions.className = 'lib-row-actions';
    const cont = buildPlayControl(e, 'glyph');
    const det = document.createElement('button');
    det.type = 'button';
    det.className = 'icon-btn';
    det.title = 'Details: score, notes, tags, dates';
    det.innerHTML = PENCIL_SVG;
    det.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openDetails(e);
    });
    const rm = document.createElement('button');
    rm.className = 'icon-btn';
    rm.textContent = '×';
    rm.title = 'Remove from library';
    rm.addEventListener('click', () => {
      void window.sakuga
        .removeLibrary(e.sourceId, e.animeId)
        .then(() => load())
        .catch((err: Error) => setStatus(err.message));
    });
    actions.appendChild(cont);
    actions.appendChild(det);
    actions.appendChild(rm);
    row.appendChild(actions);

    row.addEventListener('click', (ev) => {
      if (selectMode) {
        if (selected.has(e.id)) selected.delete(e.id);
        else selected.add(e.id);
        renderSelectBar();
        renderGrid();
        return;
      }
      const target = ev.target as HTMLElement;
      if (target.closest('button, select')) return;
      location.hash = sourcePageOf(e);
    });
    if (isPhone()) attachLongPress(row, () => enterSelectionFor(e.id));
    return row;
  }

  // 2b: the "..." button on phone cards opens all card actions as a sheet.
  /**
 * The library's play control, built in ONE place.
   * The decision, the accessible name and the listener come from
   * `decideLibraryPlay`, so no variant can attach a handler only when a last
   * episode exists — that is the bug: two of the copies put the listener
   * inside `if (e.lastEpisodeId)`, so a row the user has not started was
   * rendered, pressable and answered nothing.
   *
   * `mark` picks the LOOK only (the phone card's inline SVG, the desktop's
   * glyph, the card's word) — a look is styling, and the three marks render
   * the same decision; `stop` is kept where a variant sits inside a card that
   * also answers clicks.
   */
  function buildPlayControl(
    e: LibraryEntryInfo,
    mark: 'glyph' | 'svg' | 'words',
    stop = false,
    phoneVariant = false
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'btn-primary lib-play' + (phoneVariant ? ' lib-phone-play' : '');
    const decision = decideLibraryPlay({
      sourceId: e.sourceId,
      animeId: e.animeId,
      lastSourceId: e.lastSourceId,
      lastAnimeId: e.lastAnimeId,
      lastEpisodeId: e.lastEpisodeId,
      anilistId: e.anilistId,
      knownEpisodeNumbers: [],
      status: e.status,
      media: e.media,
      lastPosition: e.lastPosition
    });
    btn.title = decision.label;
    btn.setAttribute('aria-label', decision.label);
    if (mark === 'svg') {
      btn.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"></path></svg>';
    } else if (mark === 'words') {
      btn.textContent = decision.label;
    } else {
      btn.textContent = '\u25b6';
    }
    // Unconditional: a control that is rendered is a control that answers.
    btn.addEventListener('click', (ev) => {
      if (stop) {
        ev.stopPropagation();
      }
      // a downloaded episode may play the download (ui/play-choice.ts)
      if (decision.action === 'resume') goPlay(decision.hash, playTargetOf(e));
      else location.hash = decision.hash;
    });
    return btn;
  }

  function openCardActions(e: LibraryEntryInfo): void {
    const shelfItems: ActionItem[] = bookshelves.map((b) => ({
      label: b.name + (e.bookshelfIds.includes(b.id) ? ' ✓' : ''),
      onClick: () => {
        const next = new Set(e.bookshelfIds);
        if (next.has(b.id)) next.delete(b.id);
        else next.add(b.id);
        setShelves(e, [...next].sort((a, b2) => a - b2));
      }
    }));
    if (bookshelves.length === 0)
      shelfItems.push({ label: 'No bookshelves yet', onClick: () => {} });
    else
      shelfItems.push({
        label: 'No bookshelves',
        danger: e.bookshelfIds.length > 0,
        onClick: () => setShelves(e, [])
      });
    const items: ActionItem[] = [
      { label: 'Details', onClick: () => openDetails(e) },
      // the same decision the desktop's play control uses -
      // a phone card's play control is this sheet, so the sheet gains "Start
      // from an episode" exactly where the desktop gains the title page's
      // picker. Nothing here is decided a second time for the phone.
      (() => {
        const decision = decideLibraryPlay({
          sourceId: e.sourceId,
          animeId: e.animeId,
          lastSourceId: e.lastSourceId,
          lastAnimeId: e.lastAnimeId,
          lastEpisodeId: e.lastEpisodeId,
          anilistId: e.anilistId,
          knownEpisodeNumbers: [],
          status: e.status,
          media: e.media,
          lastPosition: e.lastPosition
        });
        return {
          label:
            decision.action === 'resume'
              ? 'Continue'
              : isManga
                ? 'Start from a chapter'
                : 'Start from an episode',
          onClick: () => {
            if (decision.action === 'resume') goPlay(decision.hash, playTargetOf(e));
            else location.hash = decision.hash;
          }
        };
      })(),
      ...STATUS_ORDER.map(
        (s): ActionItem => ({
          label: `${e.status === s ? '✓ ' : ''}Status: ${STATUS_LABELS[s]}`,
          onClick: () =>
            void window.sakuga
              .setLibraryStatus(e.sourceId, e.animeId, s)
              .then(() => load())
              .catch((err: Error) => setStatus(err.message))
        })
      ),
      {
        label: 'Bookshelves',
        onClick: () => showActionSheet('Bookshelves', shelfItems)
      },
      {
        label: e.favorite ? 'Unfavorite' : 'Favorite',
        onClick: () =>
          void window.sakuga
            .updateLibraryFields(e.sourceId, e.animeId, {
              favorite: !e.favorite
            })
            .then(() => load())
            .catch((err: Error) => setStatus(err.message))
      },
      {
        label: 'Remove from library',
        danger: true,
        onClick: () =>
          void window.sakuga
            .removeLibrary(e.sourceId, e.animeId)
            .then(() => load())
            .catch((err: Error) => setStatus(err.message))
      }
    ];
    showActionSheet('Actions', items);
  }

  function makeCard(e: LibraryEntryInfo): HTMLElement {
    const card = document.createElement('div');
    card.className = 'lib-card' + (selected.has(e.id) ? ' selected' : '');

    const cover = document.createElement('img');
    cover.className = 'lib-cover';
    cover.alt = '';
    cover.loading = 'lazy';
    attachCover(cover, e.cover);
    cover.onerror = () => keepAsPlaceholder(cover);
    card.appendChild(cover);

    if (selected.has(e.id)) {
      const chk = document.createElement('span');
      chk.className = 'sel-check';
      chk.textContent = '✓';
      card.appendChild(chk);
    }

    if (isPhone()) {
      // 2b: compact phone card — clean cover (badge only), controls stacked in
      // the in-flow body so nothing interactive is cut by the fold (d2).
      const wrapEl = document.createElement('div');
      wrapEl.className = 'lib-cover-wrap';
      wrapEl.appendChild(cover); // moves it out of the card
      const badge = view.badges.unwatched ? badgeForEntry(e) : null;
      if (badge) {
        const bd = document.createElement('span');
        bd.className = 'ep-badge' + (badge.cls ? ` ${badge.cls}` : '');
        bd.textContent = badge.text;
        wrapEl.appendChild(bd);
      }
      card.appendChild(wrapEl);

      const body = document.createElement('div');
      body.className = 'lib-body';
      const t = document.createElement('div');
      t.className = 'lib-card-title';
      t.textContent = libraryTitleOf(e);
      body.appendChild(t);
      const meta = document.createElement('div');
      meta.className = 'lib-card-meta';
      let mtxt =
        e.lastEpisodeNumber != null
          ? isManga
            ? `Ch ${e.lastEpisodeNumber}`
            : badge
              ? `Ep ${e.lastEpisodeNumber} · ${badge.text}`
              : `Ep ${e.lastEpisodeNumber}`
          : STATUS_LABELS[e.status];
      // the row's identity, in the words shared with every other
      // consumer. A row nothing matched says so — it is not shown as if the
      // app knew, and it is not hidden.
      mtxt += ` · ${sourcesCountWords(e)}`;
      if (view.badges.score && e.score != null) mtxt += ` · ${e.score}`;
      meta.textContent = mtxt;
      body.appendChild(meta);
      const bar = document.createElement('div');
      bar.className = 'lib-progress lib-row-progress';
      const bfill = document.createElement('div');
      bfill.className = 'lib-progress-fill';
      bfill.style.width =
        e.lastDuration > 0
          ? `${Math.min(100, (e.lastPosition / e.lastDuration) * 100).toFixed(1)}%`
          : '0%';
      bar.appendChild(bfill);
      body.appendChild(bar);
      const acts = document.createElement('div');
      acts.className = 'lib-card-actions';
      // the small phone grid has no room for the words —
      // its play control is the icon, the words stay its accessible name
      const cont = buildPlayControl(e, view.gridSize === 'small' ? 'svg' : 'words', true);
      const dots = document.createElement('button');
      dots.type = 'button';
      dots.className = 'icon-btn lib-card-dots';
      dots.textContent = '⋯';
      dots.title = 'Actions';
      dots.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openCardActions(e);
      });
      acts.appendChild(cont);
      acts.appendChild(dots);
      body.appendChild(acts);
      card.appendChild(body);

      card.addEventListener('click', (ev) => {
        if (selectMode) {
          if (selected.has(e.id)) selected.delete(e.id);
          else selected.add(e.id);
          renderSelectBar();
          renderGrid();
          return;
        }
        const target = ev.target as HTMLElement;
        if (target.closest('button, select')) return;
        location.hash = sourcePageOf(e);
      });
      attachLongPress(card, () => enterSelectionFor(e.id));
      return card;
    }

    const badge = view.badges.unwatched ? badgeForEntry(e) : null;
    if (badge) {
      const bd = document.createElement('span');
      bd.className = 'ep-badge' + (badge.cls ? ` ${badge.cls}` : '');
      bd.textContent = badge.text;
      card.appendChild(bd);
    }

    const body = document.createElement('div');
    body.className = 'lib-body';

    const t = document.createElement('div');
    t.className = 'lib-card-title';
    t.textContent = libraryTitleOf(e);
    body.appendChild(t);

    if (view.badges.status) {
      const statusTag = createStatusMenu(e.status, (s) => {
        void window.sakuga
          .setLibraryStatus(e.sourceId, e.animeId, s)
          .then(() => load())
          .catch((err: Error) => setStatus(err.message));
      });
      statusTag.className += ' lib-status-tag';
      body.appendChild(statusTag);
    }
    if (view.badges.score && e.score != null) {
      const sc = document.createElement('span');
      sc.className = 'lib-score-chip';
      sc.innerHTML = `${STAR_SVG}<span>${e.score}</span>`;
      t.appendChild(sc);
    }

    const sub = document.createElement('div');
    sub.className = 'small lib-sub';
    sub.textContent =
      e.lastEpisodeNumber != null
        ? isManga
          ? whereWords(e)
          : `Ep ${e.lastEpisodeNumber} · ${fmtTime(e.lastPosition)}`
        : 'Not started';
    body.appendChild(sub);

    const bar = document.createElement('div');
    bar.className = 'lib-progress';
    const fill = document.createElement('div');
    fill.className = 'lib-progress-fill';
    fill.style.width =
      e.lastDuration > 0
        ? `${Math.min(100, (e.lastPosition / e.lastDuration) * 100).toFixed(1)}%`
        : '0%';
    bar.appendChild(fill);
    body.appendChild(bar);

    const actions = document.createElement('div');
    actions.className = 'lib-actions';

    const cont = buildPlayControl(e, 'glyph');
    const det = document.createElement('button');
    det.type = 'button';
    det.className = 'icon-btn';
    det.title = 'Details: score, notes, tags, dates';
    det.innerHTML = PENCIL_SVG;
    det.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openDetails(e);
    });

    const shelves = document.createElement('button');
    shelves.type = 'button';
    shelves.className = 'lib-bookshelf-btn';
    // icon + count badge, the words in the accessible name.
    shelves.innerHTML = SHELF_SVG;
    if (e.bookshelfIds.length > 0) {
      const badge = document.createElement('span');
      badge.className = 'lib-shelf-count';
      badge.textContent = String(e.bookshelfIds.length);
      shelves.appendChild(badge);
    }
    shelves.title = shelfA11yName(e);
    shelves.setAttribute('aria-label', shelfA11yName(e));
    shelves.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (isPhone()) {
        const items: { label: string; danger?: boolean; onClick: () => void }[] =
          bookshelves.map((b) => ({
            label: b.name + (e.bookshelfIds.includes(b.id) ? ' ✓' : ''),
            onClick: () => {
              const next = new Set(e.bookshelfIds);
              if (next.has(b.id)) next.delete(b.id);
              else next.add(b.id);
              setShelves(e, [...next].sort((a, b2) => a - b2));
            }
          }));
        if (bookshelves.length === 0) {
          items.push({ label: 'No bookshelves yet', onClick: () => {} });
        } else {
          items.push({
            label: 'No bookshelves',
            danger: e.bookshelfIds.length > 0,
            onClick: () => setShelves(e, [])
          });
        }
        showActionSheet('Bookshelves', items);
        return;
      }
      toggleFixedMenu(shelves, (): MenuEntry[] => {
        const list: MenuEntry[] = bookshelves.map((b) => ({
          label: b.name,
          current: e.bookshelfIds.includes(b.id),
          onPick: () => {
            const next = new Set(e.bookshelfIds);
            if (next.has(b.id)) next.delete(b.id);
            else next.add(b.id);
            setShelves(
              e,
              [...next].sort((a, b2) => a - b2)
            );
          }
        }));
        if (bookshelves.length === 0) {
          list.push({ label: 'No bookshelves yet', onPick: () => {} });
        } else {
          list.push({ separator: true });
          list.push({
            label: 'No bookshelves',
            danger: e.bookshelfIds.length > 0,
            onPick: () => setShelves(e, [])
          });
        }
        return list;
      });
    });
    const rm = document.createElement('button');
    rm.className = 'icon-btn';
    rm.textContent = '×';
    rm.title = 'Remove from library';
    rm.addEventListener('click', () => {
      void window.sakuga
        .removeLibrary(e.sourceId, e.animeId)
        .then(() => load())
        .catch((err: Error) => setStatus(err.message));
    });

    actions.appendChild(cont);
    actions.appendChild(det);
    actions.appendChild(shelves);
    actions.appendChild(rm);
    body.appendChild(actions);
    card.appendChild(body);

    card.addEventListener('click', (ev) => {
      if (selectMode) {
        if (selected.has(e.id)) selected.delete(e.id);
        else selected.add(e.id);
        renderSelectBar();
        renderGrid();
        return;
      }
      const target = ev.target as HTMLElement;
      if (target.closest('button, select')) return;
      location.hash = sourcePageOf(e);
    });
    if (isPhone()) attachLongPress(card, () => enterSelectionFor(e.id));
    return card;
  }

  // 2a/2b: the phone default view is grid/medium (libraryViewPhone); the
  // Filters & sort sheet can switch it to list (persisted).
  syncViewOptionControls();

  void load();
  return wrap;
}
