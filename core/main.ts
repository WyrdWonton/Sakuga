/**
 * Sakuga main process entry.
 */
const MANGA_SCHEME = 'mangacache';
import { registerMangaIpc, prefsOf } from './manga-ipc';
import { ExtensionRepos } from './extensions/repos';
import { OFFICIAL_REPO } from '../shared/extension-repo';
import { animeEpisodes, mangaChapters } from './downloads/auto-lists';
import { cleanCommand, cleanPlayRoute, cleanState, type PlayerState } from '../shared/player-remote';
import { DownloadService } from './downloads/service';
import { registerDownloadIpc } from './downloads/ipc';
import { checkForUpdates, downloadUpdate, initUpdater, installUpdate, updateStatus } from './updater';
import { LOCAL_ID, LOCAL_SCHEME, answerFile } from './downloads/local-source';
import fs from 'node:fs';
import { serverNamePriority } from './server-names';
import { embedReferers, embedRefererMutation } from './embed-referer';
import { app, BrowserWindow, clipboard, ipcMain, nativeImage, nativeTheme, net, Notification, powerSaveBlocker, protocol, screen, session } from 'electron';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ensureDataDir, dataDir } from './data-dir';
import { CoverCache, COVER_SCHEME } from './covers';
import {
  loadWindowState,
  saveWindowState,
  planStartupWindow,
  type WindowState,
  type WindowBounds
} from './window-state';
import { markStartup } from './diagnostics/timings';
import { openDb, closeDb, listLibrary, getServerProtection } from '../db/db';
import { loadExtensions } from './extensions/loader';
import { registerIpc, type AppContext, makeEpisodeCountFetcher, streamForDownload, installSnapshot } from './ipc';
import { readLogoSvg, windowIconPath } from './logo';
import { loadSettings, saveSettings } from './settings';
import { TrayManager } from './tray';
import type { TrayContinueInfo } from '../shared/ipc';
import { accentTheme } from '../shared/accent';
import { clampUiScale, sanitizeThemeMode, windowBackground } from '../shared/appearance';
import { kickEpisodeRefresh } from './refresh';
import {
  kickEpisodeNotifications,
  startEpisodeNotifications,
  setNotifyLogger,
  type NotifyDeps
} from './notify';
// the test/dev harnesses are NOT imported here. They
// are loaded with a lazy require() inside the branch whose env var enables
// them, so a normal launch never parses ~6 000 lines of harness code and a
// packaged build (which ships no dist/tests) never requires a file it lacks.
// Type-only imports cost nothing at runtime.
import type * as EmbedTestMod from './embed-test';
import type * as ResolverTestMod from './resolver-test';
import type * as EmbedProbeMod from './embed-probe';
import type * as MobileTestMod from './mobile-test';
import {
  installEmbedGuard,
  hostIsExempt,
  setGuardExemptHosts
} from './embed-guard';
import {
  getCurrentEmbed,
  isStrictEffective,
  markHeaderApplied,
  STRICT_CSP,
  wantsStrictCsp
} from './embed-strict';
import { effectiveProtectionLevel } from '../shared/protection-level';
import { hostOf } from './adblock/engine';
import { Adblock } from './adblock';
import { ResolverDriver, type ResolveOptions } from './resolver/driver';
import type { Stream } from '../shared/extension-api';
import { DesktopStreamProxy } from './remote/desktop-proxy';
import { migrateLegacyDataDir } from './migrate';
import { createLogger, type Logger } from './log/logger';
import { installAppHooks, installProcessHooks, watchWindowLoad } from './log/capture';
import { patchIpcMain } from './log/ipc-log';
import { emitEvent } from './events';
import { getHandlerMap } from './ipc-registry';
import { RemoteAccess } from './remote/controller';
import { RemoteAuthService } from './remote/auth';
import { createRemoteApi } from './remote/api';
import { StreamProxy } from './remote/proxy';
import {
  clampRemotePort,
  remoteModeOf,
  sanitizeRemoteExtraHosts,
  shouldHoldRemotePowerSave
} from '../shared/remote';
import { preferredRemoteAddress } from '../shared/remote-addr';
import { listRemoteDevices } from '../db/remote-devices';
import { collectRemoteAddresses } from './remote/addresses';
import { acceptRendererLog } from './log/bridge';
import { currentEnv } from './platform';
import { failStartup } from './startup-fail';
import { isTestRun, pickTestDisplay, placeOn } from './test-window';
import { setNetLogger } from './net/trace';
import { OfflineWatcher } from './net/offline';
import { setNetOutcomeHook } from './net/fetcher';
import { setExtensionLogger } from './extensions/loader';
import {
  mediaHeaderMutation,
  planMediaHeadersFor,
  setMediaHeaderLogger,
  setMediaHeaderSources
} from './extensions/media-header-rules';
import { setMalLogger } from './mal/index';

// Explicit app name: Electron derives userData (~/.config/<name>) from it,
// so the rename stays in sync with the data directory.
app.setName('Sakuga');
// automated test runs open on another monitor without taking focus.
// Native Wayland windows cannot choose their position, so a Linux test run
// goes through XWayland (set SAKUGA_TEST_WAYLAND=1 to keep native Wayland).
const TEST_RUN = isTestRun(process.env);
if (TEST_RUN && process.platform === 'linux' && process.env.SAKUGA_TEST_WAYLAND !== '1') {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}

// with SAKUGA_DATA_DIR set, EVERYTHING (database, settings, logs,
// caches, and Electron's own session storage) must live inside the override.
// Electron's userData would otherwise default to ~/.config/Sakuga, so point
// it at the override before ready.
const sakugaDataDirOverride = process.env.SAKUGA_DATA_DIR;
if (sakugaDataDirOverride) {
  app.setPath('userData', sakugaDataDirOverride);
  console.warn('[sakuga] using temporary data dir ' + sakugaDataDirOverride);
}

// probe: the hidden probe window decodes live HLS
// video. On AMD GPUs on Linux (Mesa radv) that deadlocked the main event loop
// (no log lines at all) or segfaulted, while the software-rendered mobile
// walk passed. Probe mode forces software rendering; the walk is untouched.
// NOTE: app.disableHardwareAcceleration() in probe mode was
// removed — on AMD GPUs on Linux (Mesa radv) it changed the crash from a hang to
// an early SIGSEGV; walk mode (HW accel on) is stable, so probe rides the
// same path (probe environment).
if (process.env.SAKUGA_EMBED_PROBE_OUT) {
  // probe rides the normal GPU path (see note above)
}

