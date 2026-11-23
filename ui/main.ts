/**
 * Renderer bootstrap: builds the sidebar navigation and routes hash
 * paths to views.
 *
 * Routes:
 *   #/browse                              static
 *   #/library                             static
 *   #/discover                            static
 *   #/settings                            static
 *   #/detail/<sourceId>/<animeId>        detail page
 *   #/play/<sourceId>/<animeId>/<episodeId>[/<serverId>]  player
 *   #/diagnostics                        diagnostics (Settings > Diagnostics)
 */
import { flashMessage } from './toast';
import { getMode, modeSwitch, onModeChange } from './media-mode';
import { mangaDetailView } from './manga/detail';
import { readerView } from './manga/reader';
import './theme.css';
import './app.css';
import { scheduleAccentIcons } from './accent-icons';
import { browseView } from './views/browse';
import { libraryView } from './views/library';
import { discoverView } from './views/discover';
import { exportView } from './views/export';
import {
  settingsView,
  settingsControlIndex
} from './views/settings';
import { sectionIdOf, SETTINGS_SECTIONS } from '../shared/settings-sections';
import { extensionsView } from './views/extensions';
import { downloadsView } from './views/downloads';
import { detailView } from './views/detail';
import { titleView } from './views/title';
import { playerView } from './views/player';
import { helpView } from './views/help';
import { diagnosticsView } from './views/diagnostics';
import { refreshSourceNames } from './sources';
import {
  navInit,
  navObserve,
  canGoBack,
  canGoForward,
  restoredHash
} from '../shared/nav';
import type { View } from './views/types';
import { nextViewScope } from './lifecycle';
import { placePlayhead, trackPlayhead } from './playhead';
import { forgetAfter, recalledScroll, rememberScroll, restoreScroll } from './scroll-memory';
import { initCommandPalette, type PaletteAction } from './palette';
import { isPhone } from './mobile';
import { focusBrowseSearch } from './mobile-ui';
import { requestSearch } from './pending-search';
import { initOfflineBanner } from './offline-banner';
import type { TrayContinueInfo } from '../shared/ipc';
import { installRendererLogCapture } from './errors';
import { applyThemeMode, watchSystemTheme } from './theme-mode';
import type { SettingsData } from '../shared/ipc';
import { FixedWindowRateLimiter } from '../shared/rate-limit';
import { parseHashRoute, settingsHash, type AppRoute } from '../shared/routes';
import { installTopbarFit } from './topbar-fit';
import { watchForUpdates } from './update-panel';

const rendererLogLimiter = new FixedWindowRateLimiter(50);
installRendererLogCapture({
  log: (level, component, message, fields) => {
    if (rendererLogLimiter.take()) window.sakuga.log(level, component, message, fields);
  }
});

const navRoot = document.getElementById('nav')!;
const contentRoot = document.getElementById('content')!;
const titleEl = document.getElementById('page-title')!;
const footerEl = document.getElementById('sidebar-footer')!;
installTopbarFit(document.getElementById('topbar')!);
watchForUpdates();

let current: View | null = null;

const NAV: { id: string; label: string; icon: string }[] = [
  { id: 'browse', label: 'Browse', icon: iconSearch() },
  { id: 'library', label: 'Library', icon: iconLibrary() },
  { id: 'discover', label: 'Discover', icon: iconDiscover() },
  { id: 'downloads', label: 'Downloads', icon: iconDownloads() },
  { id: 'export', label: 'Export', icon: iconExport() },
  { id: 'extensions', label: 'Sources', icon: iconExtensions() },
  { id: 'settings', label: 'Settings', icon: iconSettings() }
];

