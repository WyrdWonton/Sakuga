/**
 * Single source of truth for the `window.sakuga` bridge surface.
 *
 * The Electron preload (core/preload.ts) and the remote browser bridge
 * (ui/remote/bridge.ts) must expose EXACTLY the same method names. This
 * module fixes those names and their IPC/remote channels so the two
 * implementations can never drift apart. The TypeScript type in
 * ui/global.d.ts (SakugaApi) remains the contract for argument shapes and
 * return types; only the NAMES and CHANNELS live here.
 *
 * - BRIDGE_INVOKE: plain methods, forwarded positionally as
 *   `(...args) => invoke(channel, ...args)`. Both bridges auto-build these
 *   via buildPlainInvokeMethods().
 * - BRIDGE_INVOKE_SPECIAL: invoke methods whose args or return value are
 *   handled per bridge (object-wrapping, cover-URL remap). Hand-written in
 *   each bridge, but the channel lives here.
 * - BRIDGE_EVENTS: event-subscription methods (on*), mapped to the event
 *   channel they listen to. Hand-written in each bridge (typed callbacks).
 */

/** Plain invoke methods: exposed name -> channel. Positional forward. */
export const BRIDGE_INVOKE: Readonly<Record<string, string>> = {
  listExtensions: 'extensions:list',
  // manga (core/manga-ipc.ts) - its own sources, library and cache.
  mangaSources: 'manga:sources',
  mangaSearch: 'manga:search',
  mangaLatest: 'manga:latest',
  mangaDetails: 'manga:details',
  mangaChapters: 'manga:chapters',
  mangaPages: 'manga:pages',
  mangaLibraryGet: 'manga:library:get',
  mangaLibraryAdd: 'manga:library:add',
  mangaFind: 'manga:find',
  mangaTitleProgress: 'manga:title:progress',
  mangaProgressSave: 'manga:progress:save',
  mangaChapterRead: 'manga:chapter:read',
  mangaCacheInfo: 'manga:cache:info',
  mangaCacheClear: 'manga:cache:clear',

  extensionHealth: 'extensions:health',
  testExtension: 'extensions:test',
  setExtensionEnabled: 'extensions:setEnabled',
  removeExtension: 'extensions:remove',
  installExtensionPreview: 'extensions:install:preview',
  installExtensionConfirm: 'extensions:install:confirm',
  // the grid asks AniList for TITLES (`browse:search` re-typed
  // in the same commit its consumer stopped using the old shape). The
  // cross-source search keeps existing under its own name for the titles
  // nothing matched and for "also available on" — its rows are per-source and
  // are never presented as a match.
  browseTitles: 'browse:search',
  searchCross: 'sources:search',
  // the Search section's Tags values (the provider's own tag
  // names). Data out, no file and no token — the same class as the grid.
  searchTagValues: 'search:tag-values',
  searchLinkSources: 'search:link-sources',
  anilistAutoSyncStatus: 'anilist:autosync:status',
  anilistImport: 'anilist:import',
  getLatest: 'browse:latest',
  recordSearch: 'searches:record',
  listRecentSearches: 'searches:list',
  removeRecentSearch: 'searches:remove',
  clearRecentSearches: 'searches:clear',
  // the identity surface. A library entry IS an AniList title;
  // what it can be played from is a list of source rows (aliases), and episode
  // progress that has to survive a source change is keyed by the episode number
  // the app showed. Names are shared here so the preload and the remote bridge
  // can never drift; core/remote/policy.ts decides what a phone may call.
  aliasesGet: 'anime:aliases:get',
  sourcesFind: 'anime:sources:find',
  aliasConfirm: 'anime:alias:confirm',
  getTitleMeta: 'title:detail',
  titleProgressGet: 'title:progress:get',
  titleProgressSave: 'title:progress:save',
  titleProgressClear: 'title:progress:clear',
  addLibraryForTitle: 'library:add:title',
  getDetails: 'anime:details',
  getEpisodes: 'anime:episodes',
  getServers: 'anime:servers',
  serverNamePriority: 'servers:priority',
  setServerNamePriority: 'servers:priority:set',
  getStream: 'anime:stream',
  cancelStream: 'stream:cancel',
  // a resolved stream failed to play -> mark the server as
  // failing (6 h memory). ids only, like stream:cancel.
  resolverMarkFailure: 'resolver:mark-failure',
  // per-server ad-free override + the remembered failure for
  // one server (embed player control, desktop + phone). ids only.
  resolverOverrideGet: 'resolver:override-get',
  resolverOverrideSet: 'resolver:override-set',
  resolverFailure: 'resolver:failure',
  getLastGoodServer: 'play:lastGoodGet',
  setLastGoodServer: 'play:lastGoodSet',
  getAnimeOpening: 'opening:get',
  getSkipTimes: 'skip:times',
  setAnimeOpening: 'opening:set',
  clearAnimeOpening: 'opening:clear',
  listBookshelves: 'bookshelves:list',
  createBookshelf: 'bookshelves:create',
  renameBookshelf: 'bookshelves:rename',
  deleteBookshelf: 'bookshelves:delete',
  reorderBookshelves: 'bookshelves:reorder',
  setAutoShelves: 'shelves:auto:set',
  // downloads (core/downloads/ipc.ts)
  downloadsList: 'downloads:list',
  downloadsFor: 'downloads:for',
  downloadsAdd: 'downloads:add',
  downloadsJob: 'downloads:job',
  downloadsAll: 'downloads:all',
  downloadsSwitch: 'downloads:switch',
  downloadsDelete: 'downloads:delete',
  downloadsPickFolder: 'downloads:folders:pick',
  downloadsSetFolders: 'downloads:folders:set',
  downloadsSettings: 'downloads:settings',
  downloadsRescan: 'downloads:rescan',
  downloadsRuleGet: 'downloads:rule:get',
  downloadsRuleSet: 'downloads:rule:set',
  downloadsRuleRemove: 'downloads:rule:remove',
  downloadsAutoPause: 'downloads:auto:pause',
  // the phone remote for the computer's player
  playerState: 'player:state',
  playerStateGet: 'player:state:get',
  playerRemote: 'player:remote',
  playerPlayOnComputer: 'player:playOnComputer',
  // extension repositories (computer only)
  titleForRow: 'title:forRow',
  fillerGet: 'anime:filler',
  reposState: 'repos:state',
  reposRefresh: 'repos:refresh',
  reposAdd: 'repos:add',
  reposRemove: 'repos:remove',
  reposPreview: 'repos:preview',
  reposInstall: 'repos:install',
  reposSettings: 'repos:settings',
  offlineSync: 'offline:sync',
  // app updates (core/updater.ts), the computer only
  updateStatus: 'update:status',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  listLibrary: 'library:list',
  kickEpisodeRefresh: 'library:kickRefresh',
  getLibraryEntry: 'library:get',
  addLibrary: 'library:add',
  removeLibrary: 'library:remove',
  setBookshelves: 'library:setBookshelves',
  setLibraryStatus: 'library:setStatus',
  setContinueHidden: 'library:continue:hide',
  updateLibraryFields: 'library:fields:update',
  addLibraryTag: 'library:tag:add',
  removeLibraryTag: 'library:tag:remove',
  listTags: 'library:tags:list',
  getProgress: 'progress:get',
  saveProgress: 'progress:save',
  clearProgress: 'progress:clear',
  setEpisodeWatched: 'progress:setWatched',
  markUpToWatched: 'progress:markUpTo',
  listHistory: 'history:list',
  clearHistory: 'history:clear',
  stats: 'stats:get',
  logoSvg: 'logo:svg',
  setWindowIcon: 'window:set-icon',
  setTrayIcon: 'window:set-tray-icon',
  getSettings: 'settings:get',
  saveSettings: 'settings:save',
  adblockStatus: 'adblock:status',
  adblockUpdate: 'adblock:update',
  embedGuardStats: 'embed:guard:stats',
  embedSetCurrent: 'embed:setCurrent',
  embedGetProtection: 'embed:protection',
  // ad-free playback (Settings; desktop only, policy deny).
  resolverFailures: 'resolver:failures',
  resolverClearFailure: 'resolver:clear-failure',
  resolverAttempts: 'resolver:attempts',
  serverProtectionSet: 'server-protection:set',
  serverProtectionRemoteList: 'server-protection:remote:list',
  backupExport: 'backup:export',
  backupImportPick: 'backup:import:pick',
  malSearch: 'mal:search',
  malTest: 'mal:test',
  malTestAnilist: 'mal:testAnilist',
  getSeasonNow: 'mal:seasonNow',
  discoverSchedule: 'mal:discover:schedule',
  discoverTop: 'mal:discover:top',
  discoverGenres: 'mal:discover:genres',
  discoverGenreAnime: 'mal:discover:genreAnime',
  discoverRandom: 'mal:discover:random',
  getMalRelations: 'mal:relations',
  getMalRecommendations: 'mal:recommendations',
  getMalTrailer: 'mal:trailer',
  getMalAnime: 'mal:getById',
  openExternal: 'openExternal',
  getReadme: 'app:readme',
  diagnosticsSnapshot: 'diagnostics:snapshot',
  networkChecks: 'diagnostics:network-checks',
  diagnosticsLogs: 'diagnostics:logs',
  diagnosticsClearLogs: 'diagnostics:clear-logs',
  openLogsDir: 'app:open-logs-dir',
  saveReport: 'diagnostics:save-report',
  malMatch: 'mal:match',
  malMatchCancel: 'mal:matchCancel',
  malReviewList: 'mal:reviewList',
  malSkip: 'mal:skip',
  malUnskip: 'mal:unskip',
  // the Export page's AniList half. `anilistPlan` is a read-
  // only summary (the phone may see it); `anilistConnect` needs the browser
  // hand-off where Sakuga runs, and `anilistWrite` changes another site's
  // list - both are denied to a remote client, which gets a page reason.
  anilistPlan: 'anilist:plan',
  anilistStatus: 'anilist:status',
  anilistConnect: 'anilist:connect',
  anilistWrite: 'anilist:write',
  clearCache: 'cache:clear',
  storageInfo: 'storage:info',
  openDataFolder: 'storage:openFolder',
  clearLogs: 'storage:clearLogs',
  clearMigrationBackups: 'storage:clearBackups',
  trayStatus: 'tray:status',
  coverInfo: 'covers:info',
  clearCovers: 'covers:clear',
  appInfo: 'app:info',
  remoteStatus: 'remote:status',
  remoteOverview: 'remote:overview',
  remotePairing: 'remote:pairing',
  remotePairingStart: 'remote:pairing-start',
  remoteDevices: 'remote:devices',
  remoteDeviceRevoke: 'remote:device-revoke',
  remoteDevicesRevokeAll: 'remote:devices-revoke-all',
  remoteAddresses: 'remote:addresses',
  remoteQr: 'remote:qr',
  // the connection self-test. The NAME is shared (the bridge and the
  // preload build their methods from this one map - see the parity test), but
  // it is classified 'deny' in core/remote/policy.ts, so a paired phone's call
  // gets the same generic error every other desktop-only channel gets. The
  // split is deliberate: name parity is an architecture invariant, and the
  // policy table is the single place that decides what a remote client may
  // actually do. Same pattern as remote:status / remote:devices / remote:qr.
  remoteSelftest: 'remote:selftest'
};

