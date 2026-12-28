/**
 * IPC wiring: registers all invoke handlers the renderer uses.
 */
import { usedSourceIds } from '../db/downloads';
import { importFromAnilist } from './anilist/import';
import { createAutoSync } from './anilist/autosync';
import { addIpcDoneListener } from './log/ipc-log';
import { getSkipTimes } from './aniskip';
import { getDubList } from './dubs';
import { getLinkSources } from './anilist/search';
import type { SearchFilterInput } from '../shared/search-surface';
import type { LinkSourceInfo } from '../shared/ipc';
import { setAdultAllowed } from './anilist/adult';
import { listMangaLibrary } from '../db/manga';
import { sanitizeMangaPrefs } from '../shared/manga-api';
import { clampStaleThreshold, sanitizeStaleDismissals } from '../shared/stale';
import { app, BrowserWindow, dialog, ipcMain, screen, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isExtensionError } from '../shared/extension-api';
import type {
  ResolverAttemptInfo,
  ResolverFailureInfo
} from '../shared/ipc';
import { clampTimeoutMs as clampResolverTimeoutMs } from './resolver/driver';
import type { ResolveOptions } from './resolver/driver';
import type { ResolveResult } from './resolver/capture';
import {
  shouldResolveEmbed,
  streamKey,
  toFallbackStream,
  toResolvedStream
} from './resolver/integration';
import type {
  BookshelfInfo,
  ExtensionInfo,
  ExtensionPreview,
  LibraryEntryInfo,
  // the identity surface.
  AliasInfo,
  AliasStats,
  SourcesFindResult,
  TitleProgressRow,
  LibraryFieldsPatch,
  ProgressMapInfo,
  RecentSearch,
  SearchOptions,
  CrossSourceResults,
  BrowseTitlesOpts,
  BrowseTitlesResult,
  TagValuesResult,
  SettingsData,
  StorageInfo,
  TrayStatus,
  RemoteOverview,
  RemotePanelStatus,
  RemotePairingInfo,
  RemoteDeviceEntry,
  RemoteAddressesInfo,
  // one entry per anime — an add reports what it did.
  LibraryAddOutcome
} from '../shared/ipc';
import type {
  AnimeDetails,
  AnimeEntry,
  Episode,
  ExtensionProbeResult,
  RegistryEntry,
  Server,
  SourceHealth,
  Stream
} from '../shared/extension-api';
import { loadExtensions } from './extensions/loader';
import { setMediaHeaderSources } from './extensions/media-header-rules';
import { embedReferers } from './embed-referer';
import type { LoadedExtension, LoadedMangaExtension } from './extensions/loader';
import { probeExtension } from './extensions/probe';
import {
  learnServerNames,
  serverNamePriority,
  setServerNamePriority
} from './server-names';
import { sanitizeSourcePriority } from '../shared/source-priority';
import { browseTitles } from './anilist/browse';
import { asUserCall } from './anilist/client';
import { applyOfflineEvents } from './offline-sync';
import { getHandlerMap } from './ipc-registry';
import { createAutoShelfScheduler, runAutoShelves, stopAutoShelves } from './auto-shelves';
import { getTagValues } from './anilist/search';
import { setExtensionEnabled } from './extensions/registry';
import {
  bundledFolderNames,
  installUserExtension,
  isValidExtensionId,
  readUserRegistry,
  removeUserExtension
} from './extensions/user-extensions';
import { fetchExtensionSource } from './extensions/fetch';
import { emitEvent } from './events';
import {
  clampRemotePort,
  remoteModeOf,
  sanitizeRemoteExtraHosts
} from '../shared/remote';
import { loadSettings, saveSettings } from './settings';
import { setTitleLanguagePref, titleLanguage } from './anilist/normalize';
import { backfillLibraryVariants } from './anilist/variants';
import { sanitizeTitleLanguage } from '../shared/title-language';
import { runSelfTest, type SelfTestDeps } from './remote/selftest';
import type { SelfTestResult } from '../shared/selftest';
import { testMalConnection } from './mal';
import { cancelMalMatch, runMalMatch } from './mal/match';
import type { MalMatchProgress } from './mal/match';
// the Export page's AniList half.
import { collectAnilistPlan, runAnilistExport, ANILIST_ALL_STATUSES } from './anilist/export';
import { connectToAnilist } from './anilist/oauth';
import {
  clearAnilistDiscoverCache,
  currentSeasonKey,
  searchMalAnimes,
  discoverErrorText,
  detailVia,
  genreAnimeVia,
  genresVia,
  randomVia,
  recommendationsVia,
  relationsVia,
  seasonVia,
  scheduleVia,
  topVia,
  trailerVia,
  type RandomStatus
} from './mal/discover';
import { testAnilistConnection } from './anilist/client';
import { sanitizeAccentColor } from '../shared/accent';
import { sanitizeMalClientId } from '../shared/mal';
import { validOpening } from '../shared/opening';
import { clampUiScale } from '../shared/appearance';
import { kickEpisodeRefresh } from './refresh';
import { buildStatsSummary } from './stats';
import type { StatsSummary } from '../shared/stats';
import {
  addLibrary,
  clearProgress,
  createBookshelf,
  deleteBookshelf,
  getLibraryEntry,
  getProgress,
  getAnimeOpening,
  clearAnimeOpening,
  getLastGoodServer,
  setLastGoodServer,
  setAnimeOpening,
  listBookshelves,
  listLibrary,
  libraryVariantCandidates,
  isLibraryMedia,
  type LibraryMedia,
  markUpToWatched,
  removeLibrary,
  removeRecentSearch,
  recordRecentSearch,
  reorderBookshelves,
  renameBookshelf,
  saveProgress,
  setBookshelves,
  setEpisodeWatched,
  setLibraryStatus,
  setContinueHidden,
  updateLibraryFields,
  addLibraryTag,
  removeLibraryTag,
  listTags,
  listWatchEvents,
  clearWatchEvents,
  skipMalEntry,
  unskipMalEntry,
  upsertMalMap,
  type LibraryRow,
  type LibraryStatus,
  clearRecentSearches,
  listRecentSearches,
  getDb,
  getServerProtection,
  setServerProtection,
  getServerProtectionRemote,
  setServerProtectionRemote,
  listServerProtectionRemote,
  // per-server ad-free override (embed player control).
  getResolverOverride,
  setResolverOverride,
  clearResolverOverride,
  // the identity surface (aliases + title-keyed progress).
  addLibraryForTitle,
  attachAlias,
  listAliases,
  aliasOwner,
  getTitleProgress,
  saveTitleProgress,
  clearTitleProgress,
  libraryRowByAnilist
} from '../db/db';
import { getCurrentEmbed, setCurrentEmbed, wasHeaderApplied } from './embed-strict';
import { getDetail } from './anilist/discover';
import { fillerFor, type FillerAnswer } from './filler';
import { findTitleAliases, recordedAlias, resolveRowToAnilist } from './title-aliases';
import {
  effectiveProtectionLevel,
  effectiveRemoteProtection,
  isServerProtectionChoice,
  isRemoteProtectionChoice
} from '../shared/protection-level';
import { hostIsExempt } from './embed-guard';
import { hostOf } from './adblock/engine';
import { listMalReview } from './mal/review';
import { buildMalMangaXml, buildMalXml, collectExportRows } from './mal/export';
import {
  applyBackup,
  buildBackup,
  countsOfFile,
  readBackupFile,
  validateBackup
} from './backup';
import { extensionStats, sourceHealthReport } from './extensions/stats';
import {
  appVersions,
  buildEnvSnapshot,
  dbSnapshot,
  gpuInfo,
  systemParts
} from './diagnostics/snapshot';
import type { EnvSnapshot, ExtensionHealth, NetworkCheckResult, RemoteDiagnostics } from '../shared/diagnostics';
import { collectRemoteDiagnostics, type RawRejection } from './remote/diagnostics';
import { runNetworkChecks } from './diagnostics/checks';
import { fetchText } from './net/fetcher';
import { openInFileManager } from './platform';
import { clearLogs, clearMigrationBackups, storageSizes } from './storage';
import type { Logger } from './log/logger';
import type { CoverCache } from './covers';

export interface AppContext {
  dataDirPath: string;
  covers: CoverCache;
  extensionsRoot: string;
  logger: Logger;
  byId: Map<string, LoadedExtension>;
  loaded: LoadedExtension[];
  /** manga sources and the manga image cache, kept apart from anime. */
  mangaById: Map<string, LoadedMangaExtension>;
  mangaLoaded: LoadedMangaExtension[];
  mangaCache?: CoverCache;
  failures: Record<string, string>;
  registry: RegistryEntry[];
  /** app-internal sources (Downloads), kept in byId / mangaById across reloads */
  internalAnime?: LoadedExtension[];
  internalManga?: LoadedMangaExtension[];
  /** the download system (core/downloads/service.ts) */
  downloads?: import('./downloads/service').DownloadService;
  /** extension repositories */
  repos?: import('./extensions/repos').ExtensionRepos;
  /** reload the extension list in place (set by registerIpc) */
  applyReport?: (report: ReturnType<typeof loadExtensions>) => void;
  /** Called after settings are saved so main can react. */
  onSettingsSaved?: (settings: SettingsData) => void;
  /** Apply protection settings to the running adblock engine. */
  applyProtectionSettings?: (settings: SettingsData) => void;
  /** The current embed document changed. */
  onEmbedCurrentChanged?: () => void;
  /** Tray availability for the Settings UI. */
  trayStatus?: () => TrayStatus;
  /** Settings > Remote access panel deps. */
  remote?: RemotePanelDeps;
  /** Rejection ring + proxy counters for the diagnostics section. */
  remoteDiagnostics?: () => {
    rejections: RawRejection[];
    proxy: { active: number; issued: number; served: number; failed: number };
  };
  /** resolver failure memory + attempts (Settings UI).
   *  main.ts assigns the closures; the driver may not exist yet (headless
   *  resolver test), so every access is `?.` and falls back to empty. */
  resolver?: {
    failures: () => ResolverFailureInfo[];
    clearFailure: (serverKey: string) => void;
    attempts: () => ResolverAttemptInfo[];
    /** resolve an embed url (anime:stream integration). */
    resolve?: (url: string, opts?: ResolveOptions) => Promise<ResolveResult | undefined>;
    /** cancel an in-flight resolve by its ids-only key. */
    cancel?: (key: string) => void;
    /** mark a server failing after playback errors (6 h). */
    markFailing?: (serverKey: string) => void;
    /**
 * a resolved stream for a LOCAL (desktop) client,
     * re-issued as a signed loopback-proxy URL (the renderer's own session
     * cannot carry the capture session's cookies). Returns the rewritten
     * stream, or the input unchanged when the listener is unavailable.
     */
    rewriteDesktopStream?: (s: Stream) => Promise<Stream>;
  };
}

/** Backing services for the remote access panel, injected from main.ts. */
export interface RemotePanelDeps {
  status(): { running: boolean; port: number; error: string | null };
  /** Live open connections (Settings panel indicator). */
  connected(): number;
  pairing(): RemotePairingInfo | null;
  createPairing(): RemotePairingInfo;
  devices(): RemoteDeviceEntry[];
  revokeDevice(id: string): void;
  revokeAllDevices(): void;
  addresses(): Promise<RemoteAddressesInfo>;
  qr(url: string): Promise<string>;
}

/** Custom filter rules: string only, size limited to 10k chars. */
function sanitizeCustomRules(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.slice(0, 10_000);
}

/** Per-site "protection off": lowercase hostnames, deduped, capped at 100. */
function sanitizeProtectionOffSites(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const h = item.trim().toLowerCase();
    if (h && !out.includes(h) && out.length < 100) out.push(h);
  }
  return out;
}

/** Redacted remote access section for the environment snapshot. */
async function buildRemoteDiagnostics(ctx: AppContext): Promise<RemoteDiagnostics> {
  const settings = loadSettings(ctx.dataDirPath);
  const status =
    ctx.remote?.status() ?? { running: false, port: 0, error: null };
  let addresses: string[] = [];
  try {
    const a = await ctx.remote?.addresses();
    if (a) addresses = [...a.tailscale, ...a.lan];
  } catch {
    addresses = [];
  }
  let devices: Array<{ label: string; lastSeenAt: number | null }> = [];
  try {
    devices = (ctx.remote?.devices() ?? [])
      .filter((d) => !d.revoked)
      .map((d) => ({ label: d.label, lastSeenAt: d.lastSeenAt }));
  } catch {
    devices = [];
  }
  let rejections: RawRejection[] = [];
  let proxy = { active: 0, issued: 0, served: 0, failed: 0 };
  try {
    const d = ctx.remoteDiagnostics?.();
    if (d) {
      rejections = d.rejections;
      proxy = d.proxy;
    }
  } catch {
    // best effort: the counters are optional diagnostics
  }
  // the same self-test the Settings button runs, so a Diagnostics
  // screenshot answers on its own. Only when remote access is on: this
  // shells out to the tailscale CLI (3 s cap per probe), and with the feature
  // off there is nothing worth probing.
  let selftest: RemoteDiagnostics['selftest'];
  if (settings.remoteEnabled === true && ctx.remote) {
    try {
      const r = await runSelfTest(selfTestDeps(ctx));
      selftest = {
        at: r.at,
        server: r.server,
        checks: r.checks.map((c) => ({
          id: c.id,
          ok: c.ok,
          skipped: c.skipped,
          detail: c.detail
        })),
        urls: r.urls.map((u) => ({ label: u.label, url: u.url })),
        tailscale: r.tailscale
      };
    } catch {
      // diagnostics must never fail because a probe did
    }
  }
  return collectRemoteDiagnostics({
    enabled: settings.remoteEnabled === true,
    mode: remoteModeOf(settings.remoteMode),
    port: status.running ? status.port : clampRemotePort(settings.remotePort),
    running: status.running,
    addresses,
    devices,
    rejections,
    proxy,
    lastError: status.error,
    selftest
  });
}