function iconSearch(): string {
  return svg(
    '<circle cx="11" cy="11" r="7"></circle><path d="m21 21-4.35-4.35"></path>'
  );
}
function iconLibrary(): string {
  return svg('<rect x="3" y="3" width="7" height="18" rx="1"></rect><rect x="14" y="3" width="7" height="18" rx="1"></rect>');
}
function iconDiscover(): string {
  return svg(
    '<circle cx="12" cy="12" r="9"></circle><path d="m15.8 8.2-2.1 5.5-5.5 2.1 2.1-5.5z"></path>'
  );
}
function iconExport(): string {
  // Original: the share/upload tray - an open tray with an arrow leaving it.
  // A page that writes data out of this app, not a site's letters.
  return svg(
    '<path d="M5 15v4h14v-4"></path>' +
    '<path d="M12 3v11"></path>' +
    '<path d="M8.2 6.6 12 3 15.8 6.6"></path>'
  );
}
function iconDownloads(): string {
  // a tray with an arrow coming in (the Export glyph's opposite)
  return svg('<path d="M5 15v4h14v-4"></path><path d="M12 3v11"></path><path d="M8.2 10.4 12 14l3.8-3.6"></path>');
}
function iconExtensions(): string {
  // Original: an IC-module glyph (chip body with pins on four sides).
  return svg(
    '<rect x="6" y="6" width="12" height="12" rx="2"></rect>' +
    '<path d="M9 3v3"></path><path d="M12 3v3"></path><path d="M15 3v3"></path>' +
    '<path d="M9 18v3"></path><path d="M12 18v3"></path><path d="M15 18v3"></path>' +
    '<path d="M3 9h3"></path><path d="M3 12h3"></path><path d="M3 15h3"></path>' +
    '<path d="M18 9h3"></path><path d="M18 12h3"></path><path d="M18 15h3"></path>'
  );
}

function iconSettings(): string {
  return svg(
    '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06-.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'
  );
}

