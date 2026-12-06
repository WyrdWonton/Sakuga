import type { MangaListEntry, MangaSourceInfo, MangaDetailsInfo, MangaChapterInfo, MangaChapterProgressInfo } from '../shared/manga-api';
import type { FillerAnswer } from '../shared/filler';
import type {
  LibraryAddOutcome,
  ThemeMode,
  BookshelfInfo,
  ExtensionInfo,
  ExtensionPreview,
  ExtensionInstallConfirm,
  LibraryEntryInfo,
  LibraryFieldsPatch,
  LibraryStatus,
  ProgressMapInfo,
  RecentSearch,
  GenreEntry,
  AnimeRelationEntry,
  AnimeRecommendationEntry,
  DiscoverListResult,
  CrossSourceResults,
  BrowseTitlesOpts,
  BrowseTitlesResult,
  TagValuesResult,
  // the identity surface.
  AliasInfo,
  AliasStats,
  SourcesFindResult,
  TitleProgressRow,
  ScheduleEntry,
  SettingsData,
  TopAnimeEntry,
  TopKind,
  MalMatchProgressInfo,
  MalMatchSummaryInfo,
  MalActionResult,
  MalReviewEntry,
  MalExportResult,
  // the Export page's AniList half.
  AnilistPlanInfo,
  AnilistWriteResult,
  AnilistConnectInfo,
  BackupExportResult,
  BackupImportPickResult,
  BackupImportApplyResult,
  BackupImportMode,
  CoverCacheInfo,
  DiscoverVia,
  StorageInfo,
  TrayContinueInfo,
  TrayStatus
} from '../shared/ipc';
import type { OpeningRange } from '../shared/opening';
import type { HistoryEventInfo } from '../shared/history';
import type { StatsSummary } from '../shared/stats';
import type { AnimeMeta } from '../shared/mal';
import type { MalAnime } from '../shared/mal';
import type {
  AnimeDetails,
  AnimeEntry,
  Episode,
  ExtensionProbeResult,
  Server,
  SourceHealth,
  Stream
} from '../shared/extension-api';

