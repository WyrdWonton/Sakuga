/**
 * IPC contract between the Electron main process and the renderer.
 * All calls are invoke/handle pairs; the renderer sees them through the
 * typed `sakuga` bridge exposed by core/preload.ts.
 */

import type {
  AnimeDetails,
  AnimeEntry,
  Episode,
  Server,
  Stream
} from './extension-api';
import type { EnvSnapshot, NetworkCheckResult } from './diagnostics';
// the grid's rows ARE the provider-neutral meta the Discover
// views already carry (AniList answers, MyAnimeList can fill a gap) — one shape
// for that data, not a second copy here.
import type { AnimeMeta } from './mal';
import type { SearchFilterInput, RejectedOption } from './search-surface';
import type { LogEntry } from './log';
import type { SubDubPref } from './server-pick';
import type { OpeningRange } from './opening';
import type { ThemeMode } from './appearance';
import type { TitleLanguage } from './title-language';

/** What the renderer receives for an installed extension. */
export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  baseUrl: string;
  enabled: boolean;
  /** True when the extension implements the optional getLatest() feed. */
  hasLatest: boolean;
  /** Stored under <dataDir>; bundled when absent/false. */
  userInstalled?: boolean;
  /** SHA-256 of the stored snapshot for user-installed extensions. */
  sha256?: string;
  /** The URL the user entered when the extension was installed. */
  sourceUrl?: string;
  /** installed from an extension repository (updates come from there) */
  fromRepo?: boolean;
  /** Present when the extension failed to load (bad code, missing methods). */
  loadError?: string;
  /** what the extension says it offers (metadata.audio /.player). */
  audio?: Array<'sub' | 'dub'>;
  player?: 'app' | 'site' | 'mixed';
}

/** Downloaded snapshot for review. */
export interface ExtensionPreview {
  /** The URL exactly as the user entered it. */
  sourceUrl: string;
  /** The final raw URL after conversion/redirects. */
  rawUrl: string;
  size: number;
  sha256: string;
  redirects: number;
  /** Full source text, shown read-only in the warning flow. */
  source: string;
}

/** Snapshot handed back to main for install. */
export interface ExtensionInstallConfirm {
  sourceUrl: string;
  rawUrl: string;
  /** SHA-256 shown in the preview; main re-verifies the bytes match. */
  sha256: string;
  fileContents: string;
}

export interface SearchOptions {
  query: string;
  page: number;
  /** Restrict to specific extensions; empty = all enabled. */
  extensionIds?: string[];
}

// the name says what the rows ARE. Per-source rows from asking
// every source, never presented as a match (the cross-source search stays
// possible as a fallback for the titles nothing matched). The old name for this
// was the Browse search's own type; the Browse grid is AniList titles now
// (`BrowseTitlesResult` below), and this shape stays only for callers that
// genuinely want per-source rows.
export interface CrossSourceResults {
  /** Rows per extension id. */
  byExtension: Record<string, AnimeEntry[]>;
  /** Extensions that errored while searching, with what they said. */
  errors: Record<string, string>;
}

/** One page of the Browse grid: AniList TITLES, not source rows. What a title
 *  can be played from is the title page's question, answered when it opens — a
 *  count over a row here would be a guess about rows the verification rules
 *  never accepted. */
export interface BrowseTitlesOpts {
  query: string;
  page: number;
  /** The Search section's sort control. Absent = the provider's
   *  default; an unverified key is reported back, never sent. */
  sort?: string | null;
  /** The Search section's filters. An off control contributes
   *  nothing; a value the provider does not know is reported back. */
  filters?: SearchFilterInput | null;
  /** The other names a title that is ALREADY ON THE PAGE goes by, when the
 * typed text is one of them. Some spellings answer nothing
   *  at the provider (measured: 'Atak Tytanów', 'Ataque dos Titãs'), and an
   *  empty page has no card to read names from — the page the user was just
   *  looking at does. Computed by `altNamesForShown` in shared/title-identity.ts
   *  and capped, so this is a handful of short strings, never a grid. */
  altNames?: string[];
  /** 'MANGA' searches manga (default anime). */
  media?: 'ANIME' | 'MANGA';
}