/**
 * Invoke methods with per-bridge handling: `coverUrl` remaps the returned
 * `covercache://` URL to `/cover/` on the remote; the three MAL/backup
 * methods wrap their positional args into a single object before invoking.
 */
export const BRIDGE_INVOKE_SPECIAL: Readonly<Record<string, string>> = {
  coverUrl: 'covers:url',
  malConfirm: 'mal:confirm',
  malExport: 'mal:export',
  backupImportApply: 'backup:import:apply'
};

/** Event-subscription methods: exposed name -> event channel. */
export const BRIDGE_EVENTS: Readonly<Record<string, string>> = {
  onEmbedBlocked: 'embed:blocked',
  onMalMatchProgress: 'mal:matchProgress',
  onNetDegraded: 'net:degraded',
  onTrayContinue: 'tray:continue',
  onEpisodeNotification: 'episode:notification',
  onTrayWindowHidden: 'tray:window-hidden',
  onDownloadsChanged: 'downloads:changed',
  onUpdateStatus: 'update:status',
  onPlayerState: 'player:state',
  onPlayerRemote: 'player:remote',
  onPlayerOpen: 'player:open',
  onReposChanged: 'repos:changed',
  onSourcesPartial: 'anime:sources:partial'
};

/** Channel the renderer `log()` posts to (ipcRenderer.send, not invoke). */
export const BRIDGE_LOG_CHANNEL = 'log';

/**
 * Every key on `window.sakuga`: the 103 SakugaApi methods plus the
 * synchronous `bootTheme` property. Order is stable; tests compare the set
 * against the ui/global.d.ts contract.
 */
export const BRIDGE_METHOD_NAMES: readonly string[] = [
  'bootTheme',
  'log',
  ...Object.keys(BRIDGE_INVOKE),
  ...Object.keys(BRIDGE_INVOKE_SPECIAL),
  ...Object.keys(BRIDGE_EVENTS)
];

/**
 * Build the plain positional-forward invoke methods from BRIDGE_INVOKE.
 * `invoke` is the transport (ipcRenderer.invoke on desktop, a fetch-based
 * call on the remote). Each built method is `(...args) => invoke(channel, ...args)`.
 */
export function buildPlainInvokeMethods(
  invoke: (channel: string, ...args: unknown[]) => unknown
): Record<string, (...args: unknown[]) => unknown> {
  const out: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [name, channel] of Object.entries(BRIDGE_INVOKE)) {
    out[name] = (...args: unknown[]) => invoke(channel, ...args);
  }
  return out;
}