function svg(inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

const VIEWS: Record<string, View> = {
  browse: { title: 'Browse', render: browseView },
  // a manga's page and the reader (manga mode's detail/play).
  manga: { title: 'Manga', render: mangaDetailView },
  read: { title: 'Reader', render: readerView },
  // a title page is part of the Browse flow exactly as detail/
  // play are, so the nav entry that stays lit is Browse.
  title: { title: 'Title', render: titleView },
  library: { title: 'Library', render: libraryView },
  discover: { title: 'Discover', render: discoverView },
  // the page renamed from MyAnimeList - it writes library
  // data out (a file for one list, an API for another). `#/mal` still
  // resolves here (shared/routes-moved.ts).
  export: { title: 'Export', render: exportView },
  downloads: { title: 'Downloads', render: downloadsView },
  extensions: { title: 'Sources', render: extensionsView },
  settings: { title: 'Settings', render: settingsView },
  help: { title: 'Help', render: helpView },
  diagnostics: { title: 'Diagnostics', render: diagnosticsView },
  detail: { title: 'Details', render: detailView },
  play: { title: 'Player', render: playerView }
};

type Route = AppRoute;

function parseRoute(): Route {
  return parseHashRoute(location.hash, Object.keys(VIEWS));
}

function show(route: Route): void {
  const view = VIEWS[route.id];
  if (!view) return;
  if (current) current.destroy?.();
  // every listener the old view registered through its scope goes
  // away here, and the new view gets a fresh scope.
  nextViewScope();
  contentRoot.innerHTML = '';
  const el = view.render(contentRoot, route.params);
  current = { title: view.title, render: view.render, destroy: el?.destroy };
  titleEl.textContent = view.title;
  document.body.dataset.route = route.id;
  // Detail/player are part of the browse flow; Help lives under Settings.
  const active =
    route.id === 'detail' || route.id === 'play' || route.id === 'title' || route.id === 'manga' || route.id === 'read'
      ? 'browse'
      : route.id === 'help' || route.id === 'diagnostics'
        ? 'settings'
        : route.id;
  for (const item of navRoot.querySelectorAll<HTMLButtonElement>('.nav-item')) {
    item.classList.toggle('active', item.dataset.view === active);
    if (item.dataset.view === active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  placePlayhead(navRoot);
  document.title = view.title === 'Browse' ? 'Sakuga' : `${view.title} · Sakuga`;
  // route transition: the new view rises in (CSS, transform/opacity
  // only; nothing under Reduce motion). The class is removed when done so a
  // later re-render can play it again.
  const viewRoot = contentRoot.firstElementChild as HTMLElement | null;
  if (viewRoot) {
    viewRoot.classList.add('view-enter');
    viewRoot.addEventListener('animationend', () => viewRoot.classList.remove('view-enter'), { once: true });
  }
}

// ---- Navigation: back/forward + restore last page ----
const backBtn = document.getElementById('nav-back') as HTMLButtonElement | null;
const fwdBtn = document.getElementById('nav-forward') as HTMLButtonElement | null;
const LAST_PAGE_KEY = 'sakuga.last-page';

/** Sidebar navigation: go through the hash so history entries are kept. */
function navigate(id: string): void {
  const hash = `#/${id}`;
  if (location.hash !== hash) location.hash = hash;
}

let nav = navInit(location.hash || '#/browse');

function updateArrows(): void {
  if (backBtn) backBtn.disabled = !canGoBack(nav);
  if (fwdBtn) fwdBtn.disabled = !canGoForward(nav);
}

function persistLastPage(hash: string): void {
  try {
    localStorage.setItem(LAST_PAGE_KEY, hash);
  } catch {
    /* storage unavailable */
  }
}

const playheadEl = navRoot.querySelector('.tl-playhead');
for (const item of NAV) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-item';
  btn.dataset.view = item.id;
  btn.innerHTML = item.icon + `<span>${item.label}</span>`;
  // narrow windows show inactive pages as icons: the name stays available
  btn.title = item.label;
  btn.setAttribute('aria-label', item.label);
  btn.addEventListener('click', () => navigate(item.id));
  navRoot.insertBefore(btn, playheadEl);
}
trackPlayhead(navRoot);

// a small count on Sources when extension updates are waiting (computer only)
if ((window as unknown as { sakugaRemote?: boolean }).sakugaRemote !== true) {
  const srcBtn = navRoot.querySelector<HTMLButtonElement>('.nav-item[data-view="extensions"]');
  const badge = document.createElement('span');
  badge.className = 'nav-badge';
  badge.hidden = true;
  srcBtn?.appendChild(badge);
  const refresh = (): void => {
    void window.sakuga
      .reposState()
      .then((st) => {
        const n = st.rows.filter((r) => r.update && !r.needsApp).length;
        badge.hidden = n === 0;
        badge.textContent = String(n);
        if (srcBtn) srcBtn.title = n ? `Sources (${n} update${n === 1 ? '' : 's'})` : 'Sources';
      })
      .catch(() => {});
  };
  window.sakuga.onReposChanged(refresh);
  refresh();
}

// a small count on Downloads while episodes / chapters are downloading
{
  const dlBtn = navRoot.querySelector<HTMLButtonElement>('.nav-item[data-view="downloads"]');
  const badge = document.createElement('span');
  badge.className = 'nav-badge';
  badge.hidden = true;
  dlBtn?.appendChild(badge);
  let busy = false;
  const refresh = (): void => {
    if (busy) return;
    busy = true;
    void window.sakuga
      .downloadsList(null)
      .then((s) => {
        const n = s.jobs.filter((j) => j.state === 'queued' || j.state === 'downloading').length;
        badge.hidden = n === 0;
        badge.textContent = String(n);
        if (dlBtn) dlBtn.title = n ? `Downloads (${n} downloading)` : 'Downloads';
      })
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  };
  let t: ReturnType<typeof setTimeout> | null = null;
  window.sakuga.onDownloadsChanged(() => {
    if (t) return;
    t = setTimeout(() => {
      t = null;
      refresh();
    }, 1000);
  });
  refresh();
}

// ---- the Anime / Manga switch, next to the back/forward arrows ----
document.body.dataset.mode = getMode();
const modeHost = (fwdBtn?.parentElement ?? null) as HTMLElement | null;
const switchEl = modeSwitch();
if (modeHost && fwdBtn) fwdBtn.insertAdjacentElement('afterend', switchEl);
else document.querySelector('.topbar, header')?.appendChild(switchEl);
// phone: before the search button (whichever of the two scripts runs first)
document.getElementById('phone-search')?.before(switchEl);
const syncQuickPlaceholder = (): void => {
  if (quickInputEl) quickInputEl.placeholder = getMode() === 'manga' ? 'Search manga' : 'Search anime';
};
const quickInputEl = document.getElementById('quick-search-input') as HTMLInputElement | null;
syncQuickPlaceholder();
onModeChange(() => {
  syncQuickPlaceholder();
  const id = parseRoute().id;
  // Pages with a manga twin re-render in place; an anime-only or manga-only
  // page (a title, the player, a manga page, the reader) goes to Browse.
  if (id === 'browse' || id === 'library' || id === 'discover' || id === 'export') show(parseRoute());
  else location.hash = '#/browse';
});

// ---- Quick search: the top bar's search field runs a Browse
// search through the same hand-off the command palette uses. '/' focuses it.
const quickForm = document.getElementById('quick-search') as HTMLFormElement | null;
const quickInput = document.getElementById('quick-search-input') as HTMLInputElement | null;
quickForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = quickInput?.value.trim() ?? '';
  if (!q) return;
  // Browse searches whatever the Anime / Manga switch shows.
  requestSearch(q);
  if ((location.hash || '#/browse') === '#/browse') {
    // Browse is already mounted: re-render it so it picks the request up.
    show(parseRoute());
  } else {
    location.hash = '#/browse';
  }
  quickInput?.blur();
});
window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (!quickInput || quickInput.offsetParent === null) return;
  e.preventDefault();
  quickInput.focus();
  quickInput.select();
});