export interface BrowseTitlesResult {
  entries: AnimeMeta[];
  /** AniList's own `pageInfo.hasNextPage` — the only paging signal read. */
  hasNextPage: boolean;
  /** What AniList said when it did not answer; null = it answered. */
  error: string | null;
  /** Controls the provider could not be asked about, so the grid says why it
   *  looks smaller/different rather than silently dropping a filter. */
  rejected: RejectedOption[];
}

/** One tag the provider knows (`MediaTagCollection`). `rank` exists in the
 *  provider's shape but measured 430/430 tags answer `null` for it on 2026-11-04,
 *  so nothing here is ordered by it — the Search section's Tags control asks by
 * name and resolves that name against these values. */
export interface TagValueInfo {
  name: string;
  rank: number | null;
  /** AniList's category ("Cast-Main Cast", "Setting-Scene", …). */
  category?: string;
  /** an adult tag (shown only with the adult setting). */
  isAdult?: boolean;
}

/** a streaming / reading site AniList knows (Advanced: Streaming on / Readable on). */
export interface LinkSourceInfo {
  id: number;
  site: string;
  language: string | null;
}

/** The provider's tag names, or what it said when it did not answer. */
export interface TagValuesResult {
  values: TagValueInfo[];
  error: string | null;
}

/** One row of the recent-searches dropdown. */
export interface RecentSearch {
  query: string;
  lastUsedAt: number;
  useCount: number;
}

/** MAL matching progress: done/total entries + current title. */
export interface MalMatchProgressInfo {
  done: number;
  total: number;
  title: string;
}

/** MAL matching outcome. */
export interface MalMatchSummaryInfo {
  total: number;
  matched: number;
  uncertain: number;
  unmatched: number;
  cancelled: boolean;
  /** True when the metadata service went down mid-run. */
  serviceDown: boolean;
}

/** One candidate offered for an uncertain MAL match. */
export interface MalCandidateInfo {
  /**
   * The candidate's id in its own space. For an AniList-only title (no
   * `idMal`) that is the AniList id, and `anilistId` repeats it.
   */
  malId: number;
  title: string;
  episodes: number | null;
  anilistId: number | null;
}

/** One library entry as shown in the MAL review screen. */
export interface MalReviewEntry {
  libraryId: number;
  title: string;
  status: LibraryStatus;
  /** Number of episodes marked watched. */
  watched: number;
  /** Known total episode count in Sakuga, or null. */
  knownEpisodes: number | null;
  /** null = no MAL match found yet. */
  mal: {
    malId: number;
    /** 'anilist' = matched through AniList, which has no MyAnimeList id. */
    idSpace: 'mal' | 'anilist';
    anilistId: number | null;
    title: string;
    episodes: number | null;
    /** User-confirmed (or from a stored mal_id): never re-asked. */
    confirmed: boolean;
    verdict: 'matched' | 'uncertain';
    /** Top candidates from the match run (up to 5). */
    candidates: MalCandidateInfo[];
  } | null;
  /** Skipped entries are not exported. */
  skipped: boolean;
}

/** Result of a MAL review action. */
export interface MalActionResult {
  ok: boolean;
  error?: string;
}

export interface MalExportResult {
  ok: boolean;
  /** True when the user closed the save dialog without choosing a file. */
  cancelled?: boolean;
  /** Number of titles written (0 when cancelled). */
  count?: number;
  /** Path of the written file (desktop). */
  path?: string;
  /** Remote: download payload the browser bridge saves as a file. */
  filename?: string;
  mime?: string;
  content?: string;
  error?: string;
}

