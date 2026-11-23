/**
 * Discover page: tabbed views of anime metadata — Schedule, Top,
 * Genres, Random.
 *
 * the panes are answered by AniList first and the official
 * MyAnimeList API second, in the main process (shared cache + rate limiter);
 * this view only renders. Each tab
 * pane owns its loading/empty/error states; when metadata is unavailable a
 * pane shows a plain "unavailable right now" message and nothing else
 * breaks. Clicking a discovered title runs a normal cross-source search.
 */
import { keepAsPlaceholder } from '../cover';
import type {
  DiscoverVia,
  GenreEntry,
  ScheduleEntry,
  TopAnimeEntry,
  TopKind
} from '../../shared/ipc';
import { requestSearch } from '../pending-search';
import { getMode, type MediaMode } from '../media-mode';

/** the media this Discover was opened for (the Anime / Manga switch). */
let discMedia: MediaMode = 'anime';

/** A pick opens its AniList title page (pick a chapter or episode, then a
 *  source); a row without an AniList id is asked for by name. */
function openPick(e: { anilistId?: number | null; title: string }): void {
  const id = Number(e.anilistId ?? 0);
  if (id > 0) location.hash = `#/title/${id}`;
  else requestSearch(e.title);
}

function topKinds(): { id: TopKind; label: string }[] {
  return discMedia === 'manga'
    ? [
        { id: 'popular', label: 'Most popular' },
        { id: 'airing', label: 'Publishing' },
        { id: 'upcoming', label: 'Coming soon' }
      ]
    : TOP_KINDS;
}

export type DiscoverTab = 'schedule' | 'top' | 'genres' | 'random';

export const DISCOVER_TABS: { id: DiscoverTab; label: string }[] = [
  { id: 'schedule', label: 'Schedule' },
  { id: 'top', label: 'Top' },
  { id: 'genres', label: 'Genres' },
  { id: 'random', label: 'Random' }
];

/**
 * Standard pane fallback: the app-wide "no data" message used when a
 * section's metadata is unavailable.
 */
/**
 * Provider-specific error text + a Retry button. `retry`
 * re-runs the section's own loader.
 */
export function setPaneUnavailable(
  pane: HTMLElement,
  message: string,
  retry: () => void
): void {
  pane.innerHTML = '';
  const el = document.createElement('p');
  el.className = 'disc-empty';
  el.setAttribute('role', 'status');
  el.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-ghost';
  btn.textContent = 'Retry';
  btn.addEventListener('click', () => retry());
  pane.appendChild(el);
  pane.appendChild(btn);
}

/** Plain "nothing here" note — not an error, no Retry. */
export function setPaneEmpty(pane: HTMLElement, text: string): void {
  pane.innerHTML = '';
  const el = document.createElement('p');
  el.className = 'disc-empty';
  el.setAttribute('role', 'status');
  el.textContent = text;
  pane.appendChild(el);
}

/** Small Retry button for inline (row/grid) error states. */
function makeRetryButton(retry: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-ghost';
  btn.textContent = 'Retry';
  btn.addEventListener('click', () => retry());
  return btn;
}