/** The element that scrolls the page: the content pane on desktop, the
 *  document on the phone (mobile.css lets the body scroll). */
function pageScroller(): HTMLElement {
  const oy = getComputedStyle(contentRoot).overflowY;
  if (oy === 'auto' || oy === 'scroll') return contentRoot;
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

window.addEventListener('hashchange', () => {
  const hash = location.hash || '#/browse';
  // remember where this page was scrolled before leaving it.
  const before = nav;
  rememberScroll(before.pos, pageScroller().scrollTop);
  if (hash !== nav.visited[nav.pos]) nav = navObserve(nav, hash);
  // navObserve keeps the same stack for a Back/Forward move and builds a new
  // one for a fresh navigation — that is the difference that matters here.
  const backOrForward = nav.visited === before.visited && nav.pos !== before.pos;
  persistLastPage(hash);
  show(parseRoute());
  updateArrows();
  const scroller = pageScroller();
  const saved = backOrForward ? recalledScroll(nav.pos) : null;
  if (!backOrForward) forgetAfter(nav.pos - 1);
  if (saved !== null) restoreScroll(scroller, saved);
  else scroller.scrollTop = 0;
});

function goBack(): void {
  if (canGoBack(nav)) history.back();
}

function goForward(): void {
  if (canGoForward(nav)) history.forward();
}

if (backBtn) backBtn.addEventListener('click', goBack);
if (fwdBtn) fwdBtn.addEventListener('click', goForward);
// Alt+Left / Alt+Right (the design's keyboard back/forward).
window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (!e.altKey) return;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    goBack();
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    goForward();
  }
});

// ---- Command palette: Ctrl+K / Cmd+K ----
interface PaletteAnime {
  sourceId: string;
  animeId: string;
  title: string;
}
let libraryCache: { at: number; entries: PaletteAnime[] } | null = null;