/**
 * The Export page's AniList half.
 *
 * `AnilistPlanInfo` is what the page shows BEFORE anything is sent, and it is
 * generated from the same rows the write sends — the page cannot describe a
 * write it will not make. `fields` names, in the user's words, what each row
 * carries (status / progress / score / notes), so the summary is never a
 * guess about a row.
 */
export interface AnilistPlanInfo {
  writes: Array<{
    title: string;
    status: LibraryStatus;
    anilistId: number;
    fields: string[];
  }>;
  skipped: Array<{ title: string; reason: string }>;
}

export interface AnilistWriteResult {
  ok: boolean;
  written: number;
  /** Rows the provider did not accept, with the provider's own words. */
  rejected: Array<{ title: string; message: string }>;
  rateLimited: boolean;
  /** `no-registration` / `anonymous-schema` / `invalid-token` when nothing ran. */
  failure?: string;
}

export interface AnilistConnectInfo {
  ok: boolean;
  failure?: string;
  message?: string;
  /** The address AniList has to return to — the user's registration names it. */
  redirectUri?: string;
}

/** Row counts per table in a backup file or import result. */
export interface BackupCounts {
  bookshelves: number;
  library: number;
  memberships: number;
  episodeProgress: number;
  /** Watch-history events. */
  watchEvents: number;
  malMap: number;
  malSkip: number;
  recentSearches: number;
  /** Tag definitions. */
  tags: number;
  /** Tag-to-title links. */
  libraryTags: number;
  /** Source rows an entry is an alias of. */
  sourceMap: number;
  /** Episode progress under the entry, by the episode number it showed. */
  titleProgress: number;
}

/** Human-facing summary of a validated backup file. */
export interface BackupSummary {
  schemaVersion: number;
  appVersion: string;
  exportedAt: number;
  counts: BackupCounts;
  hasSettings: boolean;
}

export type BackupImportMode = 'replace' | 'merge';

export interface BackupExportResult {
  ok: boolean;
  /** True when the user closed the save dialog without choosing a file. */
  cancelled?: boolean;
  path?: string;
  counts?: BackupCounts;
  /** Remote: download payload the browser bridge saves as a file. */
  filename?: string;
  mime?: string;
  content?: string;
  error?: string;
}

export interface BackupImportPickResult {
  ok: boolean;
  cancelled?: boolean;
  path?: string;
  summary?: BackupSummary;
  error?: string;
}

export interface BackupImportApplyResult {
  ok: boolean;
  counts?: BackupCounts;
  error?: string;
}

/** Cover image cache usage. */
export interface CoverCacheInfo {
  sizeBytes: number;
  fileCount: number;
  capBytes: number;
}

/** Storage panel: data-folder path + sizes in bytes. */
/** Tray availability + state for the Settings UI. */
export interface TrayStatus {
  supported: boolean;
  active: boolean;
}

/** Target of the tray "Continue watching" item. */
export interface TrayContinueInfo {
  title: string;
  sourceId: string;
  animeId: string;
  /** Which source row the last episode came from. Same rule
   *  as the library's own play control: an entry that never recorded one is
   *  its own row. */
  lastSourceId: string | null;
  lastAnimeId: string | null;
  lastEpisodeId: string | null;
}

export interface StorageInfo {
  dataDir: string;
  database: number | null;
  logs: number;
  coverCache: number;
  metadataCache: number;
  migrationBackups: { count: number; bytes: number };
}