/** "3h ago" / "2d ago" for saved-data labels. */
function savedAgoLabel(ms: number): string {
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (min < 60) return `${Math.max(1, min)}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Small note shown when a pane is served from saved (stale) data. */
export function makeStaleNote(savedAt: number): HTMLElement {
  const el = document.createElement('p');
  el.className = 'disc-stale-note';
  el.setAttribute('role', 'status');
  el.textContent = `Showing saved data from ${savedAgoLabel(savedAt)}`;
  return el;
}

/** Small label showing which provider supplied the section. */
export function makeViaLabel(via: DiscoverVia): HTMLElement {
  const el = document.createElement('p');
  el.className = 'disc-via-label';
  el.setAttribute('role', 'status');
  el.textContent =
    via === 'mal' ? 'via MyAnimeList' : 'via AniList';
  return el;
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

const DAY_KEYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday'
] as const;

const DAY_DOW: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6
};

const DAY_LABEL: Record<string, string> = {
  monday: 'Mon',
  tuesday: 'Tue',
  wednesday: 'Wed',
  thursday: 'Thu',
  friday: 'Fri',
  saturday: 'Sat',
  sunday: 'Sun'
};

const STATUS_LABEL: Record<string, string> = {
  currently_airing: 'Airing',
  finished_airing: 'Finished',
  not_yet_aired: 'Upcoming',
  // AniList-served rows carry the normalized status keys.
  airing: 'Airing',
  finished: 'Finished',
  upcoming: 'Upcoming'
};

/** Next occurrence of the weekly airing strictly after `nowMs`. */
export function nextAirTime(
  e: ScheduleEntry,
  nowMs: number
): Date | null {
  const dow = DAY_DOW[e.day];
  if (dow === undefined) return null;
  const base = new Date(nowMs);
  for (let i = 0; i < 8; i++) {
    const cand = new Date(
      Date.UTC(
        base.getUTCFullYear(),
        base.getUTCMonth(),
        base.getUTCDate() + i,
        e.utcHour,
        e.utcMinute,
        0,
        0
      )
    );
    if (cand.getUTCDay() === dow && cand.getTime() > nowMs) return cand;
  }
  return null;
}

/** "2d 4h" / "4h" / "12m" countdown to the target. */
export function countdownLabel(target: Date, nowMs: number): string {
  const totalMin = Math.max(0, Math.floor((target.getTime() - nowMs) / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

function entrySubline(e: ScheduleEntry): string {
  const parts: string[] = [];
  const st = STATUS_LABEL[e.status];
  if (st) parts.push(st);
  if (
    e.episodesAired !== null &&
    e.episodesExpected !== null &&
    e.episodesExpected > 0
  )
    parts.push(`${e.episodesAired}/${e.episodesExpected} ep`);
  return parts.join(' · ');
}

interface ScheduleRow {
  entry: ScheduleEntry;
  cdEl: HTMLElement;
  timeEl: HTMLElement;
}

async function renderSchedulePane(
  pane: HTMLElement,
  disposed: { value: boolean },
  onTimer: (t: ReturnType<typeof setInterval>) => void
): Promise<void> {
  // Skeleton while loading.
  pane.innerHTML = '';
  const skel = document.createElement('div');
  skel.className = 'skeleton-grid';
  for (let i = 0; i < 6; i++) {
    const s = document.createElement('div');
    s.className = 'skeleton';
    const c = document.createElement('div');
    c.className = 'sk-cover';
    const t = document.createElement('div');
    t.className = 'sk-title';
    s.appendChild(c);
    s.appendChild(t);
    skel.appendChild(s);
  }
  pane.appendChild(skel);

  let scheduleError: string | null = null;
  const [res, lib] = await Promise.all([
    window.sakuga.discoverSchedule().catch((e: unknown) => {
      scheduleError =
        e instanceof Error ? e.message : typeof e === 'string' ? e : null;
      return null;
    }),
    window.sakuga.listLibrary(null).catch(() => null)
  ]);
  if (disposed.value) return;
  if (res === null) {
    setPaneUnavailable(
      pane,
      scheduleError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`,
      () => void renderSchedulePane(pane, disposed, onTimer)
    );
    return;
  }
  const schedules = res.entries;
  const inLibrary = new Set<number>();
  for (const e of lib ?? []) if (e.malId !== null) inLibrary.add(e.malId);

  pane.innerHTML = '';
  pane.appendChild(makeViaLabel(res.via));
  if (res.savedAt !== null) pane.appendChild(makeStaleNote(res.savedAt));
  const dayTabs = document.createElement('div');
  dayTabs.className = 'disc-day-tabs';
  const list = document.createElement('div');
  list.className = 'disc-schedule-list';
  pane.appendChild(dayTabs);
  pane.appendChild(list);

  const rows: ScheduleRow[] = [];
  const byDay = new Map<string, ScheduleEntry[]>();
  for (const e of schedules) {
    const arr = byDay.get(e.day) ?? [];
    arr.push(e);
    byDay.set(e.day, arr);
  }
  // Day order: today first, then the rest in forward week order.
  const todayDow = new Date().getDay();
  const rank = (day: string): number => {
    const d = DAY_DOW[day];
    if (d === undefined) return 99;
    return d === todayDow ? 0 : (d - todayDow + 7) % 7;
  };
  const days = [...byDay.keys()].sort((a, b) => {
    const r = rank(a) - rank(b);
    return r !== 0 ? r : DAY_DOW[a] - DAY_DOW[b];
  });

  function tick(): void {
    const now = Date.now();
    for (const row of rows) {
      const target = nextAirTime(row.entry, now);
      if (!target) continue;
      row.cdEl.textContent = `airs in ${countdownLabel(target, now)}`;
      row.timeEl.textContent = target.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit'
      });
    }
  }

  function buildRow(e: ScheduleEntry): HTMLElement {
    const row = document.createElement('div');
    row.className = 'disc-entry';
    if (e.cover) {
      const img = document.createElement('img');
      img.className = 'disc-cover';
      img.loading = 'lazy';
      img.alt = '';
      img.src = e.cover;
      img.addEventListener('error', () => img.remove());
      row.appendChild(img);
    }
    const main = document.createElement('div');
    main.className = 'disc-entry-main';
    const title = document.createElement('button');
    title.type = 'button';
    title.className = 'disc-entry-title';
    title.textContent = e.title;
    title.addEventListener('click', () => requestSearch(e.title));
    const sub = document.createElement('span');
    sub.className = 'disc-entry-sub';
    const text = entrySubline(e);
    if (text) sub.textContent = text;
    main.appendChild(title);
    if (text) main.appendChild(sub);
    row.appendChild(main);

    const when = document.createElement('div');
    when.className = 'disc-entry-when';
    const timeEl = document.createElement('span');
    timeEl.className = 'disc-entry-time';
    const cdEl = document.createElement('span');
    cdEl.className = 'disc-countdown';
    when.appendChild(timeEl);
    when.appendChild(cdEl);
    row.appendChild(when);

    // "In library" is matched on the MyAnimeList id today; matching AniList
    // rows to library rows comes with the id_space column in.
    if (e.malId !== null && inLibrary.has(e.malId)) {
      const badge = document.createElement('span');
      badge.className = 'disc-lib-badge';
      badge.textContent = 'In library';
      row.appendChild(badge);
    }
    rows.push({ entry: e, cdEl, timeEl });
    return row;
  }

  function showDay(day: string): void {
    for (const b of dayTabs.querySelectorAll<HTMLButtonElement>('.disc-day')) {
      b.classList.toggle('active', b.dataset.day === day);
    }
    list.innerHTML = '';
    rows.length = 0;
    const entries = (byDay.get(day) ?? []).slice().sort((a, b) => {
      const ta = a.utcHour * 60 + a.utcMinute;
      const tb = b.utcHour * 60 + b.utcMinute;
      return ta - tb;
    });
    if (entries.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'disc-empty';
      empty.textContent = 'Nothing airing this day.';
      list.appendChild(empty);
    } else {
      for (const e of entries) list.appendChild(buildRow(e));
    }
    tick();
  }

  for (const day of days) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'disc-day';
    if (DAY_DOW[day] === todayDow) btn.classList.add('today');
    btn.dataset.day = day;
    btn.textContent = DAY_LABEL[day] ?? day;
    btn.addEventListener('click', () => showDay(day));
    dayTabs.appendChild(btn);
  }

  if (days.length === 0) {
    setPaneEmpty(pane, 'Nothing airing right now.');
    return;
  }
  showDay(days[0]);

  onTimer(setInterval(tick, 60 * 1000));
}