/**
 * settings jumps are `#/settings/<id>` deep links. When Settings is
 * already open the mounted view is reused and the request goes through as an
 * event - re-rendering would throw away the scroll position and the spy.
 */
function goSettingsSection(titleOrId: string, query?: string): void {
  const id = /^[a-z0-9-]+$/.test(titleOrId) ? titleOrId : sectionIdOf(titleOrId);
  const hash = settingsHash(id, query);
  if (location.hash === hash) {
    window.dispatchEvent(
      new CustomEvent('sakuga:settings-jump', {
        detail:
          query !== undefined ? { q: query.toLowerCase() } : { section: id }
      })
    );
    return;
  }
  location.hash = hash;
}

// Section clicks inside Settings keep the URL (and the restore-last-page
// record) in step without adding one history entry per section.
window.addEventListener('sakuga:settings-section', (ev) => {
  const id = (ev as CustomEvent<string>).detail;
  if (!id) return;
  const hash = settingsHash(id);
  if (location.hash === hash) return;
  try {
    history.replaceState(null, '', hash);
  } catch {
    return;
  }
  persistLastPage(hash);
});

// Reuses the cross-view search handoff: Browse picks the query up
// on mount and runs it like a typed search.
function searchAnime(query: string): void {
  requestSearch(query);
}

const palette = initCommandPalette(async (query: string): Promise<
  PaletteAction[]
> => {
  const q = query.trim();
  const acts: PaletteAction[] = [];
  for (const item of NAV) {
    acts.push({
      id: `page-${item.id}`,
      label: `Go to ${item.label}`,
      hint: 'Page',
      run: () => navigate(item.id)
    });
  }
  acts.push({
    id: 'page-help',
    label: 'Go to Help',
    hint: 'Page',
    run: () => navigate('help')
  });
  acts.push({
    id: 'page-diagnostics',
    label: 'Go to Diagnostics',
    hint: 'Page',
    run: () => navigate('diagnostics')
  });
  for (const t of SETTINGS_SECTIONS) {
    acts.push({
      id: `settings-${sectionIdOf(t)}`,
      label: `Settings: ${t}`,
      hint: 'Settings section',
      run: () => goSettingsSection(sectionIdOf(t))
    });
  }
  // every labelled control is reachable from the palette, and a
  // control match never dead-ends - it jumps to the control and highlights it.
  let controlHit = false;
  for (const c of settingsControlIndex()) {
    if (q === '') break;
    if (!`${c.title} ${c.hint}`.toLowerCase().includes(q.toLowerCase())) continue;
    controlHit = true;
    acts.push({
      id: `control-${c.sectionId}-${c.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      label: c.title,
      hint: `Settings · ${c.sectionId.replace(/-/g, ' ')}`,
      run: () => goSettingsSection(c.sectionId, c.title)
    });
  }
  // Controls are indexed as Settings renders. Before it has ever been opened
  // (or when nothing matches) a query still gets a way in: the page opens and
  // runs the search itself.
  if (q !== '' && !controlHit) {
    acts.push({
      id: 'settings-search',
      label: `Search “${q}” in Settings`,
      hint: 'Settings',
      run: () => goSettingsSection('', q)
    });
  }
  if (q !== '') {
    let entries = libraryCache;
    if (!entries || Date.now() - entries.at > 60_000) {
      try {
        const lib = await window.sakuga.listLibrary(null);
        entries = {
          at: Date.now(),
          entries: lib.map((l) => ({
            sourceId: l.sourceId,
            animeId: l.animeId,
            title: l.title
          }))
        };
        libraryCache = entries;
      } catch (e) {
        window.sakuga.log('warn', 'ui', 'palette: library list failed', {
          error: e instanceof Error ? e.message : String(e)
        });
        entries = libraryCache ?? { at: Date.now(), entries: [] };
      }
    }
    for (const l of entries.entries) {
      acts.push({
        id: `anime-${l.sourceId}-${l.animeId}`,
        label: l.title,
        hint: 'Library → details',
        run: () => {
          location.hash = `#/detail/${encodeURIComponent(l.sourceId)}/${encodeURIComponent(l.animeId)}`;
        }
      });
    }
  }
  if (q !== '') {
    acts.push({
      id: 'search',
      label: `Search anime for "${q}"`,
      hint: 'Browse',
      run: () => searchAnime(q)
    });
  }
  return acts;
});

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    // On the phone the palette is replaced by the header search icon.
    if (isPhone()) focusBrowseSearch();
    else palette.toggle();
  }
});