export interface SettingsData {
  /** Preferred extension id when multiple have the same title. */
  defaultExtensionId: string | null;
  /** User-ordered source priority list; empty = default order. */
  sourcePriority?: string[];
  /** Prefer sub or dub servers when picking automatically. */
  restoreLastPage: boolean;
  subDubPreference: SubDubPref;
  /** Cover cache size cap in MB, 50-2000. */
  coverCacheSizeMB: number;
  /** manga chapter languages (ISO codes as MangaDex uses them). */
  mangaLanguages?: string[];
  /** include erotica / pornographic manga. */
  mangaAdult?: boolean;
  /** include adult anime in AniList search and lists. */
  anilistAdult?: boolean;
  /** write each entry's change to AniList automatically. */
  anilistAutoSync?: boolean;
  /** auto bookshelves by AniList genre, per media (off by default). */
  autoShelvesAnime?: boolean;
  autoShelvesManga?: boolean;
  /** which AniList title language the app shows. 'romaji' keeps
   *  today's behaviour; source names (Browse rows) are never touched. */
  titleLanguage?: TitleLanguage;
  /** downloads (core/downloads/service.ts) */
  downloadFolders?: string[];
  downloadDefaultFolder?: string | null;
  downloadConcurrency?: number;
  downloadQuality?: 'highest' | '1080p' | '720p' | '480p';
  downloadAudio?: 'sub' | 'dub' | 'none';
  downloadPlayChoice?: 'ask' | 'download' | 'stream';
  /** automatic downloads paused (rules kept) */
  autoDownloadsPaused?: boolean;
  /** manga image cache size cap (MB). */
  mangaCacheSizeMB?: number;
  /** remove the oldest manga images when the cache nears its cap. */
  mangaCacheAutoClear?: boolean;
  /** reader column width on desktop (px). */
  readerWidth?: number;
  /** a small gap between pages in the reader. */
  readerGap?: boolean;
  /** UI scale percent, 80-140. */
  uiScale: number;
  /** Reduce motion: true/false, or null = follow the system. */
  reduceMotion: boolean | null;
  /** Show the system tray icon. */
  showTrayIcon: boolean;
  /** Close button hides the window to the tray. */
  closeToTray: boolean;
  /** Notify about new episodes. */
  notifyNewEpisodes?: boolean;
  /** New-episode check interval in minutes, 5-720. */
  notificationIntervalMinutes?: number;
  /** Only titles with status Watching. */
  notifyOnlyWatching?: boolean;
  /** Only favorite titles. */
  notifyOnlyFavorites?: boolean;
  /** Server name to prefer when playback starts ("" = first available). */
  defaultServer: string;
  autoplayNext: boolean;
  /** Default subtitle language code, or "none". */
  defaultSubtitle: string;
  /** Playback percent (50-100) at which an hls/mp4 episode is watched. */
  watchedThreshold: number;
  /** Try the next server automatically when a stream fails (default on). */
  autoServerFallback?: boolean;
  /** Try and show hls/mp4 servers before embed ones. */
  preferAdFreeServers?: boolean;
  /** Skip straight to the end of the stored opening (default off). */
  autoSkipOpenings?: boolean;
  /** skip endings automatically (AniSkip times). */
  autoSkipEndings?: boolean;
  /** Resume from the saved position without prompting (default off). */
  alwaysResume?: boolean;
  /** Remembered player volume 0..1 (default 1). */
  playerVolume?: number;
  /** Remembered mute state (default off). */
  playerMuted?: boolean;
  /** Remembered playback speed 0.5..2 (default 1). */
  playerSpeed?: number;
  /** Last library sort/filter; absent on older installs. */
  libraryView?: LibraryViewState | null;
  /** Phone-layout view mode + card size; separate from libraryView. */
  libraryViewPhone?: LibraryViewPhoneState | null;
  /** Favorites sort to the top within any library sort. */
  showFavoritesFirst?: boolean;
  /** User-supplied MAL Client ID (32 hex) or null; null = AniList only. */
  malClientId?: string | null;
  /**
 * AniList export: the Client ID of an app the user
   * registered at AniList, plus the redirect URI that registration lists
   * (the app shows the user the exact address it will use). null/absent
   * = the page only says what it needs.
   */
  anilistClientId?: string | null;
  anilistRedirect?: string | null;
  /**
 * The token AniList gave THIS device. Kept on the device
   * only: `core/backup.ts` never writes it to a backup file, no log line
   * carries it, and no page shows it - a token is data, not a control.
   */
  anilistToken?: string | null;
  anilistRefresh?: string | null;
  /** Token expiry in epoch ms, 0 = the provider did not say. */
  anilistExpiresAt?: number;
  /** Custom accent color (#rrggbb) or null/absent = default accent. */
  accentColor?: string | null;
  /** Beige/dark theme mode: 'dark' (default), 'light', 'auto'. */
  themeMode?: ThemeMode;
  /** Stale-title threshold in days, 30-365. */
  staleThresholdDays?: number;
  /** id -> epoch seconds a stale-title dismissal expires. */
  staleDismissals?: Record<string, number> | null;
  /** Block ads/trackers in embedded players. */
  blockAdsInEmbeds?: boolean;
  /** Block popups/redirects from embedded players. */
  blockEmbedPopups?: boolean;
  /** Embedded player protection level. */
  embedProtectionLevel?: 'standard' | 'strict';
  /** Clear embedded-site cookies/storage when the app closes (default on). */
  clearEmbedStorageOnExit?: boolean;
  /** Custom Adblock Plus rules, one per line. */
  customFilterRules?: string;
  /** Sites with protection turned off (hostnames). */
  protectionOffSites?: string[];
  /** Ad-free playback resolver: auto = remote/phone only, always = desktop too, off = iframe only. */
  embedResolver?: 'auto' | 'always' | 'off';
  /** Resolver capture timeout in ms. */
  resolverTimeoutMs?: number;
  /** Allow phone access. */
  remoteEnabled?: boolean;
  /** local = loopback only; tailscale (default); lan = + private ranges. */
  remoteMode?: 'local' | 'tailscale' | 'lan';
  /** Remote access port (default 47800; a busy port is reported, not re-picked). */
  remotePort?: number;
  /** Keep the computer awake while remote access is on. */
  remoteKeepAwake?: boolean;
  /** paired phones may control the computer's player (default on) */
  remoteControlPlayback?: boolean;
  /** extension repositories the user added (index URLs) */
  extensionRepos?: string[];
  /** install official, signed extension updates without asking */
  extensionAutoUpdate?: boolean;
  /** "Don't show again" on the first-launch Get sources dialog */
  sourcesPromptDismissed?: boolean;
  /** Extra hostnames accepted by the DNS-rebinding check. */
  remoteExtraHosts?: string[];
}