// ---------------------------------------------------------------------------
// Top and popular
// ---------------------------------------------------------------------------

const TOP_KINDS: { id: TopKind; label: string }[] = [
  { id: 'popular', label: 'Most popular' },
  { id: 'airing', label: 'Airing' },
  { id: 'upcoming', label: 'Upcoming' }
];

function topMeta(e: TopAnimeEntry): string {
  const parts: string[] = [];
  if (e.ranked !== null) parts.push(`#${e.ranked}`);
  if (e.score !== null) parts.push(e.score.toFixed(1));
  return parts.join(' ');
}

function makeTopCard(e: TopAnimeEntry): HTMLButtonElement {
  const c = document.createElement('button');
  c.type = 'button';
  c.className = 'disc-card';
  if (e.cover) {
    const img = document.createElement('img');
    img.className = 'disc-card-cover';
    img.loading = 'lazy';
    img.alt = '';
    img.src = e.cover;
    img.addEventListener('error', () => img.remove());
    c.appendChild(img);
  }
  const body = document.createElement('div');
  body.className = 'disc-card-body';
  const title = document.createElement('span');
  title.className = 'disc-card-title';
  title.textContent = e.title;
  body.appendChild(title);
  const m = topMeta(e);
  if (m) {
    const meta = document.createElement('span');
    meta.className = 'disc-card-meta';
    meta.textContent = m;
    body.appendChild(meta);
  }
  c.appendChild(body);
  c.addEventListener('click', () => openPick(e));
  return c;
}