// Single instance: a second launch focuses the existing window
// instead of opening a new one.
let hasSingleInstanceLock = app.requestSingleInstanceLock();
// the Linux updater starts the new AppImage while the old copy is
// still quitting (APPIMAGE_SILENT_INSTALL marks that start). Measured: the new
// copy found the lock taken and quit, so the update "never reopened". It waits
// for the old copy to let go (up to 15 s) instead.
if (!hasSingleInstanceLock && process.env.APPIMAGE_SILENT_INSTALL === 'true') {
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 60 && !hasSingleInstanceLock; i++) {
    Atomics.wait(nap, 0, 0, 250);
    hasSingleInstanceLock = app.requestSingleInstanceLock();
  }
}
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const existing = BrowserWindow.getAllWindows()[0] ?? null;
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
    }
  });
}

// Offline watcher: feed HTTP transport outcomes from the shared
// fetcher and push state changes to every live window.
const offlineWatcher = new OfflineWatcher();
setNetOutcomeHook((ok) => offlineWatcher.record(ok));
offlineWatcher.subscribe((show) => {
  emitEvent('net:degraded', show);
});

// Cover-cache scheme: must be registered before the app is
// ready so the renderer treats covercache:// URLs as a secure origin.
protocol.registerSchemesAsPrivileged([
  { scheme: COVER_SCHEME, privileges: { secure: true, supportFetchAPI: true } },
  // manga covers and pages, a cache of their own (own folder, own cap).
  { scheme: MANGA_SCHEME, privileges: { secure: true, supportFetchAPI: true } },
  // downloaded files (video with byte ranges, subtitles, pages,
  // covers), served by opaque id only (core/downloads/local-source.ts).
  { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
]);

// One-time WonWonAnime -> Sakuga data migration. Runs before anything else
// (in particular before Electron creates the new userData dir) and before
// the database is opened. Idempotent; never throws. Skipped for
// SAKUGA_DATA_DIR runs (tests/dev): the override is a scratch location and
// copying legacy data into it breaks isolation.
if (!process.env.SAKUGA_DATA_DIR) migrateLegacyDataDir();

const isDev = !!process.env.SAKUGA_DEV;

/** Origin of the dev server (exempted from ad blocking in dev). */
function devServerOrigin(): string | null {
  try {
    return new URL(process.env.SAKUGA_DEV_URL || 'http://localhost:5173').origin;
  } catch {
    return null;
  }
}

function extensionsRoot(): string {
  // Bundled extensions live next to the source tree in dev and in
  // resources/ when packaged.
  const candidates = [
    path.join(app.getAppPath(), 'extensions'),
    path.join(process.resourcesPath, 'extensions')
  ];
  for (const c of candidates) {
    if (require('node:fs').existsSync(c)) return c;
  }
  return candidates[0];
}

let win: BrowserWindow | null = null;
let appDataDir: string | null = null;
let logger: Logger | null = null;
let adblock: Adblock | null = null;
/** ad-free playback resolver driver (hidden capture windows). */
let resolver: ResolverDriver | null = null;
/** loopback-only signed-proxy listener for desktop playback
 * of resolved streams (assigned after the shared proxy is created). */
let desktopProxy: DesktopStreamProxy | null = null;
let downloads: DownloadService | null = null;

/** The computer player's last state, for phones (shared/player-remote.ts). */
let playerNow: PlayerState = { active: false };
/** The page went away without saying so (reload, crash, window closed). */
function playerGone(): void {
  if (!playerNow.active) return;
  playerNow = { active: false, at: Date.now() };
  emitEvent('player:state', playerNow);
}

/** "<Title>: Episode N downloaded", batched over a few seconds (notifications on). */
const autoDone: Array<{ title: string; number: number; media: string }> = [];
let autoDoneTimer: ReturnType<typeof setTimeout> | null = null;
function autoDownloadedNotice(dataDirPath: string, job: { title: string; number: number; media: string }): void {
  if (!(loadSettings(dataDirPath).notifyNewEpisodes ?? false) || !Notification.isSupported()) return;
  autoDone.push({ title: job.title, number: job.number, media: job.media });
  if (autoDoneTimer) return;
  autoDoneTimer = setTimeout(() => {
    autoDoneTimer = null;
    const items = autoDone.splice(0);
    const word = (m: string) => (m === 'manga' ? 'Chapter' : 'Episode');
    const n =
      items.length <= 3
        ? items.map((i) => ({ title: `${i.title}: ${word(i.media)} ${i.number} downloaded`, body: 'Sakuga' }))
        : [{ title: `${items.length} downloads finished`, body: items.map((i) => `${i.title} ${i.number}`).join(', ').slice(0, 300) }];
    for (const x of n) {
      try {
        new Notification(x).show();
      } catch {
        /* notifications unavailable */
      }
    }
  }, 5000);
}
/**
 * fetch through a named session partition (the resolver
 * capture session: its cookie jar + the driver's webRequest header
 * injection carry what the media origin demands). session.fetch returns a
 * web Response; adapt it to the proxy's FetchStreamHandle (node Readable
 * body, destroy = cancel the body). Redirects are 'manual' so the proxy's
 * hop loop re-checks SSRF per hop, exactly like the plain fetcher arm.
 * Shared by the app's remote proxy and the mobile test's remote API.
 */
const remoteSessionFetch = async (
  partition: string,
  url: string,
  opts: { headers: Record<string, string>; timeoutMs: number }
) => {
  const ses = session.fromPartition(partition);
  const res = await ses.fetch(url, {
    credentials: 'include',
    redirect: 'manual',
    headers: opts.headers,
    signal: AbortSignal.timeout(opts.timeoutMs)
  });
  const headers: Record<string, string | string[] | undefined> = {};
  res.headers.forEach((value, key) => {
    const prev = headers[key];
    headers[key] =
      prev === undefined
        ? value
        : Array.isArray(prev)
          ? [...prev, value]
          : [prev, value];
  });
  const body = res.body
    ? Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream)
    : Readable.from([]);
  return {
    status: res.status,
    headers,
    body,
    destroy: () => {
      if (res.body) void res.body.cancel().catch(() => {});
    }
  };
};
/** Set on before-quit so close-to-tray never swallows a real quit. */
let forceQuit = false;