/** A server the resolver remembers as failing (Settings list). */
export interface ResolverFailureInfo {
  serverKey: string;
  failedAt: number;
  /** ResolveFailureReason as stored (the DB column is TEXT). */
  reason: string;
}

/** One resolver attempt, newest first, max 10 kept (Settings list, 2c). */
export interface ResolverAttemptInfo {
  host: string;
  path: string;
  at: number;
  ok: boolean;
  reason: string;
  ms: number;
}

/** Ad/tracker blocking status. */
export interface AdblockStatusInfo {
  ready: boolean;
  source: 'seed' | 'cache' | 'network';
  lists: string[];
  lastUpdated: number | null;
  ruleCount: number;
  sessionBlocked: number;
  allTimeBlocked: number;
  top: { host: string; count: number }[];
}

/** Result of a filter-list update request. */
export interface AdblockUpdateResult {
  ok: boolean;
  updated: boolean;
  reason?: string;
  ruleCount?: number;
}

/** Blocked-request counter kinds for embedded players. */
export type EmbedGuardKind =
  | 'popup'
  | 'top-navigation'
  | 'scheme'
  | 'download'
  | 'permission';

/** Embed guard counters + recent events. */
export interface EmbedGuardStats {
  counters: Record<EmbedGuardKind, number>;
  events: { kind: EmbedGuardKind; host: string; ts: number }[];
}

/** The embed document the player currently loads. */
export interface CurrentEmbedInfo {
  url: string;
  serverKey: string;
}