function makeCardSkeleton(): HTMLElement {
  const s = document.createElement('div');
  s.className = 'skeleton disc-card';
  const c = document.createElement('div');
  c.className = 'sk-cover';
  const t = document.createElement('div');
  t.className = 'sk-title';
  s.appendChild(c);
  s.appendChild(t);
  return s;
}

async function renderTopPane(
  pane: HTMLElement,
  disposed: { value: boolean }
): Promise<void> {
  pane.innerHTML = '';
  const outer = document.createElement('div');
  outer.className = 'disc-top';
  pane.appendChild(outer);

  const rowCache = new Map<
    TopKind,
    { entries: TopAnimeEntry[]; via: DiscoverVia; savedAt: number | null }
  >();

  async function showRows(): Promise<void> {
    outer.innerHTML = '';
    const rows = document.createElement('div');
    rows.className = 'disc-rows';
    outer.appendChild(rows);
    for (const kind of topKinds()) {
      const sec = document.createElement('div');
      sec.className = 'disc-row';
      const head = document.createElement('div');
      head.className = 'disc-row-head';
      const label = document.createElement('span');
      label.className = 'disc-top-title';
      label.textContent = kind.label;
      head.appendChild(label);
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'btn-ghost';
      more.textContent = 'Show more';
      // hidden (not faded) until the row has something to show more of.
      more.disabled = true;
      more.hidden = true;
      head.appendChild(more);
      const wrap = document.createElement('div');
      wrap.className = 'disc-row-cards';
      for (let i = 0; i < 5; i++) wrap.appendChild(makeCardSkeleton());
      sec.appendChild(head);
      sec.appendChild(wrap);
      rows.appendChild(sec);

      let cached = rowCache.get(kind.id);
      if (cached === undefined) {
        let rowError: string | null = null;
        const r = await window.sakuga
          .discoverTop(kind.id, 1)
          .catch((e: unknown) => {
            rowError =
              e instanceof Error ? e.message : typeof e === 'string' ? e : null;
            return null;
          });
        if (disposed.value) return;
        if (r === null) {
          wrap.innerHTML = '';
          const p = document.createElement('p');
          p.className = 'disc-empty';
          p.setAttribute('role', 'status');
          p.textContent =
            rowError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`;
          wrap.appendChild(p);
          wrap.appendChild(makeRetryButton(() => void showRows()));
          continue;
        }
        cached = { entries: r.entries, via: r.via, savedAt: r.savedAt };
        rowCache.set(kind.id, cached);
      }
      sec.appendChild(makeViaLabel(cached.via));
      if (cached.savedAt !== null) sec.appendChild(makeStaleNote(cached.savedAt));
      wrap.innerHTML = '';
      for (const e of cached.entries.slice(0, 5))
        wrap.appendChild(makeTopCard(e));
      if (cached.entries.length === 0) {
        const p = document.createElement('p');
        p.className = 'disc-empty';
        p.textContent = 'Nothing here right now.';
        wrap.appendChild(p);
      } else {
        more.disabled = false;
        more.hidden = false;
        more.addEventListener('click', () => void showGrid(kind.id, cached));
      }
    }
  }

  function showGrid(
    kind: TopKind,
    seed: { entries: TopAnimeEntry[]; via: DiscoverVia; savedAt: number | null }
  ): void {
    outer.innerHTML = '';
    const k = topKinds().find((x) => x.id === kind)!;
    const head = document.createElement('div');
    head.className = 'disc-top-head';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn-ghost';
    back.textContent = 'Back';
    back.addEventListener('click', () => void showRows());
    const t = document.createElement('span');
    t.className = 'disc-top-title';
    t.textContent = k.label;
    head.appendChild(back);
    head.appendChild(t);
    outer.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'disc-grid';
    outer.appendChild(grid);
    grid.appendChild(makeViaLabel(seed.via));
    if (seed.savedAt !== null) grid.appendChild(makeStaleNote(seed.savedAt));
    const moreWrap = document.createElement('div');
    moreWrap.className = 'disc-more-wrap';
    outer.appendChild(moreWrap);

    let page = 1;
    let done = false;
    let busy = false;
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn-ghost';
    loadBtn.textContent = 'Load more';
    loadBtn.addEventListener('click', () => void loadPage(page + 1));
    moreWrap.appendChild(loadBtn);

    if (seed.entries.length === 0) {
      const p = document.createElement('p');
      p.className = 'disc-empty';
      p.textContent = 'Nothing here right now.';
      grid.appendChild(p);
      done = true;
      loadBtn.hidden = true;
      return;
    }
    for (const e of seed.entries) grid.appendChild(makeTopCard(e));
    if (seed.entries.length < 25) {
      done = true;
      loadBtn.hidden = true;
    }

    async function loadPage(n: number): Promise<void> {
      if (busy || done) return;
      busy = true;
      loadBtn.disabled = true;
      const skels: HTMLElement[] = [];
      for (let i = 0; i < 10; i++) {
        const s = makeCardSkeleton();
        grid.appendChild(s);
        skels.push(s);
      }
      let pageError: string | null = null;
      const r = await window.sakuga.discoverTop(kind, n, discMedia).catch((e: unknown) => {
        pageError =
          e instanceof Error ? e.message : typeof e === 'string' ? e : null;
        return null;
      });
      if (disposed.value) return;
      for (const s of skels) s.remove();
      busy = false;
      if (r === null) {
        const p = document.createElement('p');
        p.className = 'disc-empty';
        p.setAttribute('role', 'status');
        p.textContent = pageError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`;
        grid.appendChild(p);
        loadBtn.textContent = 'Retry';
        loadBtn.disabled = false; // this is the retry now
        return;
      }
      loadBtn.textContent = 'Load more';
      if (grid.querySelector('.disc-via-label') === null)
        grid.appendChild(makeViaLabel(r.via));
      if (r.savedAt !== null && grid.querySelector('.disc-stale-note') === null)
        grid.appendChild(makeStaleNote(r.savedAt));
      for (const e of r.entries) grid.appendChild(makeTopCard(e));
      page = n;
      if (r.entries.length < 25) {
        done = true;
        loadBtn.hidden = true;
      } else {
        loadBtn.disabled = false;
      }
    }
  }

  void showRows();
}

// ---------------------------------------------------------------------------
// Genre browse
// ---------------------------------------------------------------------------

async function renderGenresPane(
  pane: HTMLElement,
  disposed: { value: boolean }
): Promise<void> {
  pane.innerHTML = '';
  const outer = document.createElement('div');
  outer.className = 'disc-genres';
  pane.appendChild(outer);

  // Skeleton chips while the genre list loads.
  const chips = document.createElement('div');
  chips.className = 'disc-genre-chips';
  for (let i = 0; i < 8; i++) {
    const s = document.createElement('div');
    s.className = 'skeleton disc-genre-chip';
    chips.appendChild(s);
  }
  outer.appendChild(chips);

  let genresError: string | null = null;
  const fetched = await window.sakuga.discoverGenres().catch((e: unknown) => {
    genresError =
      e instanceof Error ? e.message : typeof e === 'string' ? e : null;
    return null;
  });
  if (disposed.value) return;
  if (fetched === null) {
    setPaneUnavailable(
      pane,
      genresError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`,
      () => void renderGenresPane(pane, disposed)
    );
    return;
  }
  const genresSavedAt = fetched.savedAt;
  const genresVia = fetched.via;
  const genres: GenreEntry[] = fetched.entries;

  function showChips(): void {
    outer.innerHTML = '';
    outer.appendChild(makeViaLabel(genresVia));
    if (genresSavedAt !== null) outer.appendChild(makeStaleNote(genresSavedAt));
    const wrap = document.createElement('div');
    wrap.className = 'disc-genre-chips';
    for (const g of genres) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'disc-genre-chip';
      const name = document.createElement('span');
      name.className = 'disc-genre-name';
      name.textContent = g.name;
      b.appendChild(name);
      // AniList genres have no per-genre totals, so the count is printed only
      // when the MyAnimeList API answered this list ('s mirror never
      // gave a trustworthy number either).
      if (g.count !== null) {
        const count = document.createElement('span');
        count.className = 'disc-genre-count';
        count.textContent = String(g.count);
        b.appendChild(count);
      }
      b.addEventListener('click', () => showGenre(g.name));
      wrap.appendChild(b);
    }
    outer.appendChild(wrap);
  }

  // Genre identity is the name: AniList genres have no numeric ids.
  function showGenre(name: string): void {
    outer.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'disc-top-head';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn-ghost';
    back.textContent = 'Back';
    back.addEventListener('click', showChips);
    const t = document.createElement('span');
    t.className = 'disc-top-title';
    t.textContent = name;
    head.appendChild(back);
    head.appendChild(t);
    outer.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'disc-grid';
    outer.appendChild(grid);
    const moreWrap = document.createElement('div');
    moreWrap.className = 'disc-more-wrap';
    outer.appendChild(moreWrap);

    let page = 1;
    let done = false;
    let busy = false;
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn-ghost';
    loadBtn.textContent = 'Load more';
    loadBtn.addEventListener('click', () => void loadPage(page + 1));
    moreWrap.appendChild(loadBtn);

    makeGridSkeletons(grid, 10);

    async function loadPage(n: number): Promise<void> {
      if (busy || done) return;
      busy = true;
      loadBtn.disabled = true;
      const skels = makeGridSkeletons(grid, 10);
      let pageError: string | null = null;
      const r = await window.sakuga
        .discoverGenreAnime(name, n, discMedia)
        .catch((e: unknown) => {
          pageError =
            e instanceof Error ? e.message : typeof e === 'string' ? e : null;
          return null;
        });
      if (disposed.value) return;
      for (const s of skels) s.remove();
      busy = false;
      if (r === null) {
        const p = document.createElement('p');
        p.className = 'disc-empty';
        p.setAttribute('role', 'status');
        p.textContent = pageError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`;
        grid.appendChild(p);
        loadBtn.textContent = 'Retry';
        loadBtn.disabled = false; // this is the retry now
        return;
      }
      loadBtn.textContent = 'Load more';
      if (n === 1) grid.innerHTML = '';
      if (n === 1) grid.appendChild(makeViaLabel(r.via));
      if (r.savedAt !== null) grid.appendChild(makeStaleNote(r.savedAt));
      if (r.entries.length === 0) {
        const p = document.createElement('p');
        p.className = 'disc-empty';
        p.textContent = 'Nothing here right now.';
        grid.appendChild(p);
      } else {
        for (const e of r.entries) grid.appendChild(makeTopCard(e));
      }
      page = n;
      if (r.entries.length < 25) {
        done = true;
        loadBtn.hidden = true;
      } else {
        loadBtn.disabled = false;
      }
    }

    void loadPage(1);
  }

  showChips();
}