function createWindow(): void {
  let winBg = windowBackground(undefined, false);
  // Resolve the saved accent once at window creation so the renderer can
  // apply it before first paint (no flash). The preload reads this env var
  // synchronously — see readBootTheme() in core/preload.ts and the boot
  // script in ui/index.html.
  if (appDataDir) {
    const s = loadSettings(appDataDir);
    const theme = accentTheme(s.accentColor ?? null);
    // the window background follows the theme mode, so a
    // resize or a slow paint never shows the old near-black default.
    winBg = windowBackground(s.themeMode, !nativeTheme.shouldUseDarkColors);
    // Ship UI scale + reduce motion on the same boot channel so
    // ui/index.html can apply them before the first paint.
    process.env.SAKUGA_BOOT_ACCENT = JSON.stringify({
      ...theme,
      uiScale: clampUiScale(s.uiScale),
      reduceMotion:
        s.reduceMotion === true || s.reduceMotion === false
          ? s.reduceMotion
          : null,
      // the theme mode rides the same channel so the boot
      // script can set data-theme before the first paint (no theme-vs-theme flash).
      themeMode: sanitizeThemeMode(s.themeMode)
    });
  }
  // Window state: restore size/position/maximized from
  // Window state: restore size/position/maximized from
  // window-state.json when the saved position is still on a connected display.
  const stateFile = appDataDir ? path.join(appDataDir, 'window-state.json') : null;
  let saved: WindowState | null = null;
  if (stateFile) {
    const s = loadWindowState(stateFile);
    const displays = screen.getAllDisplays().map((d) => d.bounds);
    const plan = planStartupWindow(s, displays);
    if (plan.bounds) {
      saved = s ? { ...s, bounds: plan.bounds } : null;
      if (plan.mode === 'moved') {
        // the display we used to be on is not in the list. That is not
        // proof the monitor is gone — measured on a two-output box, the list
        // can report a single output for the whole life of the process — so the
        // size the user chose is kept and only the position is corrected.
        logger?.info('window', 'saved window position is off-screen; kept its size and moved it onto a visible display', {
          from: s ? s.bounds : null,
          to: plan.bounds,
          displays: displays.length
        });
      }
    }
  }
  const windowIcon = windowIconPath();
  let initial: { x?: number; y?: number; width: number; height: number } = saved
    ? { x: saved.bounds.x, y: saved.bounds.y, width: saved.bounds.width, height: saved.bounds.height }
    : { width: 1280, height: 800 };
  if (TEST_RUN) {
    if (process.env.SAKUGA_TEST_DISPLAY) {
      const target = pickTestDisplay(screen.getAllDisplays(), screen.getPrimaryDisplay().id, process.env.SAKUGA_TEST_DISPLAY);
      if (target) initial = placeOn(target, { width: initial.width, height: initial.height });
    } else {
      // automated runs open off every screen (never on a monitor the
      // user is working on, never focused). SAKUGA_TEST_DISPLAY puts one on a
      // chosen display instead, when a run is meant to be watched.
      const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
      initial = { x: left - initial.width - 4000, y: 0, width: initial.width, height: initial.height };
    }
  }
  win = new BrowserWindow({
    ...initial,
    // a test run is shown without activation (below), so it never steals focus
    show: !TEST_RUN,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: winBg,
    title: 'Sakuga',
    ...(windowIcon === undefined ? {} : { icon: windowIcon }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // sandbox stays false: the preload (core/preload.ts) reads
      // process.env.SAKUGA_BOOT_ACCENT and shared helpers at require time,
      // which the sandboxed preload environment does not provide (verified:
      // with sandbox: true the renderer gets no window.sakuga bridge and the
      // app fails to load — ).
      sandbox: false
    }
  });
  // a player that disappears with its page must not stay "playing" for phones
  win.webContents.on('did-start-navigation', (e, _url, inPlace, isMainFrame) => {
    const d = e as unknown as { isMainFrame?: boolean; isSameDocument?: boolean };
    if ((d.isMainFrame ?? isMainFrame) && !(d.isSameDocument ?? inPlace)) playerGone();
  });
  win.webContents.on('render-process-gone', () => playerGone());
  win.on('closed', () => playerGone());
  if (saved?.maximized && !TEST_RUN) win.maximize();
  if (TEST_RUN) win.showInactive();
  win.setMenuBarVisibility(false);
  if (stateFile) {
    const w = win;
    let normal: WindowBounds = saved ? saved.bounds : w.getBounds();
    const persist = (): void => {
      if (w.isDestroyed()) return;
      const isMax = w.isMaximized();
      if (!isMax) normal = w.getBounds();
      saveWindowState(stateFile, {
        bounds: isMax ? normal : w.getBounds(),
        maximized: isMax
      });
    };
    w.on('resize', persist);
    w.on('move', persist);
    w.on('maximize', persist);
    w.on('unmaximize', persist);
  }

  // Close-to-tray: with the setting on, the window close
  // button hides the app to the tray instead of quitting; hiding to the
  // tray pauses playback via a renderer-side hook.
  const trayWin = win;
  trayWin.on('close', (e) => {
    const s = appDataDir ? loadSettings(appDataDir) : null;
    if (!forceQuit && s?.closeToTray === true && trayWin.isVisible()) {
      e.preventDefault();
      trayWin.hide();
      emitEvent('tray:window-hidden', undefined, { desktopOnly: true });
    }
  });

  if (isDev) {
    win.loadURL(process.env.SAKUGA_DEV_URL || 'http://localhost:5173');
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // Headless embed-protection test: when SAKUGA_EMBED_TEST_OUT is
  // set, core/embed-test.ts drives real clicks into the embed iframe and
  // writes the result JSON before quitting (scripts/run-embed.mjs).
  const embedTestOut = process.env.SAKUGA_EMBED_TEST_OUT;
  if (embedTestOut && appDataDir) {
    const tWin = win;
    const tDataDir = appDataDir;
    tWin.webContents.once('did-finish-load', () => {
      const { runEmbedTest } = require('./embed-test') as typeof EmbedTestMod;
      void runEmbedTest(tWin, tDataDir);
    });
  }

  // Headless resolver test: when SAKUGA_RESOLVER_TEST_OUT
  // is set, core/resolver-test.ts drives the REAL ResolverDriver against the
  // local fixture origins and writes the result JSON before quitting
  // (scripts/run-resolver.mjs).
  const resolverTestOut = process.env.SAKUGA_RESOLVER_TEST_OUT;
  if (resolverTestOut) {
    const rFixture = process.env.SAKUGA_RESOLVER_FIXTURE;
    if (rFixture) {
      win.webContents.once('did-finish-load', () => {
        // The test driver writes its result file in a finally block; a
        // disk failure there would otherwise be an unhandled rejection.
        const { runResolverTest } = require('./resolver-test') as typeof ResolverTestMod;
        void runResolverTest(resolverTestOut, rFixture, resolver).catch((e) => {
          logger?.error('main', `resolver test driver failed: ${String(e)}`);
        });
      });
    }
  }

  // Test hooks:
  //  SAKUGA_SCREENSHOT=/path.png captures the page once loaded.
  //  SAKUGA_DUMP_DOM=/path.html dumps the rendered DOM.
  const shotPath = process.env.SAKUGA_SCREENSHOT;
  const domPath = process.env.SAKUGA_DUMP_DOM;
  const evalJs = process.env.SAKUGA_EVAL;
  const evalOut = process.env.SAKUGA_EVAL_OUT;
  if (shotPath || domPath || (evalJs && evalOut)) {
    win.webContents.once('did-finish-load', async () => {
      try {
        if (process.env.SAKUGA_INITIAL_HASH) {
          await win!.webContents.executeJavaScript(
            `location.hash = ${JSON.stringify(process.env.SAKUGA_INITIAL_HASH)}`
          );
        }
        await new Promise((r) => setTimeout(r, 1500));
        if (evalJs && evalOut) {
          // awaitPromise lets SAKUGA_EVAL be an async IIFE that polls the
          // DOM. (Electron supports the options object at runtime; the
          // shipped .d.ts only declares the older boolean overload.)
          const wc = win!.webContents as unknown as {
            executeJavaScript(
              code: string,
              opts: { awaitPromise: boolean }
            ): Promise<unknown>;
          };
          const result = await wc.executeJavaScript(evalJs, {
            awaitPromise: true
          });
          require('node:fs').writeFileSync(
            evalOut,
            typeof result === 'string' ? result : JSON.stringify(result, null, 2)
          );
          console.log('eval written to', evalOut);
        }
        if (shotPath) {
          const img = await win!.webContents.capturePage();
          require('node:fs').writeFileSync(shotPath, img.toPNG());
          console.log('screenshot written to', shotPath);
        }
        if (domPath) {
          const html: string = await win!.webContents.executeJavaScript(
            'document.documentElement.outerHTML'
          );
          require('node:fs').writeFileSync(domPath, html);
          console.log('dom written to', domPath);
        }
      } catch (e) {
        console.error('test hook failed', e);
      } finally {
        setTimeout(() => app.quit(), 500);
      }
    });
  }
}

/**
 * Top "watching" library entry for the tray menu: the most
 * recently watched entry, matching Browse's Continue watching order.
 */
function topContinueEntry(): TrayContinueInfo | null {
  try {
    const rows = listLibrary(null).filter((r) => r.status === 'watching');
    if (rows.length === 0) return null;
    rows.sort((a, b) => b.last_watched_at - a.last_watched_at);
    const r = rows[0];
    return {
      title: r.title,
      sourceId: r.source_id,
      animeId: r.anime_id,
      // the source row the last episode came from, so the
      // tray continues on the source the user last used.
      lastSourceId: r.last_source_id ?? r.source_id,
      lastAnimeId: r.last_anime_id ?? r.anime_id,
      lastEpisodeId: r.last_episode_id ?? null
    };
  } catch {
    return null;
  }
}

app.whenReady().then(() => {
  try {
    startApp();
  } catch (e) {
    // a throw while starting is reported in words + a log
    // file (core/boot.ts), not left as a windowless process.
    failStartup(e);
  }
});

function startApp(): void {
  const dataDirPath = ensureDataDir();
  appDataDir = dataDirPath;
  logger = createLogger({
    dataDir: dataDirPath,
    malClientId: loadSettings(dataDirPath).malClientId,
    homeDir: currentEnv().homedir
  });
  installProcessHooks(logger);
  installAppHooks(logger, app);
  logger.info('main', 'app ready');
  markStartup('ready');
  openDb(dataDirPath);
  markStartup('db');
  const root = extensionsRoot();
  const report = loadExtensions(root, 30000, dataDirPath);
  markStartup('extensions');
  // extensions may declare header rules for their own hosts. Read once
  // here (and on every reload in core/ipc.ts), never per request.
  setMediaHeaderSources(report.loaded);

  const byId = new Map<string, (typeof report.loaded)[number]>();
  for (const ext of report.loaded) byId.set(ext.metadata.id, ext);

  const appLog = logger;
  // Cover image cache. Fetches go through net.fetch so the
  // app's proxy settings apply; the Referer is the source's baseUrl when
  // the cover URL belongs to an installed extension.
  const coverBaseUrls: string[] = report.loaded
    .map((e) => e.metadata.baseUrl)
    .filter((b): b is string => typeof b === 'string' && b.length > 0);
  const covers = new CoverCache({
    dir: path.join(dataDirPath, 'cache', 'covers'),
    fetchImpl: net.fetch,
    capBytes: () => loadSettings(dataDirPath).coverCacheSizeMB * 1024 * 1024,
    refererFor: (url) => {
      for (const b of coverBaseUrls) if (url.startsWith(b)) return b;
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        return undefined;
      }
      for (const b of coverBaseUrls) {
        let bo: string;
        try {
          bo = new URL(b).origin;
        } catch {
          continue;
        }
        if (bo === origin) return b;
      }
      return undefined;
    },
    log: (message, fields) => appLog.warn('covers', message, fields)
  });
  protocol.handle(COVER_SCHEME, (req) => {
    const u = new URL(req.url);
    const hash = u.hostname || u.pathname.replace(/^\//, '');
    return covers.serve(hash).then((r) => {
      if (!r.ok || r.body === undefined) {
        return new Response(null, { status: r.status });
      }
      return new Response(r.body, {
        status: 200,
        headers: {
          'content-type': r.contentType ?? 'image/jpeg',
          'cache-control': 'private, max-age=31536000, immutable'
        }
      });
    });
  });
  // the manga image cache - apart from the anime covers. With
  // auto-clear on (the default) the oldest images go once it passes its cap,
  // trimmed to 85 % so a full cache does not evict on every page.
  // Cover CDN hosts that manga sources declare as needing a Referer (MangaK's
  // rx.resmk.org). Chapter page images rotate across CDN hosts and carry the
  // Referer per image instead (MangaPage.headers); this map is for the stable,
  // declared hosts (covers).
  const mangaImageReferers: Array<{ host: string; referer: string }> = [];
  for (const m of report.manga) {
    const ir = m.metadata.imageReferer;
    if (ir && typeof ir.referer === 'string' && Array.isArray(ir.hosts)) {
      for (const h of ir.hosts) {
        if (typeof h === 'string' && h) mangaImageReferers.push({ host: h.toLowerCase(), referer: ir.referer });
      }
    }
  }
  const mangaCache = new CoverCache({
    dir: path.join(dataDirPath, 'cache', 'manga'),
    fetchImpl: net.fetch,
    scheme: MANGA_SCHEME,
    evictTo: 0.85,
    manifestDebounceMs: 800,
    userAgent: `Sakuga/${app.getVersion()} (desktop anime and manga app)`,
    refererFor: (url) => {
      if (mangaImageReferers.length === 0) return undefined;
      let host = '';
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return undefined;
      }
      for (const r of mangaImageReferers) if (r.host === host) return r.referer;
      return undefined;
    },
    capBytes: () => {
      const s = loadSettings(dataDirPath);
      return s.mangaCacheAutoClear === false
        ? Number.MAX_SAFE_INTEGER
        : Math.max(200, Number(s.mangaCacheSizeMB ?? 1024)) * 1024 * 1024;
    },
    log: (message, fields) => appLog.warn('manga-cache', message, fields)
  });
  protocol.handle(MANGA_SCHEME, (req) => {
    const u = new URL(req.url);
    const hash = u.hostname || u.pathname.replace(/^\//, '');
    return mangaCache.serve(hash).then((r) => {
      if (!r.ok || r.body === undefined) return new Response(null, { status: r.status });
      return new Response(r.body, {
        status: 200,
        headers: { 'content-type': r.contentType ?? 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' }
      });
    });
  });
  const ctx: AppContext = {
    dataDirPath,
    covers,
    mangaCache,
    extensionsRoot: root,
    logger: appLog,
    byId,
    loaded: report.loaded,
    mangaLoaded: report.manga,
    mangaById: new Map(report.manga.map((m) => [m.metadata.id, m] as const)),
    failures: report.failures,
    registry: report.registry,
    applyProtectionSettings: (s) => {
      refreshProtectionExemptions();
      const a = adblock;
      if (a === null) return;
      const res = a.setCustomRules(s.customFilterRules ?? '');
      if (!res.ok) {
        appLog.warn('main', 'custom filter rules rejected', {
          error: res.error ?? 'unknown'
        });
      }
    },
    onEmbedCurrentChanged: () => refreshProtectionExemptions(),
    // the Settings "Ad-free playback" section. The closures
    // read the module-level driver lazily (it is created just below, before
    // registerIpc runs; headless resolver test mode never has one).
    resolver: {
      failures: () => resolver?.listFailureMemory() ?? [],
      clearFailure: (k: string) => resolver?.clearFailureMemory(k),
      attempts: () => resolver?.recentAttempts() ?? [],
      // anime:stream integration + cancel.
      resolve: (url: string, opts?: ResolveOptions) =>
        resolver?.resolveEmbed(url, opts) ?? Promise.resolve(undefined),
      cancel: (k: string) => resolver?.cancel(k),
      markFailing: (k: string) => resolver?.markFailing(k),
      // serve desktop resolved streams through the
      // loopback-only signed proxy (same entries the phone would use).
      rewriteDesktopStream: async (s: Stream): Promise<Stream> => {
        if (s.resolved !== true) return s;
        try {
          const base = await desktopProxy?.ensureStarted();
          if (!base) return s;
          const partition = resolver?.partitionFor(s.url) ?? null;
          const doIssue = (u: string): string =>
            partition !== null
              ? remoteProxy.issueSession(u, s.headers ?? {}, partition)
              : remoteProxy.issue(u, s.headers ?? {});
          const out: Stream = { ...s, url: base + doIssue(s.url) };
          if (Array.isArray(s.subtitles)) {
            out.subtitles = s.subtitles.map((t) =>
              t && typeof t.url === 'string' && t.url !== ''
                ? { ...t, url: base + doIssue(t.url) }
                : t
            );
          }
          return out;
        } catch (e) {
          // Never break playback over a listener failure: the renderer
          // then plays the raw URL and fails through the normal path.
          appLog.warn(
            'desktop-proxy',
            'listener unavailable: ' + (e instanceof Error ? e.message : String(e))
          );
          return s;
        }
      }
    }
  };

  /**
 * Re-derive the exempt-host list: the settings "protection off
   * for this site" hosts plus the current embed's host when its effective
   * protection level is 'off'. Applied to both the embed guard (lifts
   * popup/redirect blocks) and the adblock engine.
   */
  function refreshProtectionExemptions(): void {
    const s = loadSettings(dataDirPath);
    const extra = new Set<string>(
      (s.protectionOffSites ?? [])
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean)
    );
    const embed = getCurrentEmbed();
    if (embed !== null) {
      const host = hostOf(embed.url);
      const off =
        effectiveProtectionLevel(
          hostIsExempt(host, extra),
          getServerProtection(embed.serverKey),
          s.embedProtectionLevel
        ) === 'off';
      if (off) extra.add(host);
    }
    const list = [...extra];
    setGuardExemptHosts(list);
    adblock?.setExemptHosts(list);
  }
  setNetLogger(appLog);
  setExtensionLogger(appLog);
  setMediaHeaderLogger(appLog);
  setMalLogger(appLog);
  patchIpcMain(appLog, ipcMain);
  installEmbedGuard(app, appLog, {
    popupBlockEnabled: () => loadSettings(dataDirPath).blockEmbedPopups !== false
  });
  // Ad/tracker network blocking. The webRequest listeners live
  // only in core/session-hooks.ts; the adblock handler runs through the
  // dispatcher. Startup never blocks on the engine (cache → seed).
  const protection = loadSettings(dataDirPath);
  adblock = new Adblock({
    dataDir: dataDirPath,
    appOrigin: isDev ? devServerOrigin() : null,
    logger: appLog,
    customRules: protection.customFilterRules ?? '',
    exemptHosts: protection.protectionOffSites ?? []
  });
  adblock.hooks.attach(session.defaultSession);
  void adblock.start();

  // the embed resolver opens the embed page in a hidden,
  // locked-down window and captures the stream the player requests. Nothing
  // calls it yet; the driver is idle until then.
  resolver = new ResolverDriver({
    adblock,
    logger: appLog,
    timeoutMs: () => loadSettings(dataDirPath).resolverTimeoutMs,
    // once the capture partitions are gone (idle or quit)
    // no resolved stream can play — tear down the desktop loopback proxy.
    onPartitionsCleared: () => {
      desktopProxy?.stop();
    }
  });
  // Strict-mode sandbox CSP: the current embed's own document
  // response gets `Content-Security-Policy: sandbox ...` through the
  // dispatcher. Registered AFTER adblock's handler (registered synchronously
  // by start()) so the sandbox header wins on the embed document when both
  // handlers return headers. The dispatcher details carry no isMainFrame in
  // the hook types; the runtime value is read defensively (the app's own
  // document is a file:/dev-server URL and can never sameOrigin-match an
  // http(s) embed URL anyway).
  adblock.hooks.register({
    name: 'embed-strict',
    onHeadersReceived: (d) => {
      const embed = getCurrentEmbed();
      const s = loadSettings(dataDirPath);
      if (
        !isStrictEffective(
          embed,
          s.embedProtectionLevel,
          embed === null ? null : getServerProtection(embed.serverKey),
          new Set(s.protectionOffSites ?? [])
        )
      ) {
        return undefined;
      }
      const details = d as { isMainFrame?: boolean };
      if (
        !wantsStrictCsp(
          {
            url: d.url,
            resourceType: d.resourceType,
            isMainFrame: details.isMainFrame === true
          },
          embed,
          true
        )
      ) {
        return undefined;
      }
      markHeaderApplied();
      return { responseHeaders: { 'content-security-policy': [STRICT_CSP] } };
    }
  });
  // per-host media request headers, declared by the extensions
  // that own those hosts (AnimeHeaven's CDN 400s a plain MP4 range request that
  // carries `Sec-Fetch-Site: cross-site`, which the player shows as
  // "Media error (code 4)"). Registered LAST on purpose: registration order is
  // execution order, and a removal applied last also wins over any `set` another
  // handler made for the same name (core/session-hooks.ts applies removals after
  // settings). Rules come from a cache refreshed on load/reload - this function
  // must stay synchronous, because it runs for every request in the session.
  // the Referer an extension declared for its embed, on that
  // embed's document request only, when the request carries none (core/embed-referer.ts).
  adblock.hooks.register({
    name: 'embed-referer',
    beforeSendHeaders: (d) => embedRefererMutation(d, embedReferers)
  });
  adblock.hooks.register({
    name: 'media-headers',
    beforeSendHeaders: (d) => mediaHeaderMutation(d.url)
  });
  refreshProtectionExemptions();
  ipcMain.on('log', (_e, payload: unknown) => acceptRendererLog(appLog, payload));
  // downloads. The `local` source joins the sources every lookup
  // uses (never the Sources list); its files are served by sakugalocal://.
  downloads = new DownloadService({
    dataDir: dataDirPath,
    settings: () => loadSettings(dataDirPath),
    saveSettings: (next) => saveSettings(dataDirPath, next),
    anime: (id) => (id === LOCAL_ID ? undefined : ctx.byId.get(id)),
    streamFor: (src, id) => streamForDownload(ctx, src, id),
    manga: (id) => (id === LOCAL_ID ? undefined : ctx.mangaById.get(id)),
    learnedServers: () => serverNamePriority(),
    // downloads use Node's own fetch. Electron's fetch refused a
    // Referer header (AnimeHeaven: net::ERR_BLOCKED_BY_CLIENT) and, measured
    // on ANIMEGG's video host, sometimes never answered at all (no reply in
    // 20 s) where Node's fetch answered in 0.6 s. The source's header rules
    // are applied per request by the service, as the extensions' own page
    // requests already are.
    netFetch: (url, init) => globalThis.fetch(url, { headers: init.headers, signal: init.signal, redirect: 'follow' }),
    partitionFetch: () => null,
    planFor: (url) => planMediaHeadersFor(url),
    emit: (channel, payload) => emitEvent(channel, payload),
    log: (msg, data) => appLog.info('downloads', msg, data),
    episodesFor: (media, src, id) =>
      media === 'manga' ? mangaChapters(src === LOCAL_ID ? undefined : ctx.mangaById.get(src), id, prefsOf(ctx)) : animeEpisodes(src === LOCAL_ID ? undefined : ctx.byId.get(src), id),
    autoFinished: (job) => autoDownloadedNotice(dataDirPath, job),
    userAgent: `Sakuga/${app.getVersion()} (desktop anime and manga app)`
  });
  const dl = downloads;
  ctx.internalAnime = [dl.localAnime];
  ctx.internalManga = [dl.localManga];
  ctx.byId.set(LOCAL_ID, dl.localAnime);
  ctx.mangaById.set(LOCAL_ID, dl.localManga);
  ctx.downloads = dl;
  protocol.handle(LOCAL_SCHEME, (req) => {
    const u = new URL(req.url);
    const id = u.pathname.replace(/^\//, '');
    const a = answerFile(dl.index, id, req.headers.get('range'));
    if (!a.file) return new Response(null, { status: a.status, headers: a.headers });
    const body = Readable.toWeb(fs.createReadStream(a.file, { start: a.start, end: a.end })) as unknown as ReadableStream;
    return new Response(body, { status: a.status, headers: a.headers });
  });
  // extension repositories: indexes cached in the data folder, checked 20 s
  // after start and once a day; official signed updates install on their
  // own only when the user turned that on
  ctx.repos = new ExtensionRepos({
    dataDir: dataDirPath,
    appVersion: app.getVersion(),
    fetch: (url, init) => globalThis.fetch(url, { signal: init?.signal, redirect: 'follow' }),
    userRepos: () => (loadSettings(dataDirPath).extensionRepos ?? []).filter((u) => typeof u === 'string'),
    saveUserRepos: (urls) => saveSettings(dataDirPath, { ...loadSettings(dataDirPath), extensionRepos: urls }),
    // testing: another address for the official repository (same key)
    ...(process.env.SAKUGA_REPO_URL ? { official: { url: process.env.SAKUGA_REPO_URL, publicKey: OFFICIAL_REPO.publicKey } } : {})
  });
  const repoCheck = async (): Promise<void> => {
    const r = ctx.repos;
    if (!r) return;
    try {
      await r.refresh();
      if (loadSettings(dataDirPath).extensionAutoUpdate === true) {
        for (const u of r.updates().filter((x) => x.official)) {
          try {
            const got = await r.download(u.repo, u.ext.id);
            installSnapshot(ctx, { fileContents: got.text, sourceUrl: got.ext.url, rawUrl: got.ext.url, repo: u.repo, expectId: u.ext.id });
            appLog.info('extensions', `updated ${u.ext.id} to ${u.ext.version}`);
          } catch (e) {
            appLog.warn('extensions', `update of ${u.ext.id} failed`, { error: e instanceof Error ? e.message : String(e) });
          }
        }
      }
    } catch (e) {
      appLog.warn('extensions', 'repository check failed', { error: e instanceof Error ? e.message : String(e) });
    }
    emitEvent('repos:changed', null, { desktopOnly: true });
  };
  setTimeout(() => void repoCheck(), 20_000);
  setInterval(() => void repoCheck(), 24 * 60 * 60 * 1000);
  registerIpc(ctx);
  registerMangaIpc(ctx);
  registerDownloadIpc(dl);
  dl.start();
  // app updates from the GitHub Releases (core/updater.ts)
  initUpdater({ logger: appLog, onStatus: (st) => emitEvent('update:status', st, { desktopOnly: true }) });
  // the phone remote for the computer's player (shared/player-remote.ts)
  const controlAllowed = (e: unknown): boolean => !(e as { remote?: boolean })?.remote || loadSettings(dataDirPath).remoteControlPlayback !== false;
  ipcMain.handle('player:state', (e, raw: unknown) => {
    if ((e as { remote?: boolean })?.remote) return;
    playerNow = cleanState(raw);
    emitEvent('player:state', loadSettings(dataDirPath).remoteControlPlayback === false ? { active: false } : playerNow);
  });
  ipcMain.handle('player:state:get', (e) => (controlAllowed(e) ? playerNow : { active: false }));
  ipcMain.handle('player:remote', (e, raw: unknown) => {
    if (!controlAllowed(e)) throw new Error('Controlling playback from a phone is turned off on the computer.');
    const cmd = cleanCommand(raw);
    if (!cmd) throw new Error('Unknown command.');
    if (!playerNow.active) throw new Error('Nothing is playing on the computer.');
    emitEvent('player:remote', cmd, { desktopOnly: true });
  });
  ipcMain.handle('player:playOnComputer', (e, raw: unknown) => {
    if (!controlAllowed(e)) throw new Error('Controlling playback from a phone is turned off on the computer.');
    const route = cleanPlayRoute(raw);
    if (!route) throw new Error('That cannot be opened on the computer.');
    const w = win;
    if (!w || w.isDestroyed()) throw new Error('The computer window is not open.');
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    emitEvent('player:open', { route, from: (e as { remote?: boolean })?.remote ? 'phone' : 'computer' }, { desktopOnly: true });
  });
  ipcMain.handle('update:status', () => updateStatus());
  ipcMain.handle('update:check', () => checkForUpdates());
  ipcMain.handle('update:download', () => downloadUpdate());
  ipcMain.handle('update:install', () => {
    forceQuit = true;
    installUpdate();
  });
  kickEpisodeRefresh({ fetchEpisodeCount: makeEpisodeCountFetcher(ctx) });

  // New-episode notifications. The checker runs while the app
  // is open (window or tray) and reuses the known-episode-count refresh
  // ledger. Clicking a notification opens the title.
  const notifyDeps: NotifyDeps = {
    fetchEpisodeCount: makeEpisodeCountFetcher(ctx),
    config: () => {
      const s = loadSettings(dataDirPath);
      return {
        enabled: s.notifyNewEpisodes ?? false,
        intervalMinutes: s.notificationIntervalMinutes ?? 60,
        onlyWatching: s.notifyOnlyWatching ?? true,
        onlyFavorites: s.notifyOnlyFavorites ?? false
      };
    },
    isSupported: () => Notification.isSupported(),
    notifier: (n) => {
      const nt = new Notification({ title: n.title, body: n.body });
      nt.on('click', () => {
        emitEvent('episode:notification', {
          sourceId: n.target.sourceId,
          animeId: n.target.animeId
        });
      });
      nt.show();
    }
  };
  setNotifyLogger(appLog);
  startEpisodeNotifications(notifyDeps);

  createWindow();
  markStartup('window');
  if (win) watchWindowLoad(logger, win.webContents);

  // System tray. The icon is a placeholder rounded square
  // rendered in code (shared/tray-icon.ts); no binary icon is committed.
  const tray = new TrayManager({
    logger: appLog,
    accentColor: () => loadSettings(dataDirPath).accentColor ?? null,
    continueEntry: () => topContinueEntry(),
    reveal: () => {
      const w = win;
      if (w && !w.isDestroyed()) {
        w.show();
        w.focus();
      }
    },
    continueClicked: (info: TrayContinueInfo) => {
      emitEvent('tray:continue', info, { desktopOnly: true });
    },
    remoteEnabled: () => loadSettings(dataDirPath).remoteEnabled === true,
    remoteToggled: () => {
      const s = loadSettings(dataDirPath);
      const next = { ...s, remoteEnabled: !(s.remoteEnabled === true) };
      saveSettings(dataDirPath, next);
      remoteAccess.sync(next);
      syncRemoteKeepAwake(next);
    },
    copyPhoneAddress: () => {
      void (async () => {
        const s = loadSettings(dataDirPath);
        const st = remoteAccess.status();
        const port = st.running ? st.port : clampRemotePort(s.remotePort);
        const addrs = await collectRemoteAddresses();
        const pref = preferredRemoteAddress(addrs) ?? '127.0.0.1';
        clipboard.writeText('http://' + pref + ':' + port);
      })();
    },
    quit: () => {
      forceQuit = true;
      app.quit();
    }
  });
  // Remote access: OFF by default; start/stop follows
  // the settings, errors are surfaced here, never thrown.
  const remoteAuth = new RemoteAuthService(appLog);
  // One shared proxy for the whole app so diagnostics can
  // report its counters alongside the server status.
  const remoteProxy = new StreamProxy({
    log: appLog,
    // resolved streams are fetched through their capture
    // partition (cookie jar + the driver's webRequest header injection);
    // see remoteSessionFetch above.
    sessionFetchImpl: remoteSessionFetch,
    resolverSessionFor: (u: string) => resolver?.partitionFor(u) ?? null
  });
  // desktop playback of resolved streams — the SAME signed
  // proxy logic as the phone, on a loopback-only listener that exists only
  // while a resolved stream is playing (lazy start on first use; stopped on
  // partition clear — idle or quit — via the driver hook above).
  desktopProxy = new DesktopStreamProxy({
    proxy: remoteProxy,
    log: (m) => appLog.info('desktop-proxy', m)
  });
  const remoteAccess = new RemoteAccess(
    {
      rendererDir: path.join(__dirname, '../renderer'),
      logger: appLog,
      settings: () => {
        const s = loadSettings(dataDirPath);
        return {
          remoteEnabled: s.remoteEnabled ?? false,
          remoteMode: remoteModeOf(s.remoteMode),
          remotePort: clampRemotePort(s.remotePort),
          remoteKeepAwake: s.remoteKeepAwake ?? false,
          remoteExtraHosts: sanitizeRemoteExtraHosts(s.remoteExtraHosts)
        };
      },
      appInfo: { name: 'Sakuga', version: app.getVersion() },
      handlers: () => getHandlerMap(),
      auth: remoteAuth,
      api: createRemoteApi({
        appInfo: { name: 'Sakuga', version: app.getVersion() },
        handlers: () => getHandlerMap(),
        logger: appLog,
        covers,
        mangaCache,
        proxy: remoteProxy,
        local: downloads ? { answer: (id, range) => answerFile(downloads!.index, id, range) } : undefined
      })
    },
    (s) => {
      if (s.error) appLog.warn('remote', s.error);
      else if (s.running) appLog.info('remote', 'listening on ' + s.port);
    }
  );
  // Keep awake — hold a power save blocker while remote access is
  // enabled AND the keep-awake setting is on; release when either turns off
  // (also released automatically when the app quits).
  let remotePowerBlocker: number | null = null;
  const syncRemoteKeepAwake = (s: {
    remoteEnabled?: boolean;
    remoteKeepAwake?: boolean;
  }): void => {
    try {
      if (shouldHoldRemotePowerSave(s)) {
        if (remotePowerBlocker === null) {
          remotePowerBlocker = powerSaveBlocker.start(
            'prevent-app-suspension'
          );
          appLog.info('remote', 'power save blocker started (keep awake)');
        }
      } else if (remotePowerBlocker !== null) {
        powerSaveBlocker.stop(remotePowerBlocker);
        remotePowerBlocker = null;
        appLog.info('remote', 'power save blocker stopped (keep awake off)');
      }
    } catch (e) {
      appLog.warn('remote', 'power save blocker failed', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
  };
  syncRemoteKeepAwake(loadSettings(dataDirPath));
  remoteAccess.sync(loadSettings(dataDirPath));
  // Headless mobile test: when SAKUGA_MOBILE_TEST_OUT is set
  // (scripts/run-mobile.mjs), core/mobile-test.ts drives a hidden
  // phone-emulated window against a fresh remote server instance and writes
  // the result JSON, then quits. The desktop window keeps running normally.
  const mobileTestOut = process.env.SAKUGA_MOBILE_TEST_OUT;
  if (mobileTestOut) {
    const { runMobileTest } = require('./mobile-test') as typeof MobileTestMod;
    void runMobileTest({
      out: mobileTestOut,
      rendererDir: path.join(__dirname, '../renderer'),
      logger: appLog,
      covers,
      mangaCache,
      // the test remote API serves resolved streams through
      // the capture session exactly like the app's real remote proxy does,
      // so the phone plays the fixture's HLS end to end. The resolver phase
      // runs only when the harness started the fixture (its two env vars).
      sessionFetchImpl: remoteSessionFetch,
      resolverSessionFor: (u: string) => resolver?.partitionFor(u) ?? null,
      resolverPhase:
        process.env.SAKUGA_RESOLVER_EMBED !== undefined &&
        process.env.SAKUGA_RESOLVER_EMBED_FAIL !== undefined
    });
  }
  // embed probe: SAKUGA_EMBED_PROBE_OUT +
  // SAKUGA_EMBED_PROBE_URL (probe mode of scripts/run-mobile.mjs). Drives a
  // hidden phone window across six embed variants and writes the result.
  const embedProbeOut = process.env.SAKUGA_EMBED_PROBE_OUT;
  if (embedProbeOut) {
    const { runEmbedProbe } = require('./embed-probe') as typeof EmbedProbeMod;
    void runEmbedProbe({
      out: embedProbeOut,
      url: process.env.SAKUGA_EMBED_PROBE_URL ?? '',
      logger: appLog
    });
  }
  // Settings > Remote access panel: status, pairing, devices,
  // addresses and QR generation. QR SVGs are produced in the main process.
  ctx.remote = {
    status: () => remoteAccess.status(),
    connected: () => remoteAccess.connected(),
    pairing: () => remoteAuth.activePairing(),
    createPairing: () => remoteAuth.createPairing(),
    devices: () =>
      listRemoteDevices().map((r) => ({
        id: r.id,
        label: r.label,
        createdAt: r.createdAt,
        lastSeenAt: r.lastSeenAt,
        revoked: r.revoked
      })),
    revokeDevice: (id) => remoteAuth.revokeDevice(id),
    revokeAllDevices: () => remoteAuth.revokeAllDevices(),
    addresses: () => collectRemoteAddresses(),
    qr: async (url) => {
      const QRCode = await import('qrcode');
      return QRCode.toString(url, {
        type: 'svg',
        width: 220,
        margin: 2,
        errorCorrectionLevel: 'M'
      });
    }
  };
  // The diagnostics snapshot reads the rejection ring + proxy counters.
  ctx.remoteDiagnostics = () => ({
    rejections: remoteAccess.rejections(),
    proxy: remoteProxy.stats
  });
  ctx.onSettingsSaved = (s) => {
    tray.applySettings(s.showTrayIcon);
    kickEpisodeNotifications(notifyDeps);
    remoteAccess.sync(s);
    syncRemoteKeepAwake(s);
  };
  ctx.trayStatus = () => tray.status();
  if (loadSettings(dataDirPath).showTrayIcon) tray.enable();

  // Steps 3c/3d: accent-following window/tray icons. The renderer
  // rasterizes the bundled SVG logos and sends PNG data URLs; main only
  // validates and applies (failures are logged, never crash).
  const LOGO_FILES = new Set([
    'sakuga-icon.svg',
    'sakuga-mark-small.svg',
    'sakuga-mark.svg'
  ]);
  const ICON_DATA_URL = /^data:image\/(png|jpeg);base64,/;
  ipcMain.handle('logo:svg', (_e, file: unknown): string | null => {
    if (typeof file !== 'string' || !LOGO_FILES.has(file)) return null;
    return readLogoSvg(file);
  });
  ipcMain.handle('window:set-icon', (_e, dataUrl: unknown): void => {
    if (typeof dataUrl !== 'string' || !ICON_DATA_URL.test(dataUrl)) return;
    try {
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return;
      const w = win;
      if (w && !w.isDestroyed()) w.setIcon(img);
      appLog.info('logo', 'window icon updated');
    } catch (err) {
      appLog.warn('logo', 'window icon update failed', {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  ipcMain.handle('window:set-tray-icon', (_e, dataUrl: unknown): void => {
    if (typeof dataUrl !== 'string' || !ICON_DATA_URL.test(dataUrl)) return;
    try {
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return;
      tray.setIcon(img);
      appLog.info('logo', 'tray icon updated');
    } catch (err) {
      appLog.warn('logo', 'tray icon update failed', {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('before-quit', () => {
  forceQuit = true;
});

app.on('will-quit', () => {
  // Clear cookies/storage of embedded sites on exit (default on).
  const quitSettings = appDataDir !== null ? loadSettings(appDataDir) : null;
  if (quitSettings?.clearEmbedStorageOnExit !== false) {
    void session.defaultSession.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage']
    });
  }
  // drop the desktop loopback proxy listener (quit).
  desktopProxy?.stop();
  // stop downloads (partial data stays and resumes next start)
  downloads?.stop();
  // destroy any capture windows and clear their in-memory
  // partition storage (best effort, mirrors the embed-storage clear above).
  void resolver?.shutdown();
  adblock?.flush();
  logger?.close();
  closeDb();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

export { dataDir };