/** Effective protection state for the current embed. */
export interface EmbedProtectionState {
  url: string | null;
  serverKey: string | null;
  level: 'standard' | 'strict' | 'off' | 'sandboxed';
  /** True when the strict sandbox CSP reached the embed document. */
  headerApplied: boolean;
}

/** A blocked embedded-player event sent to the renderer. */
export interface EmbedBlockedEvent {
  kind: EmbedGuardKind;
  host: string;
}

/** A user-created bookshelf for grouping library anime. */
export interface BookshelfInfo {
  id: number;
  name: string;
  /** Number of library entries in this bookshelf. */
  count: number;
}

export type LibraryStatus =
  | 'watching'
  | 'completed'
  | 'on_hold'
  | 'dropped'
  | 'plan_to_watch';

/** Sort orders for the library grid. */
export type LibrarySort =
  | 'last-watched'
  | 'title-asc'
  | 'title-desc'
  | 'date-added'
  | 'unwatched'
  | 'score-desc'
  | 'score-asc'
  | 'started-desc'
  | 'started-asc'
  | 'finished-desc'
  | 'finished-asc';

/** Bookshelf filter: null = All, a number = that bookshelf, 'none' = No bookshelf. */
export type BookshelfFilter = number | 'none' | null;

/** Library view options; persisted inside LibraryViewState. */
export type LibraryGridSize = 'small' | 'medium' | 'large';
export type LibraryViewMode = 'grid' | 'list';
export interface LibraryBadgeToggles {
  unwatched: boolean;
  status: boolean;
  score: boolean;
}

/**
 * View mode + card size remembered for the phone layout only.
 * The desktop keeps using libraryView, so the two never interfere.
 */
export interface LibraryViewPhoneState {
  viewMode: LibraryViewMode;
  gridSize: LibraryGridSize;
}

/** Persisted library view state (settings.json); the search text is not persisted. */
export interface LibraryViewState {
  statuses: LibraryStatus[];
  bookshelf: BookshelfFilter;
  sort: LibrarySort;
  /** Active tag names; empty = no tag filter. An entry matches if it has any (OR). */
  tags: string[];
  /** When true, only favorites are shown. */
  favoritesOnly: boolean;
  gridSize: LibraryGridSize;
  viewMode: LibraryViewMode;
  badges: LibraryBadgeToggles;
}

/** One library entry: an anime the user has started watching. */
/**
 * the identity surface.
 *
 * An entry IS an AniList title; what it can be played from is a list of
 * source rows (ALIASES). The evidence is carried with each row on purpose:
 * "which source has this" is a question whose answer can only be
 * as good as its evidence, and the UI shows that evidence rather than
 * inheriting a conclusion. A title nothing matched has no aliases beyond its
 * own row and stays honestly unmatched.
 */
export interface AliasInfo {
  sourceId: string;
  animeId: string;
  /** as the source itself names it — the row's words, not the title's. */
  title: string;
  cover: string;
  /** auto = the resolver picked it; user = the user chose it; ambiguous =
   *  the resolver could not separate the candidates and left them all in. */
  verdict: 'auto' | 'user' | 'ambiguous';
  /** resolver evidence, 0..1 (see shared/title-identity candidateEvidence). */
  confidence: number;
  /** how this row's own rows line up with the title's episodes. */
  mapping: 'number' | 'position';
  /** what the resolver noticed about the row (count-mismatch, merged-parts). */
  notes: string[];
  at: number;
  /** the episode this result was asked for exists on this row (false when no
   *  episode was asked, and for a row that was only read back from the DB) */
  hasRequestedEpisode: boolean;
}

export interface AliasStats {
  nameSearches: number;
  sourcesTried: number;
  candidates: number;
  /** a recorded answer was used: nothing was searched */
  cached: boolean;
  seconds: number;
  errors: Array<{ sourceId: string; message: string }>;
}