export interface SakugaApi {
  listExtensions(): Promise<ExtensionInfo[]>;
  /** Per-source health snapshot, keyed by extension id. */
  extensionHealth(): Promise<Record<string, SourceHealth>>;
  /** "Test this source" probe result. */
  testExtension(id: string): Promise<ExtensionProbeResult>;
  setExtensionEnabled(id: string, enabled: boolean): Promise<void>;
  /** Remove a user-installed extension. */
  removeExtension(id: string): Promise<void>;
  /** Fetch (once) the extension snapshot for review. */
  installExtensionPreview(url: string): Promise<ExtensionPreview>;
  /** Install the reviewed snapshot. */
  installExtensionConfirm(p: ExtensionInstallConfirm): Promise<{ id: string; name: string }>;
  /** the Browse grid's feed — AniList TITLES, one page. What a
   *  title can be played from is the title page's question, answered when the
   *  row is opened. */
  browseTitles(opts: BrowseTitlesOpts): Promise<BrowseTitlesResult>;
  /** the cross-source search — per-source rows, never presented as a
   *  match (the fallback for titles nothing matched). */
  searchCross(opts: SearchOptions): Promise<CrossSourceResults>;
  /** the provider's own tag names, for the Search section's
   *  Tags control. A control that offered a tag AniList does not know would
   *  answer with nothing, so the values come from the provider. */
  searchTagValues(): Promise<TagValuesResult>;
  anilistImport(opts: { userName?: string; anime: boolean; manga: boolean; takeStatus: boolean }): Promise<{ ok: boolean; user: string | null; added: number; updated: number; unchanged: number; error: string | null }>;
  anilistAutoSyncStatus(): Promise<{ enabled: boolean; lastSyncAt: number | null; lastTitle: string | null; lastError: string | null; waiting: number }>;
  searchLinkSources(media: 'ANIME' | 'MANGA'): Promise<import('../shared/ipc').LinkSourceInfo[]>;
  getLatest(extensionId: string, page: number): Promise<AnimeEntry[]>;
  recordSearch(query: string, media?: 'anime' | 'manga'): Promise<void>;
  listRecentSearches(media?: 'anime' | 'manga'): Promise<RecentSearch[]>;
  removeRecentSearch(query: string, media?: 'anime' | 'manga'): Promise<void>;
  clearRecentSearches(media?: 'anime' | 'manga'): Promise<void>;
  getDetails(extensionId: string, animeId: string): Promise<AnimeDetails>;
  /** every source row an entry owns, with the evidence each carries.
   *  The entry is asked for by its id: an entry IS an AniList title, and
   *  finding it by a title string would be the guess this release removed. */
  aliasesGet(libraryId: number): Promise<AliasInfo[]>;
  /** which sources carry this AniList title. The answer carries why
   *  each row is in it, and `stats.cached` says whether anything was asked. */
  sourcesFind(
    anilistId: number,
    title: string,
    altTitles: string[],
    season: string,
    episodeNumber: number | null,
    refresh: boolean,
    /** tags the rows sent through onSourcesPartial while this call runs */
    token?: string
  ): Promise<SourcesFindResult>;
  /** the user chose this source row for this entry. */
  aliasConfirm(libraryId: number, sourceId: string, animeId: string): Promise<void>;
  /** the AniList title's own metadata — the subject of #/title/<id>.
   *  Provider-neutral `AnimeMeta` like the Details page enrichment gets. */
  getTitleMeta(anilistId: number, media?: 'anime' | 'manga'): Promise<AnimeMeta | null>;
  /** episode progress under an entry, by the 1-based episode number
   *  the app showed. An array so the numbers stay data over the bridge. */
  titleProgressGet(libraryId: number): Promise<TitleProgressRow[]>;
  titleProgressSave(
    libraryId: number,
    episodeNumber: number,
    position: number,
    duration: number,
    completed: boolean
  ): Promise<TitleProgressRow>;
  titleProgressClear(
    libraryId: number,
    episodeNumber: number
  ): Promise<boolean>;
  /** one entry per AniList title — adding from a second source adds
   *  an alias to the entry that already exists. Returns the entry's id. */
  addLibraryForTitle(
    anilistId: number | null,
    sourceId: string,
    animeId: string,
    title: string,
    cover: string,
    status?: LibraryStatus,
    malId?: number | null
  ): Promise<number>;
  getEpisodes(extensionId: string, animeId: string): Promise<Episode[]>;
  getServers(extensionId: string, episodeId: string): Promise<Server[]>;
  /** Learned server-name priority list. */
  serverNamePriority(): Promise<string[]>;
  setServerNamePriority(names: string[]): Promise<void>;
  getStream(extensionId: string, serverId: string): Promise<Stream>;
  /** cancel an in-flight ad-free resolve (ids only, no URL). */
  cancelStream(extensionId: string, serverId: string): Promise<void>;
  /** mark a server failing after ad-free playback errors. */
  resolverMarkFailure(extensionId: string, serverId: string): Promise<void>;
  /**
 * per-server ad-free override. true = force the resolver,
   * false = force the player page, null = follow the global setting.
   */
  resolverOverrideGet(serverKey: string): Promise<boolean | null>;
  resolverOverrideSet(serverKey: string, value: boolean | null): Promise<void>;
  /** the remembered ad-free failure for one server, or null. */
  resolverFailure(
    serverKey: string
  ): Promise<import('../shared/ipc').ResolverFailureInfo | null>;
  /** Last server that played on this source, or null. */
  getLastGoodServer(sourceId: string): Promise<string | null>;
  setLastGoodServer(sourceId: string, serverId: string): Promise<void>;
  /** Opening-skip range for an anime, or null. */
  /** AniSkip opening / ending times for one episode. */
  getSkipTimes(malId: number, episode: number, duration: number): Promise<{ op: { start: number; end: number } | null; ed: { start: number; end: number } | null }>;
  getAnimeOpening(
    sourceId: string,
    animeId: string
  ): Promise<OpeningRange | null>;
  setAnimeOpening(
    sourceId: string,
    animeId: string,
    start: number,
    end: number
  ): Promise<void>;
  clearAnimeOpening(sourceId: string, animeId: string): Promise<void>;
  // library + bookshelves + progress (phase 5)
  /** auto bookshelves by AniList genre, per media (on: a pass; off: undo). */
  setAutoShelves(
    media: 'anime' | 'manga',
    on: boolean
  ): Promise<{ on: boolean; titles?: number; added?: number; created?: number; missing?: number; removed?: number; deleted?: number }>;
  listBookshelves(media?: 'anime' | 'manga'): Promise<BookshelfInfo[]>;
  createBookshelf(name: string): Promise<BookshelfInfo>;
  renameBookshelf(id: number, name: string): Promise<void>;
  deleteBookshelf(id: number): Promise<void>;
  reorderBookshelves(ids: number[]): Promise<void>;
  listLibrary(bookshelfId: number | null, media?: 'anime' | 'manga'): Promise<LibraryEntryInfo[]>;
  kickEpisodeRefresh(): Promise<{ ok: boolean }>;
  getLibraryEntry(
    sourceId: string,
    animeId: string
  ): Promise<LibraryEntryInfo | null>;
  addLibrary(
    sourceId: string,
    animeId: string,
    title: string,
    cover: string,
    status?: LibraryStatus,
    malId?: number | null
  ): Promise<LibraryAddOutcome>;
  removeLibrary(sourceId: string, animeId: string): Promise<void>;
  setBookshelves(
    sourceId: string,
    animeId: string,
    bookshelfIds: number[]
  ): Promise<void>;
  setLibraryStatus(
    sourceId: string,
    animeId: string,
    status: LibraryStatus
  ): Promise<void>;
  /** hide from (true) or show again in (false) Continue watching. */
  setContinueHidden(sourceId: string, animeId: string, hidden: boolean): Promise<void>;
  // ---- an earlier version manga ----
  mangaSources(): Promise<MangaSourceInfo[]>;
  mangaSearch(sourceId: string, query: string, page: number): Promise<MangaListEntry[]>;
  mangaLatest(sourceId: string, page: number): Promise<MangaListEntry[]>;
  mangaDetails(sourceId: string, mangaId: string): Promise<MangaDetailsInfo>;
  mangaChapters(sourceId: string, mangaId: string): Promise<{ chapters: MangaChapterInfo[]; progress: Record<string, MangaChapterProgressInfo> }>;
  mangaPages(sourceId: string, chapterId: string): Promise<Array<{ src: string }>>;
  mangaLibraryGet(sourceId: string, mangaId: string): Promise<LibraryEntryInfo | null>;
  mangaLibraryAdd(p: { sourceId: string; mangaId: string; title: string; cover: string; status?: LibraryStatus; anilistId?: number | null; malId?: number | null; totalChapters?: number | null }): Promise<{ added: boolean; libraryId: number; alreadyInLibrary: boolean; joinedExisting: boolean; anilistId: number | null }>;
  mangaFind(anilistId: number, names: string[], refresh?: boolean): Promise<SourcesFindResult>;
  mangaTitleProgress(libraryId: number): Promise<Record<string, { page: number; pageCount: number; completed: boolean; updatedAt: number }>>;
  mangaProgressSave(p: { sourceId: string; mangaId: string; chapterId: string; chapterNumber: number | null; chapterLabel: string; page: number; pageCount: number; completed: boolean }): Promise<void>;
  mangaChapterRead(sourceId: string, mangaId: string, chapterId: string, chapterNumber: number | null, read: boolean): Promise<void>;
  mangaCacheInfo(): Promise<{ sizeBytes: number; fileCount: number; capBytes: number }>;
  mangaCacheClear(): Promise<number>;
  updateLibraryFields(
    sourceId: string,
    animeId: string,
    patch: LibraryFieldsPatch
  ): Promise<void>;
  addLibraryTag(sourceId: string, animeId: string, name: string): Promise<string>;
  removeLibraryTag(sourceId: string, animeId: string, name: string): Promise<void>;
  listTags(): Promise<string[]>;
  getProgress(sourceId: string, animeId: string): Promise<ProgressMapInfo>;
  saveProgress(
    sourceId: string,
    animeId: string,
    episodeId: string,
    position: number,
    duration: number,
    completed: boolean,
    episodeNumber: number | null
  ): Promise<void>;
  clearProgress(sourceId: string, animeId: string): Promise<void>;
  setEpisodeWatched(
    sourceId: string,
    animeId: string,
    episodeId: string,
    watched: boolean,
    episodeNumber: number | null
  ): Promise<void>;
  markUpToWatched(
    sourceId: string,
    animeId: string,
    episodeIds: string[],
    episodeNumbers: (number | null)[]
  ): Promise<void>;
  /** Playback watch events for the History tab, newest first. */
  listHistory(
    limit?: number,
    beforeId?: number,
    media?: 'anime' | 'manga'
  ): Promise<HistoryEventInfo[]>;
  /** Removes all watch events; returns the number removed. */
  clearHistory(media?: 'anime' | 'manga'): Promise<number>;
  /** Aggregated statistics for the Statistics tab. */
  stats(media?: 'anime' | 'manga'): Promise<StatsSummary>;
  logoSvg(file: string): Promise<string | null>;
  setWindowIcon(dataUrl: string): Promise<void>;
  setTrayIcon(dataUrl: string): Promise<void>;
  getSettings(): Promise<SettingsData>;
  saveSettings(s: SettingsData): Promise<void>;
  /** Remote access status: running, port, last error, active device count. */
  remoteStatus(): Promise<import('../shared/ipc').RemotePanelStatus>;
  remoteOverview(): Promise<import('../shared/ipc').RemoteOverview>;
  /** Active pairing code, or null. */
  remotePairing(): Promise<import('../shared/ipc').RemotePairingInfo | null>;
  /** Start a new single-use pairing. */
  remotePairingStart(): Promise<import('../shared/ipc').RemotePairingInfo>;
  remoteDevices(): Promise<import('../shared/ipc').RemoteDeviceEntry[]>;
  remoteDeviceRevoke(id: string): Promise<void>;
  remoteDevicesRevokeAll(): Promise<void>;
  remoteAddresses(): Promise<import('../shared/ipc').RemoteAddressesInfo>;
  /** SVG string for a URL, generated in the main process. */
  remoteQr(url: string): Promise<string>;
  /** remote-access connection self-test (desktop only: the channel
   *  is classified 'deny' for remote clients in core/remote/policy.ts). */
  remoteSelftest(): Promise<import('../shared/selftest').SelfTestResult>;
  // protection
  adblockStatus(): Promise<import('../shared/ipc').AdblockStatusInfo>;
  adblockUpdate(): Promise<import('../shared/ipc').AdblockUpdateResult>;
  embedGuardStats(): Promise<import('../shared/ipc').EmbedGuardStats>;
  resolverFailures(): Promise<import('../shared/ipc').ResolverFailureInfo[]>;
  resolverClearFailure(serverKey: string): Promise<void>;
  resolverAttempts(): Promise<import('../shared/ipc').ResolverAttemptInfo[]>;
  embedSetCurrent(
    e: import('../shared/ipc').CurrentEmbedInfo | null
  ): Promise<void>;
  embedGetProtection(): Promise<
    import('../shared/ipc').EmbedProtectionState
  >;
  serverProtectionSet(
    serverKey: string,
    level: 'standard' | 'strict' | 'off' | 'sandboxed',
    host?: string,
    scope?: 'desktop' | 'remote'
  ): Promise<{ ok: boolean; reason?: string }>;
  serverProtectionRemoteList(): Promise<
    Array<{ serverKey: string; level: string; updatedAt: number }>
  >;
  onEmbedBlocked(
    cb: (e: import('../shared/ipc').EmbedBlockedEvent) => void
  ): () => void;
  backupExport(): Promise<BackupExportResult>;
  backupImportPick(): Promise<BackupImportPickResult>;
  /**
 * Desktop passes the path from backupImportPick; remote passes the
   * picked file's text as `content` (the upload channel).
   */
  backupImportApply(
    mode: BackupImportMode,
    path: string,
    content?: string
  ): Promise<BackupImportApplyResult>;
  malSearch(query: string): Promise<{
    /** Which provider answered, so the UI can label the list honestly. */
    source: DiscoverVia;
    entries: AnimeMeta[];
  }>;
  /** AniList needs no credentials, so this probe is separate from malTest. */
  malTestAnilist(): Promise<{
    ok: boolean;
    ms?: number;
    id?: number;
    error?: string;
  }>;
  malTest(clientId: string): Promise<{
    ok: boolean;
    source: 'mal';
    ms?: number;
    error?: string;
  }>;
  getSeasonNow(): Promise<DiscoverListResult<AnimeMeta>>;
  discoverSchedule(): Promise<DiscoverListResult<ScheduleEntry>>;
  discoverTop(
    kind: TopKind,
    page: number,
    media?: 'anime' | 'manga'
  ): Promise<DiscoverListResult<TopAnimeEntry>>;
  discoverGenres(): Promise<DiscoverListResult<GenreEntry>>;
  /** Genre identity is the name — AniList genres have no numeric ids. */
  discoverGenreAnime(
    genre: string,
    page: number,
    media?: 'anime' | 'manga'
  ): Promise<DiscoverListResult<TopAnimeEntry>>;
  discoverRandom(
    genre: string | null,
    status: string | null,
    media?: 'anime' | 'manga'
  ): Promise<TopAnimeEntry | null>;
  /** Sections accept either id; pass null for the one you do not have. */
  getMalRelations(
    malId: number | null,
    anilistId?: number | null,
    media?: 'anime' | 'manga'
  ): Promise<AnimeRelationEntry[]>;
  getMalRecommendations(
    malId: number | null,
    anilistId?: number | null,
    media?: 'anime' | 'manga'
  ): Promise<AnimeRecommendationEntry[]>;
  /** Resolves to the trailer URL, or null when this title has none. */
  getMalTrailer(
    malId: number | null,
    anilistId?: number | null,
    media?: 'anime' | 'manga'
  ): Promise<string | null>;
  getMalAnime(malId: number): Promise<AnimeMeta | null>;
  openExternal(url: string): Promise<void>;
  getReadme(): Promise<string>;
  diagnosticsSnapshot(): Promise<import('../shared/diagnostics').EnvSnapshot>;
  networkChecks(): Promise<import('../shared/diagnostics').NetworkCheckResult[]>;
  diagnosticsLogs(count?: number): Promise<import('../shared/log').LogEntry[]>;
  diagnosticsClearLogs(): Promise<void>;
  openLogsDir(): Promise<void>;
  /**
 * Desktop: the saved path (null when cancelled). Remote: the bridge
   * downloads the file and resolves with its filename.
   */
  saveReport(
    content: string,
    name: string
  ): Promise<
    | string
    | null
    | { ok: boolean; filename: string; mime: string }
  >;
  log(
    level: 'debug' | 'info' | 'warn' | 'error',
    component: string,
    message: string,
    fields?: Record<string, unknown>
  ): void;
  malMatch(): Promise<MalMatchSummaryInfo>;
  malMatchCancel(): Promise<void>;
  malReviewList(): Promise<MalReviewEntry[]>;
  malConfirm(
    libraryId: number,
    malId: number,
    anilistId?: number | null
  ): Promise<MalActionResult>;
  malSkip(libraryId: number): Promise<MalActionResult>;
  malUnskip(libraryId: number): Promise<MalActionResult>;
  malExport(
    includeStatuses: string[],
    updateExisting: boolean,
    includeExtras: boolean,
    /** 'manga' writes the manga list file. */
    media?: 'anime' | 'manga'
  ): Promise<MalExportResult>;
  /**
 * the AniList half of the Export page. `anilistPlan()` is a
   * read-only summary of the write that WOULD run, rendered from the same
   * rows the write sends. `anilistConnect()` agrees with AniList in the
   * browser; `anilistWrite()` sends the rows. A remote client gets the plan
   * only - the other two are a decision for the machine Sakuga runs on.
   */
  anilistPlan(media?: 'anime' | 'manga'): Promise<AnilistPlanInfo>;
  /** setup state for the Export page (never the token). */
  anilistStatus(): Promise<{ hasClientId: boolean; connected: boolean; expired: boolean }>;
  anilistConnect(): Promise<AnilistConnectInfo>;
  anilistWrite(media?: 'anime' | 'manga'): Promise<AnilistWriteResult>;
  onMalMatchProgress(
    cb: (p: MalMatchProgressInfo) => void
  ): () => void;
  /** True while main observes repeated network failures. */
  onNetDegraded(cb: (show: boolean) => void): () => void;
  /** app updates (core/updater.ts) */
  onUpdateStatus(cb: (s: import('../shared/updates').UpdateStatus) => void): () => void;
  updateStatus(): Promise<import('../shared/updates').UpdateStatus>;
  updateCheck(): Promise<import('../shared/updates').UpdateStatus>;
  updateDownload(): Promise<import('../shared/updates').UpdateStatus>;
  updateInstall(): Promise<void>;
  /** the download queue or the downloaded files changed */
  onDownloadsChanged(cb: () => void): () => void;
  // downloads
  downloadsList(media: 'anime' | 'manga' | null): Promise<import('./views/downloads-types').DownloadsSnapshot>;
  downloadsFor(media: 'anime' | 'manga', anilistId: number): Promise<Array<{ id: string; number: number; audio: 'sub' | 'dub' | null; quality: string; key: string }>>;
  downloadsAdd(req: import('../shared/downloads').DownloadRequest): Promise<{ added: number; skipped: number; folder: string }>;
  downloadsJob(action: 'pause' | 'resume' | 'retry' | 'cancel', id: number): Promise<void>;
  downloadsAll(action: 'pause' | 'resume' | 'clear'): Promise<unknown>;
  downloadsSwitch(id: number, to: { sourceId: string; animeId: string; episodeId: string }): Promise<void>;
  downloadsDelete(p: { titleId: string; keys?: string[]; watchedOnly?: boolean; all?: boolean }): Promise<{ removed: number; freed: string }>;
  downloadsPickFolder(): Promise<string | null>;
  downloadsSetFolders(folders: string[], defaultFolder: string | null): Promise<void>;
  downloadsSettings(patch: Partial<{ concurrency: number; quality: 'highest' | '1080p' | '720p' | '480p'; audio: 'sub' | 'dub' | null; playChoice: 'ask' | 'download' | 'stream' }>): Promise<void>;
  downloadsRescan(): Promise<unknown>;
  downloadsRuleGet(media: 'anime' | 'manga', sourceId: string, animeId: string): Promise<import('../shared/auto-downloads').DownloadRule | null>;
  downloadsRuleSet(input: import('../shared/auto-downloads').DownloadRuleInput): Promise<import('../shared/auto-downloads').DownloadRule | null>;
  downloadsRuleRemove(id: number): Promise<void>;
  downloadsAutoPause(paused: boolean): Promise<void>;
  // phone remote
  playerState(state: import('../shared/player-remote').PlayerState): Promise<void>;
  playerStateGet(): Promise<import('../shared/player-remote').PlayerState>;
  playerRemote(cmd: import('../shared/player-remote').RemoteCommand): Promise<void>;
  playerPlayOnComputer(route: string): Promise<void>;
  onPlayerState(cb: (s: import('../shared/player-remote').PlayerState) => void): () => void;
  onPlayerRemote(cb: (c: import('../shared/player-remote').RemoteCommand) => void): () => void;
  onPlayerOpen(cb: (p: { route: string; from: string }) => void): () => void;
  titleForRow(media: 'anime' | 'manga', sourceId: string, animeId: string, title: string): Promise<{ anilistId: number | null; verdict: string }>;
  /** which episodes are filler (animefillerlist.com), by title or by source row */
  fillerGet(
    ref:
      | { names: string[]; episodes: number | null }
      | { anilistId: number }
      | { sourceId: string; animeId: string; title: string }
  ): Promise<FillerAnswer | null>;
  // extension repositories
  reposState(): Promise<import('../shared/extension-repo').ReposState>;
  reposRefresh(): Promise<import('../shared/extension-repo').ReposState>;
  reposAdd(url: string): Promise<import('../shared/extension-repo').ReposState>;
  reposRemove(url: string): Promise<import('../shared/extension-repo').ReposState>;
  reposPreview(repo: string, id: string): Promise<{ repo: string; id: string; name: string; version: string; size: number; sha256: string; official: boolean; changes: string; source: string }>;
  reposInstall(items: Array<{ repo: string; id: string }>): Promise<Array<{ id: string; ok: boolean; message?: string }>>;
  reposSettings(patch: { autoUpdate?: boolean; sourcesDismissed?: boolean }): Promise<import('../shared/extension-repo').ReposState>;
  onReposChanged(cb: () => void): () => void;
  /** one "Where to watch" row, sent as soon as its source is done */
  onSourcesPartial(cb: (p: { token: string; anilistId: number; alias: AliasInfo }) => void): () => void;
  /** the phone's offline progress, applied on the computer */
  offlineSync(events: Array<{ channel: string; args: unknown[]; at: number }>): Promise<{ applied: number; skippedNewer: number; rejected: number }>;
  clearCache(): Promise<{ ok: boolean }>;
  storageInfo(): Promise<StorageInfo>;
  openDataFolder(): Promise<{ ok: boolean }>;
  clearLogs(): Promise<{ ok: boolean; removed: number }>;
  clearMigrationBackups(): Promise<{ ok: boolean; removed: number }>;
  /** Tray availability + state for the Settings UI. */
  trayStatus(): Promise<TrayStatus>;
  /** Tray "Continue watching" target; navigate there. */
  onTrayContinue(cb: (info: TrayContinueInfo) => void): () => void;
  /** Notification click target; open that anime. */
  onEpisodeNotification(
    cb: (info: { sourceId: string; animeId: string }) => void
  ): () => void;
  /** Window was hidden to the tray; pause playback. */
  onTrayWindowHidden(cb: () => void): () => void;
  /** Protocol URL that serves a cover from the main-process cache. */
  coverUrl(url: string): Promise<string>;
  coverInfo(): Promise<CoverCacheInfo>;
  clearCovers(): Promise<{ ok: boolean; removed: number }>;
  appInfo(): Promise<{ version: string; dataDir: string }>;
  /** Accent theme + appearance resolved in main at window creation (sync). */
  bootTheme:
    | {
        accent: string;
        hover: string;
        soft: string;
        onAccent: string;
        uiScale: number;
        reduceMotion: boolean | null;
        themeMode: ThemeMode;
      }
    | null;
}

declare global {
  interface Window {
    sakuga: SakugaApi;
    /** Set when the UI runs over the remote browser bridge, not Electron. */
    sakugaRemote?: boolean;
  }
  interface HTMLElement {
    /** Optional cleanup hook set by views that own resources. */
    destroy?: () => void;
  }
}

export {};