// Offline banner.
initOfflineBanner();

// Steps 3c/3d: window + tray icons follow the accent. Boot accent here;
// the Settings page re-schedules on every change.
if (window.sakuga.bootTheme !== null) {
  scheduleAccentIcons(window.sakuga.bootTheme.accent);
  applyThemeMode(window.sakuga.bootTheme.themeMode);
  watchSystemTheme(window.sakuga.bootTheme.themeMode);
} else {
  // Browser/remote shell: no synchronous boot channel, and Settings is
  // desktop-only there. Read the saved mode once (settings:get is allowed
  // remotely) so a phone browser shows the theme the desktop chose. A brief
  // dark first paint is possible; the desktop app never flashes.
  void window.sakuga
    .getSettings()
    .then((s: SettingsData) => {
      applyThemeMode(s.themeMode);
      watchSystemTheme(s.themeMode);
    })
    .catch(() => {
      /* keep the dark default */
    });
}

// Tray "Continue watching": main already showed the window;
// land on the saved episode, or the detail page when there is none.
window.sakuga.onTrayContinue((info: TrayContinueInfo) => {
  location.hash = info.lastEpisodeId
    ? `#/play/${encodeURIComponent(info.lastSourceId ?? info.sourceId)}/` +
      `${encodeURIComponent(info.lastAnimeId ?? info.animeId)}/` +
      `${encodeURIComponent(info.lastEpisodeId)}`
    : `#/detail/${encodeURIComponent(info.sourceId)}/${encodeURIComponent(info.animeId)}`;
});

// New-episode notification: clicking the OS notification
// opens the detail page for that anime.
window.sakuga.onEpisodeNotification((info) => {
  location.hash = `#/detail/${encodeURIComponent(info.sourceId)}/${encodeURIComponent(info.animeId)}`;
});

// no source installed (first launch, or an update from a version that
// shipped them): offer the official repository's
setTimeout(() => {
  void import('./get-sources-dialog').then((m) => m.maybeOfferSources());
}, 1500);

// a paired phone opened an episode here ("Play on computer")
window.sakuga.onPlayerOpen?.((p) => {
  if (typeof p?.route !== 'string' || !p.route.startsWith('#/play/')) return;
  location.hash = p.route;
  if (p.from === 'phone') flashMessage('Opened from your phone.');
});

// Restore last page on launch: the setting defaults on; a saved
// player page reopens as Browse. Runs before the first render so there is
// no flash of the default page.
void (async () => {
  let restore = true;
  try {
    const s = await window.sakuga.getSettings();
    restore = s.restoreLastPage !== false;
  } catch {
    /* default: restore */
  }
  if (restore) {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(LAST_PAGE_KEY);
    } catch {
      saved = null;
    }
    const target = restoredHash(saved, location.hash || '#/browse');
    if (target !== location.hash) location.hash = target;
  }
  show(parseRoute());
  updateArrows();
  persistLastPage(location.hash || '#/browse');
})();

// Source display names (browse labels, "also available on" buttons).
void refreshSourceNames();
// installs, updates and removals change which sources exist
window.sakuga.onReposChanged?.(() => void refreshSourceNames());

// Footer info
window.sakuga
  .appInfo()
  .then((info) => {
    footerEl.textContent = `v${info.version}`;
  })
  .catch(() => {
    footerEl.textContent = 'offline';
  });