/** shared deps for the self-test (IPC handler + diagnostics). */
function selfTestDeps(ctx: AppContext): SelfTestDeps {
  const s = loadSettings(ctx.dataDirPath);
  const rd = ctx.remote;
  if (!rd) throw new Error('Remote access is not available.');
  return {
    status: () => rd.status(),
    connected: () => rd.connected(),
    mode: () => remoteModeOf(s.remoteMode),
    rejections: () => ctx.remoteDiagnostics?.().rejections ?? [],
    addresses: () => rd.addresses()
  };
}


/** Loaded, or turned off by the user (an extension that is off is not loaded, and not broken). */
function extensionLoadedOrOff(ctx: AppContext, id: string): boolean {
  if (ctx.byId.has(id) || ctx.mangaById.has(id)) return true;
  return !ctx.failures[id] && ctx.registry.some((r) => r.folder === id && r.enabled === false);
}

/**
 * Store an extension file as a user extension: it is staged in a temp
 * folder, required and metadata-checked there, and only then moved into
 * <dataDir>/extensions/<id>/. A file that then fails to load is removed again.
 */
export function installSnapshot(
  ctx: AppContext,
  p: { fileContents: string; sourceUrl: string; rawUrl: string; repo?: string; expectId?: string; reload?: boolean }
): { id: string; name: string } {
  const staging = path.join(ctx.dataDirPath, 'extensions', '.install-tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  try {
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'index.js'), p.fileContents);
    let mod: unknown;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      mod = require(path.join(staging, 'index.js'));
    } catch (e) {
      throw new Error('The extension file failed to load: ' + (e instanceof Error ? e.message : String(e)));
    }
    if (!mod || typeof mod !== 'object') throw new Error('The extension file does not export an object.');
    const md = (mod as { metadata?: unknown }).metadata;
    if (!md || typeof md !== 'object') throw new Error('The extension has no metadata object.');
    const meta = md as { id?: unknown; name?: unknown; version?: unknown; type?: unknown };
    if (typeof meta.id !== 'string' || !isValidExtensionId(meta.id)) throw new Error('metadata.id must match [a-z0-9_-] so it can be installed.');
    if (p.expectId && meta.id !== p.expectId) throw new Error(`The file says it is "${meta.id}", the repository says "${p.expectId}". Not installed.`);
    if (bundledFolderNames(ctx.extensionsRoot).has(meta.id)) throw new Error('An extension with this id is already part of Sakuga.');
    const isManga = meta.type === 'manga' || typeof (mod as { getChapters?: unknown }).getChapters === 'function';
    const res = installUserExtension({
      dataDir: ctx.dataDirPath,
      extensionsRoot: ctx.extensionsRoot,
      id: meta.id,
      name: String(meta.name ?? meta.id),
      version: String(meta.version ?? ''),
      sourceUrl: p.sourceUrl,
      rawUrl: p.rawUrl,
      fileContents: p.fileContents,
      kind: isManga ? 'manga' : 'anime',
      ...(p.repo ? { repo: p.repo } : {})
    });
    if (!res.ok) throw new Error(res.message);
    // a batch reloads once at its end and checks every file then
    if (p.reload === false) return { id: meta.id, name: String(meta.name ?? meta.id) };
    const report = loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath);
    ctx.applyReport?.(report);
    if (!extensionLoadedOrOff(ctx, meta.id)) {
      removeUserExtension(ctx.dataDirPath, meta.id);
      ctx.applyReport?.(loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath));
      throw new Error((ctx.failures[meta.id] ? ctx.failures[meta.id] + ': ' : '') + 'the extension was stored but failed to load.');
    }
    return { id: meta.id, name: String(meta.name ?? meta.id) };
  } finally {
    try {
      delete require.cache[require.resolve(path.join(staging, 'index.js'))];
    } catch {
      /* never loaded */
    }
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function registerIpc(ctx: AppContext): void {
  // The title-language choice is read once here and after every
  // settings save: every AniList surface normalises through
  // core/anilist/normalize.ts, which holds the choice in one place.
  setTitleLanguagePref(loadSettings(ctx.dataDirPath).titleLanguage);
  // automatic AniList sync listens to the calls that change an entry.
  const autoSync = createAutoSync({
    dataDir: ctx.dataDirPath,
    log: (msg, data) => ctx.logger.info('anilist', msg, data)
  });
  addIpcDoneListener((channel, args) => autoSync.onCall(channel, args));
  ipcMain.handle('anilist:autosync:status', () => autoSync.status());
  // what a phone recorded offline, applied once it reconnects
  ipcMain.handle('offline:sync', (_e, events: unknown) => applyOfflineEvents(events, getHandlerMap()));

  // auto bookshelves by AniList genre (core/auto-shelves.ts). The
  // switch saves the setting and does the work at once (on: a pass; off:
  // undo); while on, library changes ask for a pass.
  const autoShelfOn = (media: LibraryMedia): boolean => {
    const s = loadSettings(ctx.dataDirPath);
    return media === 'manga' ? s.autoShelvesManga === true : s.autoShelvesAnime === true;
  };
  const autoShelves = createAutoShelfScheduler(autoShelfOn, (msg, data) => ctx.logger.info('shelves', msg, data));
  addIpcDoneListener((channel, args) => {
    if (channel === 'library:add' || channel === 'library:add:title') {
      autoShelves.request('anime');
      autoShelves.request('manga');
    } else if (channel === 'anilist:import' || channel === 'manga:library:add') {
      const o = (args?.[0] ?? {}) as { manga?: unknown };
      autoShelves.request(o.manga === true || channel === 'manga:library:add' ? 'manga' : 'anime');
      autoShelves.request('anime');
    }
  });
  for (const m of ['anime', 'manga'] as const) if (autoShelfOn(m)) autoShelves.request(m);
  ipcMain.handle('shelves:auto:set', async (_e, media: unknown, on: unknown) => {
    if (!isLibraryMedia(media)) throw new Error('Unknown media.');
    const s = loadSettings(ctx.dataDirPath);
    const key = media === 'manga' ? 'autoShelvesManga' : 'autoShelvesAnime';
    saveSettings(ctx.dataDirPath, { ...s, [key]: on === true });
    if (on === true) {
      const r = await runAutoShelves(media);
      return { on: true, ...r };
    }
    const r = stopAutoShelves(media);
    return { on: false, ...r };
  });
  // an AniList list into the library (own list, or public by name).
  ipcMain.handle('anilist:import', async (_e, opts: unknown) => {
    const o = (opts ?? {}) as { userName?: unknown; anime?: unknown; manga?: unknown; takeStatus?: unknown };
    const s = loadSettings(ctx.dataDirPath);
    const exp = Number(s.anilistExpiresAt ?? 0);
    const token = exp > 0 && exp < Date.now() ? '' : String(s.anilistToken ?? '');
    return await importFromAnilist(
      {
        userName: typeof o.userName === 'string' ? o.userName.slice(0, 60) : '',
        anime: o.anime !== false,
        manga: o.manga === true,
        takeStatus: o.takeStatus === true
      },
      token
    );
  });

  // the adult-titles choice from Settings, before any AniList call.
  {
    const s0 = loadSettings(ctx.dataDirPath);
    setAdultAllowed({ anime: s0.anilistAdult === true, manga: s0.mangaAdult === true });
  }
  /**
   * One place to apply a fresh loadExtensions() report, so no reload path can
 * forget a dependent refresh. the per-host media header rules are
   * rebuilt here as well (extension enable/disable/install/remove all change
   * which rules apply to a request).
   */
  ctx.applyReport = (r) => applyExtensionsReport(r);
  function applyExtensionsReport(report: ReturnType<typeof loadExtensions>): void {
    ctx.loaded = report.loaded;
    ctx.byId.clear();
    for (const ext of report.loaded) ctx.byId.set(ext.metadata.id, ext);
    for (const ext of ctx.internalAnime ?? []) ctx.byId.set(ext.metadata.id, ext);
    ctx.mangaLoaded = report.manga;
    ctx.mangaById.clear();
    for (const ext of report.manga) ctx.mangaById.set(ext.metadata.id, ext);
    for (const ext of ctx.internalManga ?? []) ctx.mangaById.set(ext.metadata.id, ext);
    ctx.registry = report.registry;
    ctx.failures = report.failures;
    setMediaHeaderSources(report.loaded);
  }

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: ctx.dataDirPath
  }));

  ipcMain.handle('diagnostics:snapshot', async (): Promise<EnvSnapshot> => {
    const sys = systemParts();
    let db: ReturnType<typeof getDb> | null = null;
    try {
      db = getDb();
    } catch {
      db = null;
    }
    const byFolder = new Map<string, LoadedExtension>();
    for (const l of ctx.loaded) if (l.folder) byFolder.set(l.folder, l);
    const stats = extensionStats();
    const source: 'bundled' | 'user' =
      path.resolve(ctx.extensionsRoot) ===
      path.resolve(path.join(ctx.dataDirPath, 'extensions'))
        ? 'user'
        : 'bundled';
    const extensions: ExtensionHealth[] = ctx.registry.map((reg) => {
      const ext = byFolder.get(reg.folder);
      const id = ext?.metadata.id ?? reg.folder;
      const st = stats[id];
      return {
        id,
        name: reg.name ?? null,
        version: reg.version ?? (ext ? String(ext.metadata.version ?? '') : null),
        source,
        enabled: reg.enabled,
        loaded: ext !== undefined,
        // why a listed source did not load (it then has no Browse row)
        loadError: ctx.failures[reg.folder] ?? null,
        calls: st?.calls ?? 0,
        errors: st?.errors ?? 0,
        avgMs: st?.avgMs ?? 0,
        lastError: st?.lastError ?? null,
        lastErrorAt: st?.lastErrorAt ?? null,
        lastSuccessAt: st?.lastSuccessAt ?? null
      };
    });
    const snap = buildEnvSnapshot({
      app: appVersions(app.getName(), app.getVersion()),
      os: sys.os,
      cpu: sys.cpu,
      memory: sys.memory,
      process: sys.process,
      systemUptimeSec: sys.systemUptimeSec,
      gpu: await gpuInfo(app),
      displays: screen.getAllDisplays().map((d) => ({
        width: d.size.width,
        height: d.size.height,
        scaleFactor: d.scaleFactor
      })),
      dataDir: ctx.dataDirPath,
      extensionsRoot: ctx.extensionsRoot,
      db: db ? dbSnapshot(db, ctx.dataDirPath) : null,
      settings: loadSettings(ctx.dataDirPath),
      extensions
    });
    snap.remote = await buildRemoteDiagnostics(ctx);
    return snap;
  });

  ipcMain.handle('diagnostics:network-checks', async (): Promise<NetworkCheckResult[]> => {
    const { malClientId } = loadSettings(ctx.dataDirPath);
    return runNetworkChecks({
      extensions: [...ctx.byId.values()].filter((x) => !(ctx.internalAnime ?? []).includes(x)),
      malClientId: malClientId ?? null,
      fetch: fetchText
    });
  });

  ipcMain.handle('diagnostics:logs', (_e, count: unknown) => {
    const n = typeof count === 'number' && count > 0 ? Math.min(Math.floor(count), 2000) : 500;
    return ctx.logger.ring().slice(-n);
  });

  ipcMain.handle('diagnostics:clear-logs', () => {
    ctx.logger.clear();
  });

  ipcMain.handle('app:open-logs-dir', () => {
    openInFileManager(ctx.logger.logsDir());
  });

  ipcMain.handle('diagnostics:save-report', async (e, content: unknown, name: unknown) => {
    const suggested =
      typeof name === 'string' && name.trim() ? name.trim() : 'sakuga-report.md';
    // Remote clients download the report from the returned content.
    if ((e as { remote?: boolean }).remote === true) {
      return {
        filename: suggested,
        mime: 'text/markdown',
        content: typeof content === 'string' ? content : String(content ?? '')
      };
    }
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const res = await dialog.showSaveDialog(win, {
      defaultPath: suggested,
      filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }]
    });
    if (res.canceled || !res.filePath) return null;
    if (typeof content === 'string') fs.writeFileSync(res.filePath, content);
    return res.filePath;
  });

  ipcMain.handle('extensions:list', (): ExtensionInfo[] => {
    const info: ExtensionInfo[] = [];
    const userMeta = new Map(
      readUserRegistry(ctx.dataDirPath).map((m) => [m.id, m] as const)
    );
    for (const ext of ctx.loaded) {
      info.push({
        id: ext.metadata.id,
        name: ext.metadata.name,
        version: String(ext.metadata.version ?? ''),
        baseUrl: ext.metadata.baseUrl,
        enabled: true,
        hasLatest: typeof ext.getLatest === 'function',
        audio: Array.isArray(ext.metadata.audio)
          ? ext.metadata.audio.filter((a): a is 'sub' | 'dub' => a === 'sub' || a === 'dub')
          : undefined,
        player: ext.metadata.player === 'app' || ext.metadata.player === 'site' || ext.metadata.player === 'mixed' ? ext.metadata.player : undefined,
        userInstalled: userMeta.has(ext.metadata.id),
        fromRepo: !!userMeta.get(ext.metadata.id)?.repo,
        sha256: userMeta.get(ext.metadata.id)?.sha256,
        sourceUrl: userMeta.get(ext.metadata.id)?.sourceUrl
      });
    }
    // this list is the ANIME sources (Browse rows, title matching
    // and the player read it); manga sources have their own channel
    // (manga:sources) and never appear here, loaded or not.
    for (const reg of ctx.registry) {
      if (ctx.byId.has(reg.folder) || ctx.mangaById.has(reg.folder) || reg.kind === 'manga') continue;
      info.push({
        id: reg.folder,
        name: reg.name || reg.folder,
        version: reg.version || '',
        baseUrl: '',
        enabled: reg.enabled,
        hasLatest: false,
        userInstalled: userMeta.has(reg.folder),
        fromRepo: !!userMeta.get(reg.folder)?.repo,
        sha256: userMeta.get(reg.folder)?.sha256,
        sourceUrl: userMeta.get(reg.folder)?.sourceUrl,
        loadError: ctx.failures[reg.folder]
      });
    }
    return info;
  });

  ipcMain.handle('extensions:setEnabled', (_e, id: string, enabled: boolean) => {
    // The renderer passes the extension id; state is keyed by folder, so
    // resolve id -> folder for loaded extensions.
    const known = ctx.byId.get(id) ?? ctx.mangaById.get(id);
    const folder = known?.folder ?? id;
    // the user's choice is stored in the data dir, never the repo.
    setExtensionEnabled(ctx.dataDirPath, folder, enabled);
    // Reload in place so list/search reflect the toggle without a restart.
    const report = loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath);
    applyExtensionsReport(report);
  });

  // User-installed extensions only. Remote clients can never
  // reach this channel: 'extensions:remove' is denied in the remote channel
  // policy (core/remote/policy.ts) and the policy test keeps it that way.
  ipcMain.handle('extensions:remove', (_e, id: string): void => {
    const res = removeUserExtension(ctx.dataDirPath, String(id));
    if (!res.ok) throw new Error(res.message);
    const report = loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath);
    applyExtensionsReport(report);
  });

  // download rules. The URL is fetched exactly once, in the
  // main process, and the returned bytes are the snapshot the user reviews.
  // Nothing is written and no extension code runs here (5d installs only
  // after the final confirmation). Remote clients can never reach this
  // channel: the 'extensions:install' deny prefix in core/remote/policy.ts
  // covers it, and the policy test keeps it that way.
  ipcMain.handle(
    'extensions:install:preview',
    async (_e, url: string): Promise<ExtensionPreview> => {
      const res = await fetchExtensionSource(String(url ?? ''));
      if (!res.ok) throw new Error(res.message);
      return {
        sourceUrl: String(url ?? ''),
        rawUrl: res.rawUrl,
        size: res.size,
        sha256: res.sha256,
        redirects: res.redirects,
        source: res.fileContents
      };
    }
  );

  // install only after the renderer's final confirmation.
  // The bytes must still hash to the previewed SHA-256. Remote clients can
  // never reach this channel: the 'extensions:install' deny prefix in
  // core/remote/policy.ts covers it.
  ipcMain.handle(
    'extensions:install:confirm',
    (
      _e,
      p: {
        sourceUrl: string;
        rawUrl: string;
        sha256: string;
        fileContents: string;
      }
    ): { id: string; name: string } => {
      const fileContents = typeof p?.fileContents === 'string' ? p.fileContents : '';
      const sha = crypto.createHash('sha256').update(fileContents, 'utf8').digest('hex');
      if (sha !== String(p?.sha256 ?? '')) {
        throw new Error('The file changed since the preview. Preview again.');
      }
      return installSnapshot(ctx, { fileContents, sourceUrl: String(p?.sourceUrl ?? ''), rawUrl: String(p?.rawUrl ?? '') });
    }
  );

  // ---- extension repositories (core/extensions/repos.ts) ----
  // Phones cannot reach these: the 'repos:' channels are denied in the
  // remote policy.
  const repos = ctx.repos;
  if (repos) {
    const reposState = () => ({
      repos: repos.list().map((r) => ({
        url: r.url,
        official: r.official,
        name: r.index?.name ?? '',
        count: r.index?.extensions.length ?? 0,
        error: r.error,
        checkedAt: r.checkedAt
      })),
      rows: repos.rows(),
      autoUpdate: loadSettings(ctx.dataDirPath).extensionAutoUpdate === true,
      sourcesDismissed: loadSettings(ctx.dataDirPath).sourcesPromptDismissed === true,
      usedIds: usedSourceIds(),
      installedIds: [...ctx.byId.keys(), ...ctx.mangaById.keys()]
    });
    ipcMain.handle('repos:state', () => reposState());
    ipcMain.handle('repos:refresh', async () => {
      await repos.refresh();
      emitEvent('repos:changed', null, { desktopOnly: true });
      return reposState();
    });
    ipcMain.handle('repos:add', async (_e, url: unknown) => {
      const u = repos.addRepo(String(url ?? ''));
      await repos.refresh(u);
      return reposState();
    });
    ipcMain.handle('repos:remove', (_e, url: unknown) => {
      repos.removeRepo(String(url ?? ''));
      return reposState();
    });
    // download and check one extension; the code is shown before it is stored
    ipcMain.handle('repos:preview', async (_e, repo: unknown, id: unknown) => {
      const got = await repos.download(String(repo ?? ''), String(id ?? ''));
      return {
        repo: String(repo),
        id: got.ext.id,
        name: got.ext.name,
        version: got.ext.version,
        size: got.ext.size,
        sha256: got.ext.sha256,
        official: got.official,
        changes: got.ext.changes,
        source: got.text
      };
    });
    // install (or update) from a repository; each item is downloaded and
    // checked again, so nothing the index does not vouch for is stored
    ipcMain.handle('repos:install', async (_e, items: unknown) => {
      const list = (Array.isArray(items) ? items : []).slice(0, 50) as Array<{ repo?: unknown; id?: unknown }>;
      const out: Array<{ id: string; ok: boolean; message?: string }> = [];
      for (const it of list) {
        const repo = String(it?.repo ?? '');
        const id = String(it?.id ?? '');
        try {
          const got = await repos.download(repo, id);
          installSnapshot(ctx, { fileContents: got.text, sourceUrl: got.ext.url, rawUrl: got.ext.url, repo, expectId: got.ext.id, reload: false });
          out.push({ id, ok: true });
        } catch (e) {
          out.push({ id, ok: false, message: e instanceof Error ? e.message : String(e) });
        }
      }
      // one reload for the batch; a stored file that does not load is removed again
      applyExtensionsReport(loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath));
      const broken = out.filter((o) => o.ok && !extensionLoadedOrOff(ctx, o.id));
      for (const b of broken) {
        removeUserExtension(ctx.dataDirPath, b.id);
        b.ok = false;
        b.message = (ctx.failures[b.id] ? ctx.failures[b.id] + ': ' : '') + 'the extension was stored but failed to load.';
      }
      if (broken.length) applyExtensionsReport(loadExtensions(ctx.extensionsRoot, 30000, ctx.dataDirPath));
      emitEvent('repos:changed', null, { desktopOnly: true });
      return out;
    });
    ipcMain.handle('repos:settings', (_e, patch: unknown) => {
      const p = (patch ?? {}) as { autoUpdate?: unknown; sourcesDismissed?: unknown };
      const s = loadSettings(ctx.dataDirPath);
      saveSettings(ctx.dataDirPath, {
        ...s,
        ...(p.autoUpdate !== undefined ? { extensionAutoUpdate: p.autoUpdate === true } : {}),
        ...(p.sourcesDismissed !== undefined ? { sourcesPromptDismissed: p.sourcesDismissed === true } : {})
      });
      return reposState();
    });
  }

  // ---- source health ----
  ipcMain.handle(
    'extensions:health',
    (): Record<string, SourceHealth> => sourceHealthReport()
  );

  // "Test this source": one search probe plus a getLatest probe when the
  // source has one. Both legs run through the wrapped extension, so they
  // also count toward the rolling health window.
  ipcMain.handle(
    'extensions:test',
    async (_e, id: string): Promise<ExtensionProbeResult> => {
      const ext = ctx.byId.get(String(id));
      if (!ext) {
        ctx.logger.warn('ipc', 'extensions:test: unknown source', {
          id: String(id)
        });
        throw new Error('This source is not loaded.');
      }
      const result = await probeExtension(ext);
      const allFailed =
        !result.search.ok && !(result.getLatest !== null && result.getLatest.ok);
      if (allFailed) {
        ctx.logger.warn(
          'ipc',
          `extensions:test: probe failed for ${ext.metadata.id}`,
          {
            id: ext.metadata.id,
            search: result.search.error,
            getLatest: result.getLatest ? result.getLatest.error : null
          }
        );
      }
      return result;
    }
  );

  ipcMain.handle(
    //, re-typed in the same commit its consumer stopped using
    // it: the grid asks AniList for TITLES. What a title can be played from is
    // the title page's question, answered when the row is opened.
    'browse:search',
    async (_e, opts: BrowseTitlesOpts): Promise<BrowseTitlesResult> => {
      const filters = (opts.filters ?? null) as SearchFilterInput | null;
      // the dub filter asks the English dub list (core/dubs.ts), never
      // a source; the page cannot send ids of its own.
      if (filters) delete filters.dubIds;
      if (filters && (filters.dub === 'dub' || filters.dub === 'nodub') && opts.media !== 'MANGA') {
        const list = await getDubList(ctx.dataDirPath);
        if (!list) {
          return {
            entries: [],
            hasNextPage: false,
            error: 'The English dub list could not be downloaded, so the Dub filter cannot be applied right now. Set Dub to Any, or try again later.',
            rejected: []
          };
        }
        filters.dubIds = list.ids;
      }
      return await browseTitles({
        query: String(opts.query ?? ''),
        page: Number(opts.page ?? 1),
        sort: opts.sort ?? null,
        filters,
        altNames: Array.isArray(opts.altNames) ? opts.altNames : undefined,
        media: opts.media === 'MANGA' ? 'MANGA' : 'ANIME'
      });
    }
  );
  // the sites for Advanced: Streaming on / Readable on.
  ipcMain.handle('search:link-sources', async (_e, media: unknown): Promise<LinkSourceInfo[]> => {
    const list = await getLinkSources(media === 'MANGA' || media === 'manga' ? 'MANGA' : 'ANIME');
    if (list === null) throw new Error('AniList is not answering right now.');
    return list;
  });

  // the cross-source search keeps existing — it is the
  // fallback for the titles nothing matched, and the library's "also
  // available on". Its rows are per-source and are never presented as a match.
  ipcMain.handle(
    'sources:search',
    async (_e, opts: SearchOptions): Promise<CrossSourceResults> => {
      const targets = ctx.loaded.filter((ext) => {
        if (!opts.extensionIds || opts.extensionIds.length === 0) return true;
        return opts.extensionIds.includes(ext.metadata.id);
      });
      const byExtension: CrossSourceResults['byExtension'] = {};
      const errors: CrossSourceResults['errors'] = {};
      const results = await Promise.all(
        targets.map(async (ext) => {
          const res = await ext.search(opts.query, opts.page);
          return { id: ext.metadata.id, res };
        })
      );
      for (const { id, res } of results) {
        if (isExtensionError(res)) errors[id] = res.message;
        else byExtension[id] = res;
      }
      return { byExtension, errors };
    }
  );

  // the Search section's Tags values. One small request for
  // the provider's own tag names (cached in core/anilist/search.ts for an hour
  // like the genre list); the UI never offers a tag that is not in here, so a
  // typo cannot answer with an empty grid. The answer is structured rather than
  // thrown because a phone's Search section keeps working when AniList is down
  // — it shows the reason and the rest of the grid stays.
  ipcMain.handle(
    'search:tag-values',
    async (): Promise<TagValuesResult> => {
      const values = await getTagValues();
      return values === null
        ? { values: [], error: 'Anime data is unavailable right now.' }
        : { values, error: null };
    }
  );

  // Per-source latest feed for the Browse rows. One call per source so a
  // failing source only affects its own row; page is validated >= 1.
  ipcMain.handle(
    'browse:latest',
    async (_e, extensionId: string, page: number): Promise<AnimeEntry[]> => {
      const ext = requireExt(ctx, extensionId);
      if (typeof ext.getLatest !== 'function') {
        throw new Error('This source has no latest feed.');
      }
      const p = Number.isInteger(page) && page > 0 ? page : 1;
      const res = await ext.getLatest(p);
      if (isExtensionError(res)) throw new Error(res.message);
      return res;
    }
  );

  // ---- recent searches ----
  // each media keeps its own (the last argument names it).
  const searchMedia = (v: unknown): 'anime' | 'manga' => (v === 'manga' ? 'manga' : 'anime');
  ipcMain.handle('searches:record', (_e, query: string, media?: unknown): void => {
    recordRecentSearch(String(query), searchMedia(media));
  });
  ipcMain.handle(
    'searches:list',
    (_e, a?: unknown, b?: unknown): RecentSearch[] =>
      // (media) from the app's own pages; (limit, media) is accepted too
      typeof a === 'string'
        ? listRecentSearches(10, searchMedia(a))
        : listRecentSearches(typeof a === 'number' ? a : 10, searchMedia(b))
  );
  ipcMain.handle('searches:remove', (_e, query: string, media?: unknown): void => {
    removeRecentSearch(String(query), searchMedia(media));
  });
  ipcMain.handle('searches:clear', (_e, media?: unknown): void => {
    clearRecentSearches(searchMedia(media));
  });

  ipcMain.handle(
    'anime:details',
    async (_e, extensionId: string, animeId: string): Promise<AnimeDetails> => {
      const res = await requireExt(ctx, extensionId).getDetails(animeId);
      if (isExtensionError(res)) throw new Error(res.message);
      return res;
    }
  );

  ipcMain.handle(
    'anime:episodes',
    async (_e, extensionId: string, animeId: string): Promise<Episode[]> => {
      const res = await requireExt(ctx, extensionId).getEpisodes(animeId);
      if (isExtensionError(res)) throw new Error(res.message);
      return res;
    }
  );

  ipcMain.handle(
    'anime:servers',
    async (_e, extensionId: string, episodeId: string): Promise<Server[]> => {
      const res = await requireExt(ctx, extensionId).getServers(episodeId);
      if (isExtensionError(res)) throw new Error(res.message);
      learnServerNames(res.map((s) => s.name));
      return res;
    }
  );

  // Learned server-name priority: the renderer reads it to
  // order server buttons and fallbacks; the list is learned
  // automatically in the anime:servers handler above.
  ipcMain.handle('servers:priority', (): string[] => serverNamePriority());
  ipcMain.handle('servers:priority:set', (_e, names: unknown): void => {
    const clean: string[] = [];
    if (Array.isArray(names)) {
      for (const n of names) {
        if (typeof n === 'string' && n.trim() !== '' && !clean.includes(n.trim()))
          clean.push(n.trim());
        if (clean.length >= 200) break;
      }
    }
    setServerNamePriority(clean);
  });

  // stream:get takes ids only — the resolver opens the URL
  // the extension's getStream() returns; a client can never pass a URL
  // (asserted in tests/resolver-stream.test.ts).
  ipcMain.handle(
    'anime:stream',
    async (_e, extensionId: string, serverId: string): Promise<Stream> => {
      if (typeof extensionId !== 'string' || extensionId === '')
        throw new Error('stream:get takes ids only');
      if (typeof serverId !== 'string' || serverId === '')
        throw new Error('stream:get takes ids only');
      const ext = requireExt(ctx, extensionId);
      const res = await ext.getStream(serverId);
      if (isExtensionError(res)) throw new Error(res.message);
      const stream = res;
      // an embed whose source declares a Referer gets it on
      // its document request (the desktop window is file:// and sends none).
      if (stream.type === 'embed' && stream.headers?.Referer) {
        embedReferers.remember(stream.url, stream.headers.Referer, ext.metadata.baseUrl);
      }
      const s = loadSettings(ctx.dataDirPath);
      const key = streamKey(extensionId, serverId);
      const remembered = (ctx.resolver?.failures() ?? []).some(
        (f) => f.serverKey === key
      );
      const isRemote = (_e as { remote?: boolean }).remote === true;
      const override = getResolverOverride(key);
      if (
        !shouldResolveEmbed(
          stream.type,
          s.embedResolver,
          isRemote,
          remembered,
          override
        )
      )
        return stream;
      const resolve = ctx.resolver?.resolve;
      if (!resolve) return stream;
      const rr = await resolve(stream.url, {
        serverKey: key,
        referer: ext.metadata.baseUrl || undefined,
        timeoutMs: s.resolverTimeoutMs,
        cancelKey: key
      });
      if (!rr) return stream;
      if ('failed' in rr) return toFallbackStream(stream, rr.failed);
      const out = toResolvedStream(rr, stream.url);
      // a desktop client cannot carry the capture session's
      // cookies, so the stream is re-issued as a signed loopback-proxy URL
      // (main wires the listener). Phones keep the relative /proxy/ URLs the
      // remote layer rewrites for them.
      if (!isRemote && ctx.resolver?.rewriteDesktopStream) {
        return ctx.resolver.rewriteDesktopStream(out);
      }
      return out;
    }
  );

  // cancel an in-flight ad-free resolve (client navigated
  // away or pressed "use the player page"). ids only — the key is derived
  // from (extensionId, serverId), never a URL.
  ipcMain.handle(
    'stream:cancel',
    (_e, extensionId: unknown, serverId: unknown): void => {
      if (typeof extensionId !== 'string' || typeof serverId !== 'string')
        return;
      ctx.resolver?.cancel?.(streamKey(extensionId, serverId));
    }
  );

  // a resolved stream failed to play on the client (fatal
  // manifest or segment error twice) -> mark the server as failing for 6 h
  // so auto-resolve skips it. ids only, like stream:cancel.
  ipcMain.handle(
    'resolver:mark-failure',
    (_e, extensionId: unknown, serverId: unknown): void => {
      if (typeof extensionId !== 'string' || extensionId === '') return;
      if (typeof serverId !== 'string' || serverId === '') return;
      ctx.resolver?.markFailing?.(streamKey(extensionId, serverId));
    }
  );

  // per-server ad-free override. The embed player view has a
  // small "Ad-free: auto/on/off" control (desktop + phone). The override
  // wins over the client scope and the failure memory, but a global "off"
  // still disables the resolver everywhere. ids only (serverKey = ext::server).
  ipcMain.handle(
    'resolver:override-get',
    (_e, serverKey: unknown): boolean | null => {
      if (typeof serverKey !== 'string' || serverKey === '') return null;
      return getResolverOverride(serverKey);
    }
  );
  ipcMain.handle(
    'resolver:override-set',
    (_e, serverKey: unknown, value: unknown): void => {
      if (typeof serverKey !== 'string' || serverKey === '') return;
      if (value === null) {
        clearResolverOverride(serverKey);
      } else if (typeof value === 'boolean') {
        setResolverOverride(serverKey, value);
      }
    }
  );
  // The remembered failure for ONE server (6 h window), or null. Read from
  // the same TTL-filtered list the anime:stream decision uses, so the player
  // can never show a state the decision would ignore.
  ipcMain.handle(
    'resolver:failure',
    (_e, serverKey: unknown): ResolverFailureInfo | null => {
      if (typeof serverKey !== 'string' || serverKey === '') return null;
      return (
        (ctx.resolver?.failures() ?? []).find((f) => f.serverKey === serverKey) ??
        null
      );
    }
  );

  // Last-good server per source: the player records a server once
  // a stream actually starts, and reads it back to order fallback attempts.
  ipcMain.handle('play:lastGoodGet', (_e, sourceId: unknown): string | null => {
    if (typeof sourceId !== 'string' || sourceId === '') return null;
    return getLastGoodServer(sourceId);
  });
  ipcMain.handle(
    'play:lastGoodSet',
    (_e, sourceId: unknown, serverId: unknown): void => {
      if (typeof sourceId !== 'string' || sourceId === '') return;
      if (typeof serverId !== 'string' || serverId === '') return;
      setLastGoodServer(sourceId, serverId);
    }
  );

  // Opening-skip timestamps per anime: the player marks the
  // start/end of the opening with the current playback time and shows a
  // skip control while playback is inside the stored range.
  ipcMain.handle(
    'skip:times',
    async (_e, malId: unknown, episode: unknown, duration: unknown) =>
      await getSkipTimes(Number(malId), Number(episode), Number(duration) || 0)
  );
  ipcMain.handle(
    'opening:get',
    (_e, sourceId: unknown, animeId: unknown) => {
      if (typeof sourceId !== 'string' || sourceId === '') return null;
      if (typeof animeId !== 'string' || animeId === '') return null;
      return getAnimeOpening(sourceId, animeId);
    }
  );
  ipcMain.handle(
    'opening:set',
    (
      _e,
      sourceId: unknown,
      animeId: unknown,
      start: unknown,
      end: unknown
    ): void => {
      if (typeof sourceId !== 'string' || sourceId === '') return;
      if (typeof animeId !== 'string' || animeId === '') return;
      const s = typeof start === 'number' ? start : Number.NaN;
      const e = typeof end === 'number' ? end : Number.NaN;
      if (!validOpening(s, e)) return;
      setAnimeOpening(sourceId, animeId, s, e);
    }
  );
  ipcMain.handle(
    'opening:clear',
    (_e, sourceId: unknown, animeId: unknown): void => {
      if (typeof sourceId !== 'string' || sourceId === '') return;
      if (typeof animeId !== 'string' || animeId === '') return;
      clearAnimeOpening(sourceId, animeId);
    }
  );

  ipcMain.handle('settings:get', (): SettingsData => {
    return loadSettings(ctx.dataDirPath);
  });

  ipcMain.handle('settings:save', (_e, settings: SettingsData) => {
    // Never persist anything but a valid user-supplied ID (or null) and a
    // valid 6-digit hex accent (or null = default red).
    const clean: SettingsData = {
      ...settings,
      restoreLastPage: settings.restoreLastPage !== false,
      sourcePriority: sanitizeSourcePriority(settings.sourcePriority),
      subDubPreference:
        settings.subDubPreference === 'sub' || settings.subDubPreference === 'dub'
          ? settings.subDubPreference
          : 'none',
      coverCacheSizeMB: clampCoverCacheSize(settings.coverCacheSizeMB),
      mangaLanguages: sanitizeMangaPrefs({ languages: settings.mangaLanguages }).languages,
      mangaAdult: settings.mangaAdult === true,
      anilistAdult: settings.anilistAdult === true,
      titleLanguage: sanitizeTitleLanguage(settings.titleLanguage),
      anilistAutoSync: settings.anilistAutoSync === true,
      autoShelvesAnime: settings.autoShelvesAnime === true,
      autoShelvesManga: settings.autoShelvesManga === true,
      // folders are set by the Downloads page's picker, never by a save
      // from another page that may hold an older copy
      downloadFolders: loadSettings(ctx.dataDirPath).downloadFolders ?? [],
      downloadDefaultFolder: loadSettings(ctx.dataDirPath).downloadDefaultFolder ?? null,
      mangaCacheSizeMB: numSetting(settings.mangaCacheSizeMB, 200, 20000, 1024),
      mangaCacheAutoClear: settings.mangaCacheAutoClear !== false,
      readerWidth: numSetting(settings.readerWidth, 480, 1600, 900),
      readerGap: settings.readerGap === true,
      uiScale: clampUiScale(settings.uiScale),
      reduceMotion:
        settings.reduceMotion === true || settings.reduceMotion === false
          ? settings.reduceMotion
          : null,
      showTrayIcon: settings.showTrayIcon === true,
      closeToTray: settings.closeToTray === true,
      notifyNewEpisodes: settings.notifyNewEpisodes === true,
      notificationIntervalMinutes: clampNotificationInterval(settings.notificationIntervalMinutes),
      notifyOnlyWatching: settings.notifyOnlyWatching !== false,
      notifyOnlyFavorites: settings.notifyOnlyFavorites === true,
      malClientId: sanitizeMalClientId(settings.malClientId ?? null),
      accentColor: sanitizeAccentColor(settings.accentColor ?? null),
      autoServerFallback: settings.autoServerFallback !== false,
      preferAdFreeServers: settings.preferAdFreeServers !== false,
      autoSkipOpenings: settings.autoSkipOpenings === true,
      autoSkipEndings: settings.autoSkipEndings === true,
      alwaysResume: settings.alwaysResume === true,
      showFavoritesFirst: settings.showFavoritesFirst !== false,
      staleThresholdDays: clampStaleThreshold(settings.staleThresholdDays),
      staleDismissals: sanitizeStaleDismissals(settings.staleDismissals),
      playerVolume: numSetting(settings.playerVolume, 0, 1, 1),
      playerMuted: settings.playerMuted === true,
      playerSpeed: numSetting(settings.playerSpeed, 0.5, 2, 1),
      blockAdsInEmbeds: settings.blockAdsInEmbeds !== false,
      blockEmbedPopups: settings.blockEmbedPopups !== false,
      embedProtectionLevel:
        settings.embedProtectionLevel === 'strict' ? 'strict' : 'standard',
      clearEmbedStorageOnExit: settings.clearEmbedStorageOnExit !== false,
      embedResolver:
        settings.embedResolver === 'always' || settings.embedResolver === 'off'
          ? settings.embedResolver
          : 'auto',
      resolverTimeoutMs: clampResolverTimeoutMs(settings.resolverTimeoutMs),
      customFilterRules: sanitizeCustomRules(settings.customFilterRules),
      protectionOffSites: sanitizeProtectionOffSites(settings.protectionOffSites),
      remoteEnabled: settings.remoteEnabled === true,
      remoteMode: remoteModeOf(settings.remoteMode),
      remotePort: clampRemotePort(settings.remotePort),
      remoteKeepAwake: settings.remoteKeepAwake === true,
      remoteExtraHosts: sanitizeRemoteExtraHosts(settings.remoteExtraHosts)
    };
    saveSettings(ctx.dataDirPath, clean);
    // the adult-titles choice takes effect on the next request.
    setAdultAllowed({ anime: clean.anilistAdult === true, manga: clean.mangaAdult === true });
    // the title-language choice takes effect on the next request
    // too: every AniList surface normalises through core/anilist/normalize.ts.
    setTitleLanguagePref(clean.titleLanguage);
    // Main-process reactions (tray) run after the save.
    ctx.onSettingsSaved?.(clean);
    ctx.applyProtectionSettings?.(clean);
  });

  // ---- Ad-free playback resolver ----
  // The Settings section reads the resolver's 6-hour failure memory and the
  // last 10 attempts. Desktop only: the remote policy denies all three
  // channels (core/remote/policy.ts).
  ipcMain.handle('resolver:failures', (): ResolverFailureInfo[] => {
    return ctx.resolver?.failures() ?? [];
  });
  ipcMain.handle('resolver:clear-failure', (_e, serverKey: unknown): void => {
    if (typeof serverKey !== 'string' || serverKey === '') return;
    ctx.resolver?.clearFailure(serverKey);
  });
  ipcMain.handle('resolver:attempts', (): ResolverAttemptInfo[] => {
    return ctx.resolver?.attempts() ?? [];
  });

  // ---- Remote access panel ----
  // Main.ts assigns ctx.remote AFTER registerIpc() runs, so the
  // panel handlers resolve the deps lazily at invoke time.
  const requireRemoteDeps = (): RemotePanelDeps => {
    const rd = ctx.remote;
    if (!rd) throw new Error('Remote access is not available.');
    return rd;
  };
  ipcMain.handle('remote:status', (): RemotePanelStatus => {
      const remoteDeps = requireRemoteDeps();
      const st = remoteDeps.status();
      return {
        ...st,
        connected: remoteDeps.connected(),
        deviceCount: remoteDeps.devices().filter((d) => !d.revoked).length
      };
    });
    ipcMain.handle('remote:overview', async (): Promise<RemoteOverview> => {
      const remoteDeps = requireRemoteDeps();
      const st = remoteDeps.status();
      const devices = remoteDeps.devices();
      return {
        status: {
          ...st,
          connected: remoteDeps.connected(),
          deviceCount: devices.filter((d) => !d.revoked).length
        },
        addresses: await remoteDeps.addresses(),
        pairing: remoteDeps.pairing(),
        devices
      };
    });
    ipcMain.handle('remote:pairing', () => requireRemoteDeps().pairing());
    ipcMain.handle('remote:pairing-start', () => requireRemoteDeps().createPairing());
    ipcMain.handle('remote:devices', () => requireRemoteDeps().devices());
    ipcMain.handle('remote:device-revoke', (_e, id: unknown) => {
      if (typeof id !== 'string' || id === '' || id.length > 64) {
        throw new Error('Invalid device.');
      }
      requireRemoteDeps().revokeDevice(id);
    });
    ipcMain.handle('remote:devices-revoke-all', () => {
      requireRemoteDeps().revokeAllDevices();
    });
    ipcMain.handle('remote:addresses', () => requireRemoteDeps().addresses());
    /*
 * connection self-test (Settings > Remote access, Diagnostics).
     * Classified 'deny' in core/remote/policy.ts, so a paired phone can never
     * reach it: it probes this machine's own network state, which is not
     * something a remote client should be able to ask for. Its NAME is listed
     * in shared/bridge-channels.ts (like remote:status / remote:devices) so
     * the desktop method surface stays one generated list - the deny rule, not
     * a missing name, is what keeps it off the phone.
     */
    ipcMain.handle('remote:selftest', async (): Promise<SelfTestResult> => {
      return runSelfTest(selfTestDeps(ctx));
    });
    ipcMain.handle('remote:qr', (_e, url: unknown) => {
      if (
        typeof url !== 'string' ||
        url === '' ||
        url.length > 1024 ||
        !/^https?:\/\//i.test(url)
      ) {
        throw new Error('Invalid URL.');
      }
      return requireRemoteDeps().qr(url);
    });

  // ---- Embedded player protection ----
  ipcMain.handle('embed:setCurrent', (_e, embed: unknown): void => {
    if (embed !== null && typeof embed === 'object') {
      const e = embed as { url?: unknown; serverKey?: unknown };
      if (
        typeof e.url === 'string' &&
        e.url !== '' &&
        typeof e.serverKey === 'string' &&
        e.serverKey !== ''
      ) {
        setCurrentEmbed({ url: e.url, serverKey: e.serverKey });
        ctx.onEmbedCurrentChanged?.();
        return;
      }
    }
    setCurrentEmbed(null);
    ctx.onEmbedCurrentChanged?.();
  });

  ipcMain.handle(
    'embed:protection',
    (e): {
      url: string | null;
      serverKey: string | null;
      level: 'standard' | 'strict' | 'off' | 'sandboxed';
      headerApplied: boolean;
    } => {
      const remote = (e as { remote?: boolean }).remote === true;
      const embed = getCurrentEmbed();
      if (embed === null) {
        return {
          url: null,
          serverKey: null,
          level: remote ? 'sandboxed' : 'off',
          headerApplied: false
        };
      }
      if (remote) {
        // the Electron guard / strict header never run for remote
        // clients; the browser enforces the iframe sandbox instead.
        const level = effectiveRemoteProtection(
          getServerProtectionRemote(embed.serverKey)
        );
        return {
          url: embed.url,
          serverKey: embed.serverKey,
          level,
          headerApplied: false
        };
      }
      const s = loadSettings(ctx.dataDirPath);
      const hostOff = hostIsExempt(
        hostOf(embed.url),
        new Set(s.protectionOffSites ?? [])
      );
      const level = effectiveProtectionLevel(
        hostOff,
        getServerProtection(embed.serverKey),
        s.embedProtectionLevel
      );
      return {
        url: embed.url,
        serverKey: embed.serverKey,
        level,
        headerApplied: wasHeaderApplied()
      };
    }
  );

  ipcMain.handle(
    'server-protection:set',
    (
      _e,
      serverKey: unknown,
      level: unknown,
      host?: unknown,
      scope?: unknown
    ): { ok: boolean; reason?: string } => {
      if (typeof serverKey !== 'string' || serverKey === '') {
        return { ok: false, reason: 'bad server key' };
      }
      if (scope === 'remote') {
        // the remote choice ('sandboxed' | 'off') lives in its own
        // table so phone and desktop never affect each other; the desktop
        // guard/settings logic below must not run.
        if (!isRemoteProtectionChoice(level)) {
          return { ok: false, reason: 'bad level' };
        }
        setServerProtectionRemote(serverKey, level);
        return { ok: true };
      }
      if (!isServerProtectionChoice(level)) {
        return { ok: false, reason: 'bad level' };
      }
      setServerProtection(serverKey, level);
      // "Off for this site" is remembered per host in the settings list so
      // the exemption survives across episodes; leaving 'off' removes the
      // host again.
      if (typeof host === 'string') {
        const h = host.trim().toLowerCase();
        if (h !== '') {
          const s = loadSettings(ctx.dataDirPath);
          const sites = s.protectionOffSites ?? [];
          const has = sites.includes(h);
          if (level === 'off' && !has && sites.length < 100) {
            saveSettings(ctx.dataDirPath, {
              ...s,
              protectionOffSites: [...sites, h]
            });
            ctx.applyProtectionSettings?.(loadSettings(ctx.dataDirPath));
          } else if (level !== 'off' && has) {
            saveSettings(ctx.dataDirPath, {
              ...s,
              protectionOffSites: sites.filter((x) => x !== h)
            });
            ctx.applyProtectionSettings?.(loadSettings(ctx.dataDirPath));
          }
        }
      }
      return { ok: true };
    }
  );

  // remembered per-server REMOTE protection choices (the phone's
  // Settings "Privacy and Ads" list).
  ipcMain.handle(
    'server-protection:remote:list',
    (): Array<{
      serverKey: string;
      level: string;
      updatedAt: number;
    }> => listServerProtectionRemote()
  );

  // Anime metadata. Provider chain: AniList first, the official
  // MyAnimeList API second (Client ID from saved settings only — the renderer
  // can never inject one), and the copy saved on disk last. The `mal:*`
  // channel names stay for bridge compatibility.
  ipcMain.handle('mal:search', async (_e, query: string) => {
    const s = loadSettings(ctx.dataDirPath);
    const res = await searchMalAnimes(String(query), s.malClientId ?? null);
    if (res.source === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), true));
    return { source: res.source, entries: res.animes };
  });

  // pass the raw value so testMalConnection can report the
  // 'invalid Client ID format' reason fast (pre-sanitizing turned malformed
  // IDs into null and routed them to a slow provider timeout).
  ipcMain.handle(
    'mal:test',
    (_e, clientId?: unknown) => testMalConnection(clientId ?? null)
  );

  // AniList needs no credentials, so the same Settings row can check it.
  ipcMain.handle('mal:testAnilist', () => testAnilistConnection());

  ipcMain.handle('mal:seasonNow', async () => {
    const s = loadSettings(ctx.dataDirPath);
    const { year, season } = currentSeasonKey();
    const res = await seasonVia(season, year, s.malClientId);
    if (res === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), true));
    return res;
  });

  ipcMain.handle('mal:discover:schedule', async () => {
    const s = loadSettings(ctx.dataDirPath);
    const res = await scheduleVia(s.malClientId);
    if (res === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), false));
    return res;
  });

  ipcMain.handle('mal:discover:top', async (_e, kind: unknown, page: unknown, media?: unknown) => {
    const k = kind === 'airing' || kind === 'upcoming' || kind === 'trending' ? kind : 'popular';
    const p = Number(page);
    const np = Number.isFinite(p) && p > 0 ? Math.floor(p) : 1;
    const s = loadSettings(ctx.dataDirPath);
    const res = await topVia(k, np, s.malClientId, {}, mediaArg(media));
    if (res === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), true));
    return res;
  });

  ipcMain.handle('mal:discover:genres', async () => {
    const s = loadSettings(ctx.dataDirPath);
    const res = await genresVia(s.malClientId);
    if (res === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), true));
    return res;
  });

  // Genre identity is the NAME (AniList has no numeric genre ids); the old
  // numeric genreId argument is gone.
  ipcMain.handle(
    'mal:discover:genreAnime',
    async (_e, genre: unknown, page: unknown, media?: unknown) => {
      const name = typeof genre === 'string' ? genre.trim() : '';
      const p = Number(page);
      const np = Number.isFinite(p) && p > 0 ? Math.floor(p) : 1;
      if (!name) throw new Error('Pick a genre first.');
      const s = loadSettings(ctx.dataDirPath);
      const res = await genreAnimeVia(name, np, s.malClientId, {}, mediaArg(media));
      if (res === null)
        throw new Error(discoverErrorText(Boolean(s.malClientId), false));
      return res;
    }
  );

  ipcMain.handle('mal:discover:random', async (_e, genre: unknown, status: unknown, media?: unknown) => {
    const name = typeof genre === 'string' && genre.trim() !== '' ? genre.trim() : null;
    const st: RandomStatus | null =
      status === 'airing' || status === 'finished' || status === 'upcoming'
        ? status
        : null;
    const s = loadSettings(ctx.dataDirPath);
    const res = await randomVia(name, st, s.malClientId, {}, mediaArg(media));
    if (res === null)
      throw new Error(discoverErrorText(Boolean(s.malClientId), false));
    return res.entries[0] ?? null;
  });

  // Detail sections accept EITHER id: AniList answers by media id, and a
  // library row that only carries a MAL id is looked up by `idMal`.
  function animeRefOf(
    malIdRaw: unknown,
    anilistIdRaw: unknown,
    mediaRaw?: unknown
  ): { malId?: number; anilistId?: number; media?: 'ANIME' | 'MANGA' } | null {
    const malId = Number(malIdRaw);
    const anilistId = Number(anilistIdRaw);
    const ref: { malId?: number; anilistId?: number; media?: 'ANIME' | 'MANGA' } = { media: mediaArg(mediaRaw) };
    if (Number.isInteger(anilistId) && anilistId > 0) ref.anilistId = anilistId;
    if (Number.isInteger(malId) && malId > 0) ref.malId = malId;
    return ref.anilistId === undefined && ref.malId === undefined ? null : ref;
  }

  ipcMain.handle('mal:relations', async (_e, malId: unknown, anilistId?: unknown, media?: unknown) => {
    const ref = animeRefOf(malId, anilistId, media);
    if (!ref) throw new Error('No anime id given.');
    const rels = await relationsVia(ref);
    if (rels === null)
      throw new Error('Anime data is unavailable right now.');
    return rels.entries;
  });

  ipcMain.handle(
    'mal:recommendations',
    async (_e, malId: unknown, anilistId?: unknown, media?: unknown) => {
      const ref = animeRefOf(malId, anilistId, media);
      if (!ref) throw new Error('No anime id given.');
      const recs = await recommendationsVia(ref);
      if (recs === null)
        throw new Error('Anime data is unavailable right now.');
      return recs.entries;
    }
  );

  // Null is a legitimate answer here: "no trailer for this title".
  ipcMain.handle('mal:trailer', async (_e, malId: unknown, anilistId?: unknown, media?: unknown) => {
    const ref = animeRefOf(malId, anilistId, media);
    if (!ref) return null;
    const url = await trailerVia(ref);
    return url === null ? null : url;
  });

  ipcMain.handle('mal:getById', async (_e, malId: unknown) => {
    const id = Number(malId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const s = loadSettings(ctx.dataDirPath);
    // The renderer shows this as enrichment (and links to MAL only when the
    // answer carries a MAL id), so it gets the provider-neutral meta.
    return detailVia({ malId: id }, s.malClientId);
  });

  // the title page's subject IS an AniList title, so the
  // page asks for its metadata by that id. Same provider-neutral `AnimeMeta`
  // the Details page enrichment gets — AniList answers, MAL can fill a gap —
  // just keyed the other way round from `mal:getById`.
  ipcMain.handle('title:detail', async (_e, anilistId: unknown, media?: unknown) => {
    const id = Number(anilistId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const s = loadSettings(ctx.dataDirPath);
    // a person is waiting on this page
    return await asUserCall(() => detailVia({ anilistId: id, media: mediaArg(media) }, s.malClientId));
  });

  // The bundled user guide (docs/guide.md) for the in-app Help view. Resolved from the
  // app root (works in dev and packaged), never from the process cwd.
  ipcMain.handle('app:readme', () => {
    const candidates = [
      path.join(app.getAppPath(), 'docs', 'guide.md'),
      path.join(process.resourcesPath, 'docs', 'guide.md')
    ];
    for (const c of candidates) {
      try {
        return fs.readFileSync(c, 'utf8');
      } catch {
        /* try the next candidate */
      }
    }
    return '';
  });

  // Only https URLs may be opened externally (e.g. MAL pages).
  ipcMain.handle('openExternal', (_e, url: unknown) => {
    let parsed: URL | null = null;
    try {
      parsed = new URL(String(url));
    } catch {
      return;
    }
    if (parsed.protocol !== 'https:') return;
    void shell.openExternal(parsed.toString());
  });

  // MAL export matching: one run at a time; progress is pushed
  // to the requesting window as it happens.
  ipcMain.handle('mal:match', async () => {
    const s = loadSettings(ctx.dataDirPath);
    const send = (p: MalMatchProgress) => {
      emitEvent('mal:matchProgress', p);
    };
    return runMalMatch(s.malClientId ?? null, send);
  });

  ipcMain.handle('mal:matchCancel', () => {
    cancelMalMatch();
  });

  // ---- MAL review ----
  ipcMain.handle('mal:reviewList', () => listMalReview());

  // Confirm a match (picked candidate or pasted MAL link/id). The entry is
  // re-fetched through the provider chain (AniList first, the official
  // MyAnimeList API second, cached) so the stored title/episodes are real, and
  // the ID SPACE is decided from what the provider actually has: a title with a
  // MyAnimeList id is stored in the MAL space, an AniList-only title in the
  // AniList space (which the XML export skips, and the review screen labels).
  // A candidate picked from an AniList search is asked by its own id, so a
  // confirmed AniList-only pick never goes looking for a MyAnimeList entry that
  // does not exist.
  ipcMain.handle('mal:confirm', async (_e, args: unknown) => {
    const a = (args && typeof args === 'object' ? args : {}) as {
      libraryId?: unknown;
      malId?: unknown;
      anilistId?: unknown;
    };
    const numId = (v: unknown): number | null =>
      Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
    const libraryId = Number(a.libraryId);
    const malId = numId(a.malId);
    const anilistId = numId(a.anilistId);
    if (
      !Number.isInteger(libraryId) ||
      libraryId <= 0 ||
      (malId === null && anilistId === null)
    ) {
      return { ok: false, error: 'Invalid library entry or anime id.' };
    }
    try {
      const s = loadSettings(ctx.dataDirPath);
      // MediaRef's ids are "absent or a number", not null: the chain decides
      // which id space to ask by which key is present.
      const meta = await detailVia(
        {
          anilistId: anilistId ?? undefined,
          malId: malId ?? undefined
        },
        s.malClientId
      );
      if (!meta)
        return {
          ok: false,
          error: 'Could not load that entry — check the id or search again.'
        };
      const realMalId = typeof meta.malId === 'number' ? meta.malId : null;
      const foundAnilist =
        typeof meta.anilistId === 'number' ? meta.anilistId : anilistId;
      const episodes = typeof meta.episodes === 'number' ? meta.episodes : null;
      upsertMalMap(
        libraryId,
        realMalId ?? foundAnilist!,
        meta.title,
        episodes,
        {
          confirmed: true,
          verdict: 'matched',
          candidates: [],
          idSpace: realMalId !== null ? 'mal' : 'anilist',
          anilistId: foundAnilist
        }
      );
      unskipMalEntry(libraryId);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not load that entry right now.' };
    }
  });

  ipcMain.handle('mal:skip', (_e, libraryId: unknown) => {
    const id = Number(libraryId);
    if (!Number.isInteger(id) || id <= 0)
      return { ok: false, error: 'Invalid library entry.' };
    skipMalEntry(id);
    return { ok: true };
  });

  ipcMain.handle('mal:unskip', (_e, libraryId: unknown) => {
    const id = Number(libraryId);
    if (!Number.isInteger(id) || id <= 0)
      return { ok: false, error: 'Invalid library entry.' };
    unskipMalEntry(id);
    return { ok: true };
  });

  // Export the MyAnimeList import XML. Shows a save dialog,
  // builds the XML from library + mal_map (skipped rows excluded),
  // and writes it to the chosen path.
  ipcMain.handle('mal:export', async (e, args: unknown) => {
    const a = (args && typeof args === 'object' ? args : {}) as {
      includeStatuses?: unknown;
      updateExisting?: unknown;
      includeExtras?: unknown;
    };
    const include = new Set<LibraryStatus>();
    if (Array.isArray(a.includeStatuses)) {
      for (const s of a.includeStatuses) {
        if (
          s === 'watching' ||
          s === 'completed' ||
          s === 'on_hold' ||
          s === 'dropped' ||
          s === 'plan_to_watch'
        ) {
          include.add(s);
        }
      }
    }
    const updateExisting = a.updateExisting !== false;
    const includeExtras = a.includeExtras !== false;
    // the manga list file, from the MAL ids the manga sources state.
    if ((a as { media?: unknown }).media === 'manga') {
      const rows = listMangaLibrary()
        .filter((r) => include.has(r.status) && r.mal_id !== null)
        .map((r) => ({
          malId: r.mal_id as number,
          title: r.title,
          status: r.status,
          chaptersRead: Math.floor(Number(r.completed_episodes ?? 0)),
          totalChapters: r.known_episode_count,
          score: r.score,
          notes: r.notes
        }));
      const xml = buildMalMangaXml(rows, updateExisting, includeExtras);
      if ((e as { remote?: boolean }).remote === true) {
        return { ok: true, cancelled: false, count: rows.length, filename: 'sakuga-mal-manga-export.xml', mime: 'application/xml', content: xml };
      }
      const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!w) return { ok: false, error: 'No window available.' };
      const pick = await dialog.showSaveDialog(w, {
        title: 'Export MyAnimeList manga XML',
        defaultPath: 'sakuga-mal-manga-export.xml',
        filters: [{ name: 'MyAnimeList XML', extensions: ['xml'] }]
      });
      if (pick.canceled || !pick.filePath) return { ok: true, cancelled: true, count: 0 };
      fs.writeFileSync(pick.filePath, xml, 'utf8');
      return { ok: true, cancelled: false, count: rows.length, path: pick.filePath };
    }
    // Remote clients get the XML as a browser download (no dialog).
    if ((e as { remote?: boolean }).remote === true) {
      const rows = collectExportRows(include);
      const xml = buildMalXml(rows, updateExisting, includeExtras);
      return {
        ok: true,
        cancelled: false,
        count: rows.length,
        filename: 'sakuga-mal-export.xml',
        mime: 'application/xml',
        content: xml
      };
    }
    const win =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!win) return { ok: false, error: 'No window available.' };
    const choice = await dialog.showSaveDialog(win, {
      title: 'Export MyAnimeList XML',
      defaultPath: 'sakuga-mal-export.xml',
      filters: [{ name: 'MyAnimeList XML', extensions: ['xml'] }]
    });
    if (choice.canceled || !choice.filePath) {
      return { ok: true, cancelled: true, count: 0 };
    }
    try {
      const rows = collectExportRows(include);
      const xml = buildMalXml(rows, updateExisting, includeExtras);
      fs.writeFileSync(choice.filePath, xml, 'utf8');
      return { ok: true, cancelled: false, count: rows.length, path: choice.filePath };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Export failed.'
      };
    }
  });

  /* --- AniList write path ----------------------------- */
  ipcMain.handle('anilist:plan', async (_e, media?: unknown) => {
    const plan = await collectAnilistPlan(ANILIST_ALL_STATUSES, media === 'manga' ? 'manga' : 'anime');
    return {
      writes: plan.writes.map((w) => ({ title: w.title, status: w.status, anilistId: w.anilistId, fields: w.fields })),
      skipped: plan.skipped
    };
  });

  // what the Export page's AniList card says about setup. Read-only,
  // and never the token itself - only whether one is held and still valid.
  ipcMain.handle('anilist:status', () => {
    const s = loadSettings(ctx.dataDirPath);
    const hasClientId = String(s.anilistClientId ?? '').trim() !== '';
    const token = String(s.anilistToken ?? '');
    const exp = Number(s.anilistExpiresAt ?? 0);
    const expired = token !== '' && exp > 0 && exp < Date.now();
    return { hasClientId, connected: token !== '' && !expired, expired };
  });

  ipcMain.handle('anilist:write', async (_e, media?: unknown) => {
    const settings = loadSettings(ctx.dataDirPath);
    const token = String(settings.anilistToken ?? '');
    const r = await runAnilistExport(ANILIST_ALL_STATUSES, token, {}, media === 'manga' ? 'manga' : 'anime');
    return {
      ok: r.ok,
      written: r.written,
      rejected: r.rejected,
      rateLimited: r.rateLimited,
      failure: r.failure
    };
  });

  // The agreement happens in the system browser and the answer comes back on
  // a local port - both are things only the machine Sakuga runs on can do.
  // The token is stored here and never written to a backup (core/backup.ts).
  ipcMain.handle('anilist:connect', async () => {
    const settings = loadSettings(ctx.dataDirPath);
    const clientId = String(settings.anilistClientId ?? '');
    const got = await connectToAnilist(clientId, {});
    if (got.ok && got.accessToken) {
      saveSettings(ctx.dataDirPath, {
        ...settings,
        anilistToken: got.accessToken,
        anilistRefresh: got.refreshToken ?? null,
        anilistExpiresAt: got.expiresAt ?? 0
      });
    }
    return {
      ok: got.ok,
      failure: got.failure,
      message: got.message,
      redirectUri: got.redirectUri
    };
  });

  ipcMain.handle('backup:export', async (e) => {
    const when = new Date().toISOString().slice(0, 10);
    // Remote clients get the backup JSON as a browser download.
    if ((e as { remote?: boolean }).remote === true) {
      const file = buildBackup(app.getVersion(), ctx.dataDirPath);
      return {
        ok: true,
        cancelled: false,
        filename: `sakuga-backup-${when}.json`,
        mime: 'application/json',
        content: JSON.stringify(file, null, 2),
        counts: countsOfFile(file)
      };
    }
    const win =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!win) return { ok: false, error: 'No window available.' };
    const choice = await dialog.showSaveDialog(win, {
      title: 'Export backup',
      defaultPath: `sakuga-backup-${when}.json`,
      filters: [{ name: 'Sakuga backup', extensions: ['json'] }]
    });
    if (choice.canceled || !choice.filePath) {
      return { ok: true, cancelled: true };
    }
    try {
      const file = buildBackup(app.getVersion(), ctx.dataDirPath);
      fs.writeFileSync(choice.filePath, JSON.stringify(file, null, 2), 'utf8');
      return {
        ok: true,
        cancelled: false,
        path: choice.filePath,
        counts: countsOfFile(file)
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Export failed.'
      };
    }
  });

  ipcMain.handle('backup:import:pick', async () => {
    const win =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!win) return { ok: false, error: 'No window available.' };
    const choice = await dialog.showOpenDialog(win, {
      title: 'Import backup',
      filters: [{ name: 'Sakuga backup', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (choice.canceled || choice.filePaths.length === 0) {
      return { ok: true, cancelled: true };
    }
    const p = choice.filePaths[0];
    const rd = readBackupFile(p);
    if (!rd.ok) return { ok: false, error: rd.error };
    const v = validateBackup(rd.value);
    if (!v.ok) {
      return {
        ok: false,
        error: `Not a valid Sakuga backup: ${v.errors.slice(0, 3).join('; ')}`
      };
    }
    return { ok: true, path: p, summary: v.summary };
  });

  ipcMain.handle('backup:import:apply', (_e, args: unknown) => {
    const a = (args && typeof args === 'object' ? args : {}) as {
      mode?: unknown;
      path?: unknown;
      content?: unknown;
    };
    const mode = a.mode;
    if (mode !== 'replace' && mode !== 'merge') {
      return { ok: false, error: 'Invalid import mode.' };
    }
    // Remote uploads send the file TEXT (a browser has no local path);
    // desktop sends a path returned by backup:import:pick.
    let value: unknown;
    if (typeof a.content === 'string' && a.content.length > 0) {
      try {
        value = JSON.parse(a.content);
      } catch {
        return {
          ok: false,
          error: 'Not a valid Sakuga backup: the file is not JSON.'
        };
      }
    } else if (typeof a.path === 'string' && a.path.length > 0) {
      const rd = readBackupFile(a.path);
      if (!rd.ok) return { ok: false, error: rd.error };
      value = rd.value;
    } else {
      return { ok: false, error: 'Invalid file path.' };
    }
    const v = validateBackup(value);
    if (!v.ok) {
      return {
        ok: false,
        error: `Not a valid Sakuga backup: ${v.errors.slice(0, 3).join('; ')}`
      };
    }
    try {
      const counts = applyBackup(v.file, mode, ctx.dataDirPath);
      return { ok: true, counts };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Import failed.'
      };
    }
  });

  // Clears the session HTTP cache (covers, images, stream manifests).
  // Library/progress/settings are in SQLite + JSON, never affected.
  ipcMain.handle('cache:clear', async () => {
    await session.defaultSession.clearCache();
    clearAnilistDiscoverCache();
    return { ok: true };
  });

  // Storage panel: sizes, open data folder, safe clears.
  ipcMain.handle('storage:info', (): StorageInfo => ({
    dataDir: ctx.dataDirPath,
    ...storageSizes(
      ctx.dataDirPath,
      path.join(ctx.dataDirPath, 'cache', 'covers'),
      // The session (HTTP/metadata) cache lives in Chromium's "Cache"
      // directory under the sessionData path (== the data dir by default).
      path.join(app.getPath('sessionData'), 'Cache')
    )
  }));
  ipcMain.handle('storage:openFolder', () => {
    openInFileManager(ctx.dataDirPath);
    return { ok: true };
  });
  ipcMain.handle('storage:clearLogs', () => ({
    ok: true,
    removed: clearLogs(ctx.dataDirPath)
  }));
  ipcMain.handle('storage:clearBackups', () => ({
    ok: true,
    removed: clearMigrationBackups(ctx.dataDirPath)
  }));

  ipcMain.handle('tray:status', (): TrayStatus => {
    return ctx.trayStatus
      ? ctx.trayStatus()
      : { supported: false, active: false };
  });

  // Cover image cache: on-disk, LRU-evicted, served to the
  // renderer through the privileged `covercache` protocol registered in
  // core/main.ts.
  ipcMain.handle('covers:info', () => ctx.covers.info());
  ipcMain.handle('covers:clear', () => ({
    ok: true,
    removed: ctx.covers.clear()
  }));
  // a manga source's image (a manga entry's cover) goes through the
  // manga cache, which sends the honest client name those hosts ask for.
  ipcMain.handle('covers:url', (_e, url: string): string => {
    const u = String(url);
    // only web addresses go through the cache: a downloaded title's own
    // cover (sakugalocal://, or /local/ as a phone sees it) and anything else
    // is returned as it is
    if (!/^https?:\/\//i.test(u)) return u;
    if (ctx.mangaCache && isMangaImageHost(ctx, u)) return ctx.mangaCache.urlFor(u);
    return ctx.covers.urlFor(u);
  });

  // ---- library + bookshelves + progress (phase 5) ----
  ipcMain.handle('bookshelves:list', (_e, media?: unknown): BookshelfInfo[] =>
    listBookshelves(isLibraryMedia(media) ? media : null).map((b) => ({ id: b.id, name: b.name, count: b.count }))
  );
  ipcMain.handle('bookshelves:create', (_e, name: string): BookshelfInfo => {
    const b = createBookshelf(name);
    return { id: b.id, name: b.name, count: b.count };
  });
  ipcMain.handle(
    'bookshelves:rename',
    (_e, id: number, name: string) => renameBookshelf(id, name)
  );
  ipcMain.handle(
    'bookshelves:delete',
    (_e, id: number) => deleteBookshelf(id)
  );
  ipcMain.handle('bookshelves:reorder', (_e, ids: number[]) => {
    if (
      !Array.isArray(ids) ||
      !ids.every((x) => typeof x === 'number' && Number.isInteger(x))
    ) {
      throw new Error('Invalid bookshelf order.');
    }
    reorderBookshelves(ids);
  });

  ipcMain.handle(
    'library:list',
    async (
      _e,
      bookshelfId: number | null,
      media?: unknown
    ): Promise<LibraryEntryInfo[]> => {
      const m = isLibraryMedia(media) ? media : 'anime';
      // matched entries get their AniList title variants once (the
      // title-language setting); the wait is bounded so a slow or
      // unreachable AniList cannot hold the library open.
      await backfillVariantsForList(ctx, m);
      return listLibrary(bookshelfId, m).map(toEntryInfo);
    }
  );
  ipcMain.handle(
    'library:get',
    async (
      _e,
      sourceId: string,
      animeId: string
    ): Promise<LibraryEntryInfo | null> => {
      const row = getLibraryEntry(sourceId, animeId);
      if (row === null) return null;
      if (row.anilist_id !== null && row.title_variants_at === null)
        await backfillVariantsForList(ctx, row.media);
      return toEntryInfo(row);
    }
  );
  // a source page's "Title page": the AniList title this source row is. The
  // library's recorded answer first, else the reverse matching (anime)
  const titleForRow = async (media: unknown, sourceId: unknown, animeId: unknown, title: unknown): Promise<{ anilistId: number | null; verdict: string }> => {
    const src = String(sourceId ?? '');
    const id = String(animeId ?? '');
    const owner = aliasOwner(src, id);
    if (owner) {
      const r = getDb().prepare('SELECT anilist_id FROM library WHERE id = ?').get(owner.libraryId) as { anilist_id: number | null } | undefined;
      if (r?.anilist_id) return { anilistId: Number(r.anilist_id), verdict: 'matched' };
    }
    if (media === 'manga') return { anilistId: null, verdict: 'unmatched' };
    const res = await asUserCall(() => resolveRowToAnilist({ sourceId: src, animeId: id, title: String(title ?? '') }));
    return { anilistId: res.verdict === 'matched' ? res.anilistId : null, verdict: res.verdict };
  };
  ipcMain.handle('title:forRow', async (_e, media: unknown, sourceId: unknown, animeId: unknown, title: unknown) => await titleForRow(media, sourceId, animeId, title));
  // Which episodes are filler (core/filler.ts): by the AniList title, or by a
  // source row (a source page), which is first named as its AniList title.
  ipcMain.handle('anime:filler', async (_e, ref: unknown): Promise<FillerAnswer | null> => {
    const r = (ref ?? {}) as {
      anilistId?: unknown;
      sourceId?: unknown;
      animeId?: unknown;
      title?: unknown;
      names?: unknown;
      episodes?: unknown;
    };
    // The title page already holds the names: no AniList call, which on a
    // phone would hold one of its few connections while AniList's queue moves
    if (Array.isArray(r.names)) {
      const names = r.names.filter((n): n is string => typeof n === 'string').slice(0, 40).map((n) => n.slice(0, 300));
      const eps = Number(r.episodes);
      return names.length ? await fillerFor(names, Number.isFinite(eps) && eps > 0 ? eps : null) : null;
    }
    let id = Number(r.anilistId);
    if (!(Number.isInteger(id) && id > 0) && typeof r.sourceId === 'string' && typeof r.animeId === 'string') {
      id = Number((await titleForRow('anime', r.sourceId, r.animeId, r.title)).anilistId);
    }
    if (!(Number.isInteger(id) && id > 0)) return null;
    const d = await asUserCall(() => getDetail({ anilistId: id })).catch(() => null);
    if (!d) return null;
    return await fillerFor([d.title, ...(d.altTitles ?? [])], Number(d.episodes) > 0 ? Number(d.episodes) : null);
  });
  ipcMain.handle('library:kickRefresh', () => {
    kickEpisodeRefresh({ fetchEpisodeCount: makeEpisodeCountFetcher(ctx) });
    return { ok: true };
  });
  ipcMain.handle(
    'library:add',
    async (
      _e,
      sourceId: string,
      animeId: string,
      title: string,
      cover: string,
      status?: LibraryStatus,
      malId?: unknown
    ): Promise<LibraryAddOutcome> => {
      // a source page's add names the AniList title the row
      // is, using the Search section's matching reversed (core/title-aliases:
      // resolveRowToAnilist). Asked only when the app has no answer yet:
      // a row that is already an alias of an entry IS that entry, and a
      // second provider call cannot change that answer — it would only add
      // cost to a click the user is waiting on.
      const known = aliasOwner(sourceId, animeId);
      const resolved =
        known === null
          ? await resolveRowToAnilist({ sourceId, animeId, title })
          : null;
      const added = addLibrary(
        sourceId,
        animeId,
        title,
        cover,
        status,
        typeof malId === 'number' && malId > 0 ? malId : null,
        resolved ? resolved.anilistId : null
      );
      if (resolved !== null && resolved.verdict !== 'matched') {
        // The entry was added WITHOUT an identity: that is the honest answer,
        // and the record of it (the pages say the row is unmatched).
        ctx.logger.info(
          'library',
          'add left the title without an AniList identity',
          {
            verdict: resolved.verdict,
            considered: resolved.considered,
            ms: resolved.ms,
            title: title.slice(0, 80)
          }
        );
      }
      return {
        libraryId: added.libraryId,
        alreadyInLibrary: added.alreadyInLibrary,
        joinedExisting: added.joinedExisting,
        anilistId: added.anilistId,
        matchVerdict: resolved === null ? 'already-recorded' : resolved.verdict
      };
    }
  );
  ipcMain.handle(
    'library:remove',
    (_e, sourceId: string, animeId: string) => removeLibrary(sourceId, animeId)
  );
  ipcMain.handle(
    'library:setBookshelves',
    (_e, sourceId: string, animeId: string, bookshelfIds: number[]) =>
      setBookshelves(sourceId, animeId, bookshelfIds)
  );
  // hide from / show again in Continue watching (the entry
  // itself is untouched).
  ipcMain.handle(
    'library:continue:hide',
    (_e, sourceId: string, animeId: string, hidden: boolean) =>
      setContinueHidden(String(sourceId), String(animeId), hidden !== false)
  );
  ipcMain.handle(
    'library:setStatus',
    (_e, sourceId: string, animeId: string, status: LibraryStatus) =>
      setLibraryStatus(sourceId, animeId, status)
  );

  ipcMain.handle(
    'library:fields:update',
    (
      _e,
      sourceId: string,
      animeId: string,
      patch: LibraryFieldsPatch
    ): void => {
      if (typeof sourceId !== 'string' || sourceId === '') {
        ctx.logger.warn('ipc', 'library:fields:update rejected: bad sourceId');
        return;
      }
      if (typeof animeId !== 'string' || animeId === '') {
        ctx.logger.warn('ipc', 'library:fields:update rejected: bad animeId');
        return;
      }
      const p =
        typeof patch === 'object' && patch !== null && !Array.isArray(patch)
          ? (patch as Record<string, unknown>)
          : null;
      if (p === null) throw new Error('Invalid patch.');
      const out: LibraryFieldsPatch = {};
      if ('score' in p) {
        const s = p.score;
        if (
          s !== null &&
          (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 10)
        ) {
          throw new Error('Score must be null or an integer from 1 to 10.');
        }
        out.score = s as number | null;
      }
      if ('notes' in p) {
        if (typeof p.notes !== 'string') throw new Error('Notes must be a string.');
        out.notes = p.notes;
      }
      const date = (v: unknown, key: string): number | null => {
        if (v === null) return null;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
          throw new Error(`${key} must be null or a positive epoch value.`);
        }
        return Math.floor(v);
      };
      if ('startedAt' in p) out.startedAt = date(p.startedAt, 'startedAt');
      if ('finishedAt' in p) out.finishedAt = date(p.finishedAt, 'finishedAt');
      if ('favorite' in p) {
        if (typeof p.favorite !== 'boolean') {
          throw new Error('Favorite must be a boolean.');
        }
        out.favorite = p.favorite;
      }
      try {
        updateLibraryFields(sourceId, animeId, out);
      } catch (err) {
        ctx.logger.warn('ipc', 
          `library:fields:update failed: ${err instanceof Error ? err.message : String(err)}`
        );
        throw err;
      }
    }
  );

  ipcMain.handle(
    'library:tag:add',
    (_e, sourceId: string, animeId: string, name: string): string => {
      if (typeof sourceId !== 'string' || sourceId === '') {
        throw new Error('Invalid source.');
      }
      if (typeof animeId !== 'string' || animeId === '') {
        throw new Error('Invalid anime.');
      }
      if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('Invalid tag name.');
      }
      try {
        return addLibraryTag(sourceId, animeId, name);
      } catch (err) {
        ctx.logger.warn('ipc', 
          `library:tag:add failed: ${err instanceof Error ? err.message : String(err)}`
        );
        throw err;
      }
    }
  );

  ipcMain.handle(
    'library:tag:remove',
    (_e, sourceId: string, animeId: string, name: string): void => {
      if (typeof sourceId !== 'string' || sourceId === '') return;
      if (typeof animeId !== 'string' || animeId === '') return;
      if (typeof name !== 'string' || name.trim() === '') return;
      removeLibraryTag(sourceId, animeId, name);
    }
  );

  ipcMain.handle('library:tags:list', (): string[] => listTags());

  ipcMain.handle(
    'progress:get',
    (_e, sourceId: string, animeId: string): ProgressMapInfo => {
      const m = getProgress(sourceId, animeId);
      const out: ProgressMapInfo = {};
      for (const k of Object.keys(m)) {
        out[k] = {
          position: m[k].position,
          duration: m[k].duration,
          completed: m[k].completed
        };
      }
      return out;
    }
  );
  ipcMain.handle(
    'progress:save',
    (
      _e,
      sourceId: string,
      animeId: string,
      episodeId: string,
      position: number,
      duration: number,
      completed: boolean,
      episodeNumber: number | null
    ) => {
      const r = saveProgress(sourceId, animeId, episodeId, position, duration, completed, episodeNumber);
      // a finished episode moves the keep-ahead window of automatic downloads
      if (completed) void ctx.downloads?.auto.kick();
      return r;
    }
  );
  ipcMain.handle(
    'progress:clear',
    (_e, sourceId: string, animeId: string) => clearProgress(sourceId, animeId)
  );

  // ---- the identity surface ----
  // Every alias of an entry, with the evidence each row carries. An entry can
  // only be asked for by its id here: an entry IS an AniList title, and
  // finding it by a title string would be the guess this release removed.
  ipcMain.handle(
    'anime:aliases:get',
    (_e, libraryId: number): AliasInfo[] =>
      listAliases(Number(libraryId)).map((a) => recordedAlias(a))
  );

  // Which sources carry this AniList title. The answer is the resolver's,
  // against the enabled extensions only; the entry it belongs to is looked up
  // by the AniList id, never by a title.
  ipcMain.handle(
    'anime:sources:find',
  async (
    _e,
    anilistId: number,
    title: string,
    altTitles: string[],
    season: string,
    episodeNumber: number | null,
    refresh: boolean,
    token?: unknown
  ): Promise<SourcesFindResult> => {
    // each row is sent the moment its source is done, tagged with the
    // asking page's token, so a slow site does not hold up the others
    const tag = typeof token === 'string' && token.length > 0 && token.length <= 64 ? token : null;
    // a person is waiting on this title page: its AniList lookups go first
    const found = await asUserCall(() => findTitleAliases({
      look: {
        anilistId: Number(anilistId),
        title: String(title ?? ''),
        altTitles: Array.isArray(altTitles) ? altTitles : [],
        season: String(season ?? '')
      },
      episodeNumber:
        typeof episodeNumber === 'number' && episodeNumber > 0
          ? episodeNumber
          : null,
      refresh: refresh === true,
      sources: ctx.loaded,
      onAlias: tag ? (alias) => emitEvent('anime:sources:partial', { token: tag, anilistId: Number(anilistId), alias }) : undefined
    }));
    return {
      aliases: found.aliases,
      needsChoice: found.needsChoice,
      // Which entry the answer was recorded under, so the title page and the
      // library agree without a second search. null = no entry (the title page
      // can show the answer, but there is nothing to attach it to).
      libraryId: found.libraryId,
      stats: found.stats
    };
  }
);

ipcMain.handle(
    'anime:alias:confirm',
  (_e, libraryId: number, sourceId: string, animeId: string) => {
    const owner = aliasOwner(sourceId, animeId);
    if (owner && owner.libraryId !== Number(libraryId)) {
      throw new Error(
        'That source row belongs to another library entry; remove it from there first.'
      );
    }
    attachAlias(Number(libraryId), sourceId, animeId, owner?.title ?? '', owner?.cover ?? '', 'user', 1);
  }
);

  // Episode progress under an entry, by the 1-based episode number the app
  // showed — this is what makes continuing work from a different source. The
  // rows are an ARRAY, so the numbers stay data across the bridge.
  ipcMain.handle(
    'title:progress:get',
    (_e, libraryId: number): TitleProgressRow[] => {
      const rows = getTitleProgress(Number(libraryId));
      const out: TitleProgressRow[] = [];
      for (const key of Object.keys(rows)) {
        const n = Number(key);
        if (!(n > 0)) continue;
        out.push({
          episodeNumber: n,
          position: rows[n].position,
          duration: rows[n].duration,
          completed: rows[n].completed,
          updatedAt: rows[n].updatedAt
        });
      }
      return out.sort((a, b) => a.episodeNumber - b.episodeNumber);
    }
  );
  ipcMain.handle(
    'title:progress:save',
    (
      _e,
      libraryId: number,
      episodeNumber: number,
      position: number,
      duration: number,
      completed: boolean
    ) => saveTitleProgress(Number(libraryId), Number(episodeNumber), position, duration, completed)
  );
  ipcMain.handle(
    'title:progress:clear',
    (_e, libraryId: number, episodeNumber: number) =>
      clearTitleProgress(Number(libraryId), Number(episodeNumber))
  );

  /** One entry per AniList title: adding from a second source adds an alias. */
  ipcMain.handle(
    'library:add:title',
    (
      _e,
      anilistId: number | null,
      sourceId: string,
      animeId: string,
      title: string,
      cover: string,
      status?: LibraryStatus,
      malId?: unknown
    ): number =>
      addLibraryForTitle(
        typeof anilistId === 'number' && anilistId > 0 ? anilistId : null,
        sourceId,
        animeId,
        title,
        cover,
        status ?? 'watching',
        typeof malId === 'number' && malId > 0 ? malId : null
      )
  );
  ipcMain.handle(
    'progress:setWatched',
    (
      _e,
      sourceId: string,
      animeId: string,
      episodeId: string,
      watched: boolean,
      episodeNumber: number | null
    ) =>
      setEpisodeWatched(
        sourceId,
        animeId,
        episodeId,
        watched === true,
        episodeNumber === null ? null : Number(episodeNumber)
      )
  );
  ipcMain.handle(
    'progress:markUpTo',
    (
      _e,
      sourceId: string,
      animeId: string,
      episodeIds: string[],
      episodeNumbers: (number | null)[]
    ): void => {
      if (!Array.isArray(episodeIds) || !episodeIds.every((x) => typeof x === 'string')) {
        throw new Error('episodeIds must be an array of strings');
      }
      if (episodeIds.length === 0) return;
      const nums =
        Array.isArray(episodeNumbers) && episodeNumbers.length === episodeIds.length
          ? episodeNumbers.map((x) => (x === null ? null : Number(x)))
          : episodeIds.map(() => null);
      markUpToWatched(
        sourceId,
        animeId,
        episodeIds,
        nums
      );
    }
  );

  // Watch history for the History tab (playback events only).
  ipcMain.handle(
    'history:list',
    (_e, limit?: number, beforeId?: number, media?: unknown) => {
      const rows = listWatchEvents(
        typeof limit === 'number' && Number.isFinite(limit) ? limit : 50,
        typeof beforeId === 'number' && Number.isFinite(beforeId)
          ? beforeId
          : undefined,
        'playback',
        isLibraryMedia(media) ? media : 'anime'
      );
      return rows.map((r) => ({
        id: r.id,
        sourceId: r.sourceId,
        animeId: r.animeId,
        title: r.title,
        cover: r.cover,
        episode: r.episode,
        at: r.at
      }));
    }
  );
  ipcMain.handle('history:clear', (_e, media?: unknown) => clearWatchEvents(isLibraryMedia(media) ? media : null));

  // Aggregated library statistics (offline, main process).
  ipcMain.handle('stats:get', (_e, media?: unknown): StatsSummary =>
    buildStatsSummary(Date.now(), media === 'manga' ? 'manga' : 'anime')
  );
}