export interface SourcesFindResult {
  aliases: AliasInfo[];
  /** rows the resolver could not separate — the UI asks, or takes one. */
  needsChoice: AliasInfo[];
  /** Which library entry this title already is, when one exists (one entry
   *  per title — so the title page reads its own progress rather than asking
   *  the library for a title a title page already has). */
  libraryId: number | null;
  stats: AliasStats;
}

/** Episode progress under an entry, by the 1-based episode number it showed.
 *  This is an ARRAY (not a keyed object) so the number survives JSON as data. */
export interface TitleProgressRow {
  episodeNumber: number;
  position: number;
  duration: number;
  completed: boolean;
  updatedAt: number;
}

export interface LibraryEntryInfo {
  id: number;
  /** 'anime' or 'manga' (one library, two media). */
  media?: 'anime' | 'manga';
  sourceId: string;
  animeId: string;
  /** The title shown for this entry: the stored words, or the AniList
   *  variant for the current title-language setting when the entry is
   *  matched and its variants were fetched. Unmatched rows keep
   *  their own words. */
  title: string;
  /** Every name this entry answers to (stored words + all fetched AniList
   *  variants, deduped). The library's Search box matches against this so a
   *  row is findable in any language it could be shown in. */
  searchTitles?: string[];
  cover: string;
  bookshelfIds: number[];
  status: LibraryStatus;
  knownEpisodeCount: number | null;
  completedEpisodes: number;
  lastEpisodeId: string | null;
  lastEpisodeNumber: number | null;
  /** Which source row that last episode actually came from (
   *  the entry is one title, and the last watch may be on any of its rows).
   *  null = never recorded — the entry’s own row is what was recorded. */
  lastSourceId: string | null;
  lastAnimeId: string | null;
  lastPosition: number;
  lastDuration: number;
  lastWatchedAt: number;
  /** hidden from Continue watching at this time (epoch ms; 0 = shown). */
  cwHiddenAt?: number;
  /** When the entry was added to the library (ms epoch). */
  addedAt: number;
  /** Matched MyAnimeList id or null. */
  malId: number | null;
  /** The AniList title this entry IS, or null when nothing
   *  matched it — the UI says "unmatched" rather than pretending it knows. */
  anilistId: number | null;
  /** The source rows that carry this title (its aliases), attached where the
   *  row is converted (core/ipc.ts `toEntryInfo`) so the six consumers —
   *  library grid, library list, phone card, history, statistics, Continue
   *  Watching — cannot be handed different identities. The words shown for
   *  them come from shared/library-identity.ts. */
  aliases: AliasInfo[];
  /** User score 1..10 or null. */
  score: number | null;
  /** Free-form notes, max 4000 chars. */
  notes: string;
  /** Epoch seconds or null. */
  startedAt: number | null;
  /** Epoch seconds or null. */
  finishedAt: number | null;
  /** Favorite flag. */
  favorite: boolean;
  /** Tag names. */
  tags: string[];
}

/** Patchable per-title fields. Only provided keys are written. */
export interface LibraryFieldsPatch {
  score?: number | null;
  notes?: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  favorite?: boolean;
}

export interface EpisodeProgressInfo {
  position: number;
  duration: number;
  completed: boolean;
}

export type ProgressMapInfo = Record<string, EpisodeProgressInfo>;

/**
 * One weekly airing-schedule entry, normalized in the main process
 *. The time is the broadcast
 * time in UTC hours so the renderer can show it in the local time zone.
 *
 * Identity is provider-neutral: `anilistId` is always set for AniList-served
 * rows, `malId` is null when the title has no MyAnimeList entry.
 */
export interface ScheduleEntry {
  malId: number | null;
  /** AniList media id, or null when the row came from MyAnimeList. */
  anilistId?: number | null;
  title: string;
  cover: string;
  /** Day key: 'monday' .. 'sunday'. */
  day: string;
  utcHour: number;
  utcMinute: number;
  /** Normalized status: 'airing' | 'finished' | 'upcoming' | ''. */
  status: string;
  episodesAired: number | null;
  episodesExpected: number | null;
}