function makeGridSkeletons(
  host: HTMLElement,
  count: number
): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let i = 0; i < count; i++) {
    const s = makeCardSkeleton();
    host.appendChild(s);
    out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Random anime
// ---------------------------------------------------------------------------

const RANDOM_STATUSES: { id: string; label: string }[] = [
  { id: 'airing', label: 'Airing' },
  { id: 'finished', label: 'Finished' },
  { id: 'upcoming', label: 'Upcoming' }
];

async function renderRandomPane(
  pane: HTMLElement,
  disposed: { value: boolean }
): Promise<void> {
  pane.innerHTML = '';
  const outer = document.createElement('div');
  outer.className = 'disc-random';
  pane.appendChild(outer);

  const filters = document.createElement('div');
  filters.className = 'disc-random-filters';
  outer.appendChild(filters);

  const genreSel = document.createElement('select');
  genreSel.className = 'disc-random-select';
  genreSel.setAttribute('aria-label', 'Genre');
  const gAll = document.createElement('option');
  gAll.value = '';
  gAll.textContent = 'All genres';
  genreSel.appendChild(gAll);
  filters.appendChild(genreSel);

  const statusSel = document.createElement('select');
  statusSel.className = 'disc-random-select';
  statusSel.setAttribute('aria-label', 'Status');
  const sAll = document.createElement('option');
  sAll.value = '';
  sAll.textContent = 'Any status';
  statusSel.appendChild(sAll);
  for (const s of RANDOM_STATUSES) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent =
      discMedia === 'manga'
        ? ({ airing: 'Publishing', finished: 'Finished', upcoming: 'Coming soon' } as Record<string, string>)[s.id] ?? s.label
        : s.label;
    statusSel.appendChild(o);
  }
  filters.appendChild(statusSel);

  const rollBtn = document.createElement('button');
  rollBtn.type = 'button';
  rollBtn.className = 'btn-primary';
  rollBtn.textContent = discMedia === 'manga' ? 'Random manga' : 'Random anime';
  filters.appendChild(rollBtn);

  const result = document.createElement('div');
  result.className = 'disc-random-result';
  const hint = document.createElement('p');
  hint.className = 'disc-empty';
  hint.textContent = 'Pick filters (optional) and roll the dice.';
  result.appendChild(hint);
  outer.appendChild(result);

  let busy = false;

  rollBtn.addEventListener('click', () => void roll());

  async function roll(): Promise<void> {
    if (busy) return;
    busy = true;
    rollBtn.disabled = true;
    result.innerHTML = '';
    const sk = document.createElement('div');
    sk.className = 'skeleton disc-random-card-sk';
    result.appendChild(sk);
    const g = genreSel.value === '' ? null : genreSel.value;
    const s = statusSel.value === '' ? null : statusSel.value;
    let rollError: string | null = null;
    const entry = await window.sakuga.discoverRandom(g, s, discMedia).catch((e: unknown) => {
      rollError =
        e instanceof Error ? e.message : typeof e === 'string' ? e : null;
      return null;
    });
    if (disposed.value) return;
    busy = false;
    rollBtn.disabled = false;
    result.innerHTML = '';
    if (entry === null) {
      const p = document.createElement('p');
      p.className = 'disc-empty';
      p.setAttribute('role', 'status');
      p.textContent = rollError ?? `${discMedia === 'manga' ? 'Manga' : 'Anime'} data is unavailable right now.`;
      result.appendChild(p);
      result.appendChild(makeRetryButton(() => void roll()));
      return;
    }
    const card = document.createElement('div');
    card.className = 'disc-random-card';
    const img = document.createElement('img');
    img.className = 'disc-random-cover';
    img.alt = '';
    img.loading = 'lazy';
    img.src = entry.cover;
    img.onerror = () => keepAsPlaceholder(img);
    card.appendChild(img);
    const main = document.createElement('div');
    main.className = 'disc-random-main';
    const title = document.createElement('div');
    title.className = 'disc-random-title';
    title.textContent = entry.title;
    main.appendChild(title);
    const bits: string[] = [];
    if (entry.status) bits.push(entry.status);
    if (entry.episodes !== null && discMedia === 'anime') bits.push(`${entry.episodes} eps`);
    if (entry.score !== null) bits.push(`Score ${entry.score.toFixed(1)}`);
    if (bits.length > 0) {
      const meta = document.createElement('div');
      meta.className = 'disc-random-meta';
      meta.textContent = bits.join(' · ');
      main.appendChild(meta);
    }
    const find = document.createElement('button');
    find.type = 'button';
    find.className = 'btn-primary';
    find.textContent = Number(entry.anilistId ?? 0) > 0 ? 'Open' : 'Find sources';
    find.addEventListener('click', () => openPick(entry));
    main.appendChild(find);
    card.appendChild(main);
    result.appendChild(card);
  }

  // Genre list for the optional filter; hidden when unavailable.
  const genres = await window.sakuga.discoverGenres().catch(() => null);
  if (disposed.value) return;
  if (genres) {
    for (const g of genres.entries) {
      const o = document.createElement('option');
      o.value = g.name;
      o.textContent = g.name;
      genreSel.appendChild(o);
    }
  } else {
    genreSel.remove();
  }
}