/** Clamp a numeric setting into [min, max]; non-finite falls back to dflt. */
/** Cover cache cap in MB: integer, 50-2000. */
function clampCoverCacheSize(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 300;
  return Math.min(2000, Math.max(50, n));
}

/** New-episode check interval in minutes: integer, 5-720. */
function clampNotificationInterval(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 60;
  return Math.min(720, Math.max(5, n));
}

/** an IPC media argument ('manga' / 'MANGA' = manga; anything else anime). */
function mediaArg(v: unknown): 'ANIME' | 'MANGA' {
  return v === 'MANGA' || v === 'manga' ? 'MANGA' : 'ANIME';
}

function numSetting(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

/** The registrable part of a host ("uploads.mangadex.org" -> "mangadex.org"). */
function siteOf(host: string): string {
  return host.toLowerCase().split('.').slice(-2).join('.');
}

/** Is this image served by one of the loaded manga sources' sites? */
export function isMangaImageHost(ctx: AppContext, url: string): boolean {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (!host) return false;
  const site = siteOf(host);
  const lower = host.toLowerCase();
  for (const m of ctx.mangaLoaded) {
    try {
      if (siteOf(new URL(m.metadata.baseUrl).hostname) === site) return true;
    } catch {
      /* a source without a usable baseUrl names no site */
    }
    // a host a source declares as needing its Referer (a cover CDN) is that
    // source's image host: route it to the manga cache, which sends the referer.
    const ir = m.metadata.imageReferer;
    if (ir && Array.isArray(ir.hosts) && ir.hosts.some((h) => typeof h === 'string' && h.toLowerCase() === lower)) {
      return true;
    }
  }
  return false;
}

export function toEntryInfo(r: LibraryRow): LibraryEntryInfo {
  // The title-language option: a matched entry shows the AniList
  // variant for the current setting when its variants were fetched (the
  // library:list/get handlers backfill them, migration 33); anything else —
  // an unmatched row, a fetch that has not answered yet, a language AniList
  // has no variant for — shows the stored words, exactly as before.
  const lang = titleLanguage();
  const stored = r.title;
  const variant =
    lang === 'english'
      ? r.title_english
      : lang === 'native'
        ? r.title_native
        : null;
  const title =
    typeof variant === 'string' && variant.trim() !== '' ? variant.trim() : stored;
  // Every name the entry answers to, so the library's Search box finds it in
  // any language it could be shown in (shared/library-filter.ts).
  const searchTitles: string[] = [];
  const seen = new Set<string>();
  for (const name of [stored, r.title_romaji, r.title_english, r.title_native]) {
    const s = typeof name === 'string' ? name.trim() : '';
    if (s === '' || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    searchTitles.push(s);
  }
  return {
    id: r.id,
    media: r.media === 'manga' ? 'manga' : 'anime',
    sourceId: r.source_id,
    animeId: r.anime_id,
    title,
    searchTitles,
    cover: r.cover,
    bookshelfIds: r.bookshelf_ids,
    status: r.status,
    knownEpisodeCount: r.known_episode_count,
    completedEpisodes: r.completed_episodes,
    lastEpisodeId: r.last_episode_id,
    lastEpisodeNumber: r.last_episode_number,
    // which source row the last episode actually came from,
    // so "continue" replays on the source the user last used — and a resume
    // that source cannot serve is answered by the other rows, not a dead end.
    lastSourceId: r.last_source_id,
    lastAnimeId: r.last_anime_id,
    lastPosition: r.last_position,
    lastDuration: r.last_duration,
    lastWatchedAt: r.last_watched_at,
    cwHiddenAt: r.cw_hidden_at ?? 0,
    addedAt: r.added_at,
    malId: r.mal_id,
    // what the entry itself says its title is.
    anilistId: r.anilist_id,
    score: r.score,
    notes: r.notes,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    favorite: r.favorite,
    tags: r.tags,
    // -2: the source rows that carry this title, attached ONCE,
    // where the row is converted — the library grid, the library list, the
    // phone's card, the history rows, the statistics pane and Browse's
    // Continue Watching all read the same thing, so they cannot be handed
    // different identities. The entry's own row is always first (it is where
    // this entry was added from), then the other rows the resolver or a user
    // attached. Words for any of them come from shared/library-identity.ts.
    aliases: [
      ownAlias(r),
      ...listAliases(r.id)
        .map((a) => recordedAlias(a))
        .filter((a) => a.sourceId !== r.source_id || a.animeId !== r.anime_id)
    ]
  };
}

/**
 * Title-language backfill: the matched entries of one medium whose
 * AniList title variants were never fetched (migration 33), asked for in one
 * pass. Called from the library handlers before they convert rows, so a
 * language switch shows the new words on the next render instead of a
 * second network round per card.
 *
 * Best-effort by contract: one pass per medium runs at a time (a second call
 * while one is in flight returns at once — the rows it fills are picked up by
 * the render after), and the caller waits only VARIANT_BACKFILL_WAIT_MS for
 * it. AniList down or slow leaves the rows exactly as they were (the stored
 * words show) and the pass runs again on a later render, because a failed
 * batch stamps nothing (core/anilist/variants.ts).
 */
const variantBackfillsInFlight = new Set<LibraryMedia>();
export const VARIANT_BACKFILL_WAIT_MS = 3500;

export async function backfillVariantsForList(
  ctx: AppContext,
  media: LibraryMedia
): Promise<void> {
  if (variantBackfillsInFlight.has(media)) return;
  if (libraryVariantCandidates(media).length === 0) return;
  variantBackfillsInFlight.add(media);
  const run = backfillLibraryVariants(media)
    .then((r) => {
      ctx.logger.info('title-language', 'library title variants backfilled', {
        media,
        ...r
      });
    })
    .catch((e: unknown) => {
      ctx.logger.warn('title-language', 'library title variants backfill failed', {
        media,
        error: e instanceof Error ? e.message : String(e)
      });
    })
    .finally(() => {
      variantBackfillsInFlight.delete(media);
    });
  await Promise.race([
    run,
    new Promise((resolve) => setTimeout(resolve, VARIANT_BACKFILL_WAIT_MS))
  ]);
}

/** The row itself, as an alias. `db/db.ts` records this row in `source_map`
 *  (migration 24 and `addLibrary`), and an entry added before that migration
 *  still IS its own row — the shape is stated here once so neither case can
 *  produce a card with no source under it. */
function ownAlias(r: LibraryRow): AliasInfo {
  return {
    sourceId: r.source_id,
    animeId: r.anime_id,
    title: r.title,
    cover: r.cover,
    verdict: 'user',
    confidence: 1,
    mapping: 'number',
    notes: [],
    at: r.added_at,
    hasRequestedEpisode: false
  };
}

export function makeEpisodeCountFetcher(
  ctx: AppContext
): (sourceId: string, animeId: string) => Promise<number | null> {
  return async (sourceId: string, animeId: string): Promise<number | null> => {
    const ext = ctx.byId.get(sourceId);
    if (!ext) return null;
    const res = await ext.getEpisodes(animeId);
    if (Array.isArray(res)) return res.length;
    return null;
  };
}

function requireExt(ctx: AppContext, extensionId: string): LoadedExtension {
  const ext = ctx.byId.get(extensionId);
  if (!ext) throw new Error(`Unknown extension: ${extensionId}`);
  return ext;
}

/**
 * a stream to DOWNLOAD. Like `anime:stream`, but a server that only
 * offers its site's player is always handed to the ad-free resolver (the
 * player's own way of playing those, whatever the Settings mode says), and a
 * resolved stream comes back as a loopback-proxy address that carries the
 * capture session (no headers needed). An embed the resolver cannot open stays
 * an embed (the download then says the source cannot be downloaded).
 */
export async function streamForDownload(ctx: AppContext, extensionId: string, serverId: string): Promise<Stream | { error: true; message: string }> {
  const ext = ctx.byId.get(extensionId);
  if (!ext) return { error: true, message: `the source "${extensionId}" is not installed or is off` };
  const res = await ext.getStream(serverId);
  if (isExtensionError(res)) return { error: true, message: res.message };
  if (res.type !== 'embed') return res;
  const resolve = ctx.resolver?.resolve;
  if (!resolve) return res;
  const s = loadSettings(ctx.dataDirPath);
  const key = streamKey(extensionId, serverId);
  const rr = await resolve(res.url, { serverKey: key, referer: ext.metadata.baseUrl || undefined, timeoutMs: s.resolverTimeoutMs, cancelKey: 'dl:' + key });
  if (!rr || 'failed' in rr) return res;
  const out = toResolvedStream(rr, res.url);
  return ctx.resolver?.rewriteDesktopStream ? ctx.resolver.rewriteDesktopStream(out) : out;
}