/** Filter for /v4/top/anime. */
export type TopKind = 'popular' | 'airing' | 'upcoming' | 'trending';

/** One anime genre. */
export interface GenreEntry {
  /** Display name; also the lookup key (AniList genres have no numeric id). */
  name: string;
  /** MyAnimeList genre id, only when the official API answered (else null). */
  malId: number | null;
  /** Titles in this genre, only when the provider reported one (else null). */
  count: number | null;
}

/** One relation row. */
export interface AnimeRelationEntry {
  malId: number | null;
  /** AniList media id, or null when the row came from MyAnimeList. */
  anilistId?: number | null;
  title: string;
  cover: string;
  /** Relation label, e.g. 'Sequel', 'Prequel'. */
  relation: string;
  /** which medium the related title is. */
  media?: 'anime' | 'manga';
  /** English/native names and synonyms (AniList relations only). */
  altTitles?: string[];
  /** TV, Movie, … as `AnimeMeta.mediaType` (AniList relations only). */
  mediaType?: string | null;
  episodes?: number | null;
}

/** One recommendation row. */
export interface AnimeRecommendationEntry {
  malId: number | null;
  /** AniList media id, or null when the row came from MyAnimeList. */
  anilistId?: number | null;
  title: string;
  cover: string;
  /** which medium the recommended title is. */
  media?: 'anime' | 'manga';
}

/** One row of the airing/top list, normalized in the main process. */
export interface TopAnimeEntry {
  malId: number | null;
  /** AniList media id, or null when the row came from MyAnimeList. */
  anilistId?: number | null;
  title: string;
  cover: string;
  score: number | null;
  /** 1-based rank in the current list, or null. */
  ranked: number | null;
  episodes: number | null;
  status: string;
}

/**
 * Discover list result (stale-while-error). `savedAt` is the epoch-ms of the
 * local cached copy when the live fetch FAILED and the UI is showing saved
 * data; it is null for a fresh live fetch.
 */
/** Which provider served a list (AniList first, official MAL fallback). */
export type DiscoverVia = 'anilist' | 'mal';

export interface DiscoverListResult<T> {
  entries: T[];
  /** Which provider answered (AniList first, official MyAnimeList fallback). */
  via: DiscoverVia;
  savedAt: number | null;
}

/** The bridge API surface (see core/preload.ts for the implementation). */
/**
 * The answer of one "add to the Library" act. `alreadyInLibrary` is the
 * words the page shows ("this anime is already in your library") — a second
 * source's add is not a second row, it is the same entry, and the app says
 * so. `joinedExisting` names which source created the entry, so a page can
 * be honest that the entry came from another source.
 */
export interface LibraryAddOutcome {
  libraryId: number;
  alreadyInLibrary: boolean;
  joinedExisting: boolean;
  /** null = the entry has no AniList identity, which the pages state. */
  anilistId: number | null;
  matchVerdict:
    | 'matched'
    | 'ambiguous'
    | 'unmatched'
    | 'provider-did-not-answer'
    | 'out-of-time'
    | 'not-asked'
    | 'already-recorded';
}

// ---- Settings > Remote access panel types ----
export interface RemotePairingInfo {
  code: string;
  secret: string;
  expiresAt: number;
}

export interface RemoteDeviceEntry {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number;
  revoked: boolean;
}

export interface RemoteAddressesInfo {
  tailscale: string[];
  lan: string[];
  magicDns: string | null;
}

export interface RemotePanelStatus {
  running: boolean;
  port: number;
  error: string | null;
  /** Live open connections (drives the Settings indicator). */
  connected: number;
  deviceCount: number;
}

/** one call replaces the four remote:* panel polls. */
export interface RemoteOverview {
  status: RemotePanelStatus;
  addresses: RemoteAddressesInfo;
  pairing: RemotePairingInfo | null;
  devices: RemoteDeviceEntry[];
}