// ---------------------------------------------------------------------------
// Page scaffold
// ---------------------------------------------------------------------------

export function discoverView(root: HTMLElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'disc-page';
  root.appendChild(wrap);
  // the same Discover for manga; the Schedule (airing times) is anime's.
  discMedia = getMode();
  wrap.dataset.media = discMedia;
  const TABS = DISCOVER_TABS.filter((t) => discMedia === 'anime' || t.id !== 'schedule');

  // every top-level page carries its own heading (the desktop top bar
  // marks the page in the timeline; the phone hides .lib-head and shows its
  // app bar title instead).
  const head = document.createElement('div');
  head.className = 'lib-head';
  const h = document.createElement('h1');
  h.className = 'lib-title';
  h.textContent = 'Discover';
  head.appendChild(h);
  wrap.appendChild(head);

  const tabs = document.createElement('div');
  tabs.className = 'disc-tabs';
  tabs.setAttribute('role', 'tablist');
  wrap.appendChild(tabs);

  const panes = new Map<DiscoverTab, HTMLElement>();
  for (const tab of TABS) {
    const pane = document.createElement('div');
    pane.className = 'disc-pane';
    pane.setAttribute('role', 'tabpanel');
    pane.hidden = true;
    panes.set(tab.id, pane);
    wrap.appendChild(pane);
  }

  const tabBtns = new Map<DiscoverTab, HTMLButtonElement>();
  for (const tab of TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'disc-tab';
    btn.setAttribute('role', 'tab');
    btn.textContent = tab.label;
    tabs.appendChild(btn);
    tabBtns.set(tab.id, btn);
  }

  const rendered = new Set<DiscoverTab>();
  const disposed = { value: false };
  let timer: ReturnType<typeof setInterval> | null = null;

  function selectTab(id: DiscoverTab): void {
    for (const tab of TABS) {
      const on = tab.id === id;
      const btn = tabBtns.get(tab.id)!;
      const pane = panes.get(tab.id)!;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      pane.hidden = !on;
      if (on && !rendered.has(tab.id)) {
        rendered.add(tab.id);
        if (tab.id === 'schedule') {
          void renderSchedulePane(pane, disposed, (t) => {
            if (timer) clearInterval(timer);
            timer = t;
          });
        } else if (tab.id === 'top') {
          void renderTopPane(pane, disposed);
        } else if (tab.id === 'genres') {
          void renderGenresPane(pane, disposed);
        } else {
          void renderRandomPane(pane, disposed);
        }
      }
    }
  }

  for (const tab of TABS) {
    tabBtns.get(tab.id)!.addEventListener('click', () => selectTab(tab.id));
  }

  selectTab(discMedia === 'manga' ? 'top' : 'schedule');

  wrap.destroy = () => {
    disposed.value = true;
    if (timer) clearInterval(timer);
    timer = null;
  };

  return wrap;
}
