/**
 * Backup export/import.
 *
 * A backup is one JSON file:
 *   app            - always "sakuga"
 *   schemaVersion  - backup format version (currently 1)
 *   appVersion     - app version that wrote the file
 *   exportedAt     - export time (ms epoch)
 *   data           - raw rows of the user-data tables (NO cache tables)
 *   settings       - settings.json WITHOUT the MAL Client ID
 *
 * Export:  buildBackup() reads the DB + settings and returns the object.
 * Import:  readBackupFile() + validateBackup() (strict) + applyBackup(),
 * which runs all table writes inside a single SQLite transaction so a
 * failure changes nothing. Settings are written after the transaction
 * commits (serialized first so the write itself cannot fail halfway).
 */
import fs from 'node:fs';
import type { Database } from 'better-sqlite3';
import { getDb, LIBRARY_STATUSES } from '../db/db';
import { loadSettings, saveSettings } from './settings';
import { THEME_MODES } from '../shared/appearance';
import type { SettingsData } from '../shared/ipc';
import type { BackupCounts, BackupImportMode, BackupSummary } from '../shared/ipc';

/**
 * v4: mal_map rows carry `anilist_id` + `id_space` (DB
 * migration 23). Files written by v3 apps have neither, and are normalized to
 * `anilist_id: null, id_space: 'mal'` — every match they contain was found
 * through MyAnimeList, which is the only id space an earlier version knew.
 */
/** 10: bookshelves.auto and library_bookshelves.origin (auto bookshelves). */
/** 11: library title variants (title_romaji/english/native +
 *  title_variants_at, DB migration 33) and settings.titleLanguage — the
 *  title-language option. Files from before it are normalized to null
 *  variants (the app fetches them on the next library render). */
export const BACKUP_SCHEMA_VERSION = 11;
/** Files larger than this are rejected before they are parsed. */
export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
/** Total row cap across all tables in one backup. */
export const MAX_TOTAL_ROWS = 200_000;

const TABLES = [
  'bookshelves',
  'library',
  'library_bookshelves',
  'episode_progress',
  'watch_events',
  'mal_map',
  'mal_skip',
  'recent_searches',
  'tags',
  'library_tags',
  /** Source rows an entry is an alias of. */
  'source_map',
  /** Episode progress under the entry, by the episode number it showed. */
  'title_progress',
  /** the manga reading ledger (schema 8). Since schema 9 manga
   *  entries are `library` rows with media 'manga'; a schema 8 file's
   *  `manga_library` is turned into those rows when it is read. */
  'manga_progress'
] as const;
type TableName = (typeof TABLES)[number];

type Row = Record<string, unknown>;

export interface BackupFile {
  app: 'sakuga';
  schemaVersion: number;
  appVersion: string;
  exportedAt: number;
  data: Record<TableName, Row[]>;
  /** settings.json contents; the MAL Client ID is never included. */
  settings: Row;
}

export type BackupValidation =
  | { ok: true; file: BackupFile; summary: BackupSummary }
  | { ok: false; errors: string[] };

// ---- export ----

export function buildBackup(appVersion: string, dataDirPath: string): BackupFile {
  const d = getDb();
  const data: Record<TableName, Row[]> = {
    bookshelves: d.prepare('SELECT * FROM bookshelves ORDER BY id').all() as Row[],
    library: d.prepare('SELECT * FROM library ORDER BY id').all() as Row[],
    library_bookshelves: d
      .prepare(
        'SELECT * FROM library_bookshelves ORDER BY library_id, bookshelf_id'
      )
      .all() as Row[],
    episode_progress: d
      .prepare(
        'SELECT * FROM episode_progress ORDER BY source_id, anime_id, episode_id'
      )
      .all() as Row[],
    watch_events: d.prepare('SELECT * FROM watch_events ORDER BY id').all() as Row[],
    mal_map: d.prepare('SELECT * FROM mal_map ORDER BY library_id').all() as Row[],
    mal_skip: d.prepare('SELECT * FROM mal_skip ORDER BY library_id').all() as Row[],
    recent_searches: d
      .prepare('SELECT * FROM recent_searches ORDER BY last_used_at DESC, query')
      .all() as Row[],
    tags: d.prepare('SELECT * FROM tags ORDER BY id').all() as Row[],
    library_tags: d
      .prepare('SELECT * FROM library_tags ORDER BY library_id, tag_id')
      .all() as Row[],
    source_map: d
      .prepare('SELECT * FROM source_map ORDER BY library_id, source_id, anime_id')
      .all() as Row[],
    title_progress: d
      .prepare('SELECT * FROM title_progress ORDER BY library_id, episode_number')
      .all() as Row[],
    manga_progress: d
      .prepare('SELECT * FROM manga_progress ORDER BY source_id, manga_id, chapter_id')
      .all() as Row[]
  };
  const settings: Row = { ...loadSettings(dataDirPath) };
  delete settings.malClientId;
  // the AniList half is credentials too - the registration
  // identifies the app, the redirect names a local address on THIS device,
  // and the token is a live write access. A backup carries what the library
  // knows, not the keys of the services it talks to.
  delete settings.anilistClientId;
  delete settings.anilistRedirect;
  delete settings.anilistToken;
  delete settings.anilistRefresh;
  delete settings.anilistExpiresAt;
  // download folders are paths on this computer
  delete settings.downloadFolders;
  delete settings.downloadDefaultFolder;
  return {
    app: 'sakuga',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion,
    exportedAt: Date.now(),
    data,
    settings
  };
}

export function countsOfFile(file: BackupFile): BackupCounts {
  return {
    bookshelves: file.data.bookshelves.length,
    library: file.data.library.length,
    memberships: file.data.library_bookshelves.length,
    episodeProgress: file.data.episode_progress.length,
    watchEvents: file.data.watch_events.length,
    malMap: file.data.mal_map.length,
    malSkip: file.data.mal_skip.length,
    recentSearches: file.data.recent_searches.length,
    tags: file.data.tags.length,
    libraryTags: file.data.library_tags.length,
    sourceMap: file.data.source_map.length,
    titleProgress: file.data.title_progress.length
  };
}

// ---- read + strict validation ----

export function readBackupFile(p: string):
  | { ok: true; value: unknown }
  | { ok: false; error: string } {
  let size: number;
  try {
    size = fs.statSync(p).size;
  } catch {
    return { ok: false, error: 'Could not read the selected file.' };
  }
  if (size === 0) return { ok: false, error: 'File is empty.' };
  if (size > MAX_BACKUP_BYTES) {
    return {
      ok: false,
      error: `File is too large (max ${MAX_BACKUP_BYTES / (1024 * 1024)} MB).`
    };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch {
    return { ok: false, error: 'Could not read the selected file.' };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }
}

type Kind =
  | 'string'
  | 'nonemptyString'
  | 'stringOrNull'
  | 'int'
  | 'intOrNull'
  | 'number'
  | 'numberOrNull'
  | 'bool'
  | 'bool01'
  | 'boolOrNull'
  | 'status'
  | 'verdict'
  | 'idSpace'
  | 'origin'
  | 'objectOrNull'
  | 'stringArray'
  | 'subDub'
  | 'themeMode'
  /** How a source row maps onto the title's episodes. */
  | 'mapping'
  /** How an alias got here: the resolver, the user, or an unresolved choice. */
  | 'aliasVerdict'
  /** who placed a title on a shelf: the user or auto bookshelves. */
  | 'shelfOrigin'
  /** which AniList title language the app shows. */
  | 'titleLanguage';

const ROW_SPECS: Record<TableName, Record<string, Kind>> = {
  bookshelves: { id: 'int', name: 'nonemptyString', position: 'int', auto: 'bool01' },
  library: {
    id: 'int',
    source_id: 'nonemptyString',
    anime_id: 'nonemptyString',
    title: 'string',
    cover: 'string',
    status: 'status',
    last_episode_id: 'stringOrNull',
    /** a manga entry's chapter number may be fractional (10.5) */
    last_episode_number: 'numberOrNull',
    last_position: 'number',
    last_duration: 'number',
    last_watched_at: 'int',
    added_at: 'int',
    known_episode_count: 'intOrNull',
    known_episode_checked_at: 'intOrNull',
    last_notified_episode: 'intOrNull',
    mal_id: 'intOrNull',
    score: 'intOrNull',
    notes: 'string',
    started_at: 'intOrNull',
    finished_at: 'intOrNull',
    favorite: 'bool01',
    /** The AniList title this entry is, or null when nothing matched it. */
    anilist_id: 'intOrNull',
    /** When the resolver last answered for this entry, or null. */
    title_resolved_at: 'intOrNull',
    /** Which source row the last episode came from. The
     *   entry is one title; its last watch may be on any of its source rows,
     *   so the record names that row. null = never recorded. */
    last_source_id: 'stringOrNull',
    last_anime_id: 'stringOrNull',
    /** hidden from Continue watching at this time (epoch ms, 0 = shown). */
    cw_hidden_at: 'int',
    /** (schema 9): 'anime' or 'manga'. */
    media: 'nonemptyString',
    /** (schema 11): the AniList title variants for the title-language
     *   option, or null when never fetched (or AniList had no variant). */
    title_romaji: 'stringOrNull',
    title_english: 'stringOrNull',
    title_native: 'stringOrNull',
    /** When the variants were fetched (epoch ms), null = never. */
    title_variants_at: 'intOrNull'
  },
  library_bookshelves: { library_id: 'int', bookshelf_id: 'int', origin: 'shelfOrigin' },
  episode_progress: {
    source_id: 'nonemptyString',
    anime_id: 'nonemptyString',
    episode_id: 'nonemptyString',
    position: 'number',
    duration: 'number',
    completed: 'bool01',
    updated_at: 'int',
    episode_number: 'intOrNull'
  },
  watch_events: {
    id: 'int',
    library_id: 'int',
    episode: 'intOrNull',
    origin: 'origin',
    at: 'int',
    duration_seconds: 'intOrNull'
  },
  mal_map: {
    library_id: 'int',
    /** The MyAnimeList id, or the AniList id when id_space is 'anilist'. */
    mal_id: 'int',
    anilist_id: 'intOrNull',
    id_space: 'idSpace',
    title: 'string',
    episodes: 'intOrNull',
    confirmed: 'bool01',
    verdict: 'verdict',
    candidates: 'stringOrNull'
  },
  mal_skip: { library_id: 'int' },
  source_map: {
    library_id: 'int',
    source_id: 'nonemptyString',
    anime_id: 'nonemptyString',
    /** how the source names the row, as recorded when it was seen */
    title: 'string',
    cover: 'string',
    /** a JSON array of what the resolver noticed ('' = nothing noticed) */
    notes: 'string',
    confidence: 'number',
    verdict: 'aliasVerdict',
    mapping: 'mapping',
    at: 'int'
  },
  title_progress: {
    library_id: 'int',
    episode_number: 'int',
    position: 'number',
    duration: 'number',
    completed: 'bool01',
    updated_at: 'int'
  },
  recent_searches: {
    media: 'nonemptyString',
    query: 'nonemptyString',
    last_used_at: 'int',
    use_count: 'int'
  },
  tags: { id: 'int', name: 'nonemptyString' },
  library_tags: { library_id: 'int', tag_id: 'int' },
  manga_progress: {
    source_id: 'nonemptyString',
    manga_id: 'nonemptyString',
    chapter_id: 'nonemptyString',
    chapter_number: 'numberOrNull',
    page: 'int',
    page_count: 'int',
    completed: 'bool01',
    updated_at: 'int'
  }
};

const SETTING_SPECS: Record<string, Kind> = {
  defaultExtensionId: 'stringOrNull',
  sourcePriority: 'stringArray',
  subDubPreference: 'subDub',
  defaultServer: 'string',
  autoplayNext: 'bool',
  defaultSubtitle: 'string',
  watchedThreshold: 'number',
  libraryView: 'objectOrNull',
  libraryViewPhone: 'objectOrNull',
  accentColor: 'stringOrNull',
  themeMode: 'themeMode',
  autoServerFallback: 'bool',
  preferAdFreeServers: 'bool',
  autoSkipOpenings: 'bool',
  autoSkipEndings: 'bool',
  alwaysResume: 'bool',
  playerVolume: 'number',
  playerMuted: 'bool',
  playerSpeed: 'number',
  showFavoritesFirst: 'bool',
  staleThresholdDays: 'number',
  staleDismissals: 'objectOrNull',
  coverCacheSizeMB: 'number',
  restoreLastPage: 'bool',
  uiScale: 'number',
  reduceMotion: 'boolOrNull',
  showTrayIcon: 'bool',
  closeToTray: 'bool',
  notifyNewEpisodes: 'bool',
  notificationIntervalMinutes: 'number',
  notifyOnlyWatching: 'bool',
  notifyOnlyFavorites: 'bool',
  blockAdsInEmbeds: 'bool',
  blockEmbedPopups: 'bool',
  embedProtectionLevel: 'string',
  clearEmbedStorageOnExit: 'bool',
  customFilterRules: 'string',
  protectionOffSites: 'stringArray',
  embedResolver: 'string',
  resolverTimeoutMs: 'number',
  remoteEnabled: 'bool',
  remoteMode: 'string',
  remotePort: 'number',
  remoteKeepAwake: 'bool',
  remoteExtraHosts: 'stringArray',
  mangaLanguages: 'stringArray',
  mangaAdult: 'bool',
  anilistAdult: 'bool',
  titleLanguage: 'titleLanguage',
  anilistAutoSync: 'bool',
  autoShelvesAnime: 'bool',
  autoShelvesManga: 'bool',
  // downloads (the folders are this computer's paths: never carried)
  downloadConcurrency: 'number',
  downloadQuality: 'string',
  downloadAudio: 'string',
  downloadPlayChoice: 'string',
  autoDownloadsPaused: 'bool',
  remoteControlPlayback: 'bool',
  extensionRepos: 'stringArray',
  extensionAutoUpdate: 'bool',
  sourcesPromptDismissed: 'bool',
  mangaCacheSizeMB: 'number',
  mangaCacheAutoClear: 'bool',
  readerWidth: 'number',
  readerGap: 'bool'
};

function matchesKind(v: unknown, kind: Kind): boolean {
  switch (kind) {
    case 'string':
      return typeof v === 'string';
    case 'nonemptyString':
      return typeof v === 'string' && v.length > 0;
    case 'stringOrNull':
      return v === null || typeof v === 'string';
    case 'int':
      return typeof v === 'number' && Number.isInteger(v);
    case 'intOrNull':
      return v === null || (typeof v === 'number' && Number.isInteger(v));
    case 'numberOrNull':
      return v === null || (typeof v === 'number' && Number.isFinite(v));
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'bool':
      return v === true || v === false;
    case 'boolOrNull':
      return v === null || v === true || v === false;
    case 'bool01':
      return v === 0 || v === 1;
    case 'status':
      return (
        typeof v === 'string' && (LIBRARY_STATUSES as readonly string[]).includes(v)
      );
    case 'verdict':
      return v === 'matched' || v === 'uncertain';
    case 'idSpace':
      // Which provider `mal_id` names. Anything else would put an id in the
      // column that the XML export reads as a MyAnimeList id.
      return v === 'mal' || v === 'anilist';
    case 'origin':
      return v === 'playback' || v === 'manual';
    case 'objectOrNull':
      return (
        v === null || (typeof v === 'object' && v !== null && !Array.isArray(v))
      );
    case 'stringArray':
      return Array.isArray(v) && v.every((x) => typeof x === 'string');
    case 'subDub':
      return v === 'sub' || v === 'dub' || v === 'none';
    case 'mapping':
      return v === 'number' || v === 'position';
    case 'aliasVerdict':
      return v === 'auto' || v === 'user' || v === 'ambiguous';
    case 'shelfOrigin':
      return v === 'auto' || v === 'user';
    case 'titleLanguage':
      // The three choices of the title-language option; anything
      // else would leave the app without a language to show.
      return v === 'romaji' || v === 'english' || v === 'native';
    case 'themeMode':
      return (THEME_MODES as string[]).includes(typeof v === 'string' ? v : '');
  }
}

function checkRowShape(
  t: TableName,
  i: number,
  r: Row,
  err: (m: string) => void
): void {
  const spec = ROW_SPECS[t];
  for (const k of Object.keys(r)) {
    if (!(k in spec)) err(`${t}[${i}] has unknown field "${k}"`);
  }
  for (const k of Object.keys(spec)) {
    if (!(k in r)) {
      err(`${t}[${i}] is missing field "${k}"`);
      continue;
    }
    if (!matchesKind(r[k], spec[k])) err(`${t}[${i}].${k} has an invalid value`);
  }
}

function dupCheck(
  t: TableName,
  rows: Row[],
  keys: string[],
  err: (m: string) => void
): void {
  const seen = new Set<string>();
  for (const r of rows) {
    const k = keys.map((kk) => String(r[kk])).join('\u0000');
    if (seen.has(k)) {
      err(`duplicate ${t} row for ${keys.join(', ')} = ${k.replace(/\u0000/g, ', ')}`);
    }
    seen.add(k);
  }
}

export function validateBackup(value: unknown): BackupValidation {
  const errors: string[] = [];
  const err = (m: string): void => {
    if (errors.length < 25) errors.push(m);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, errors: ['Backup root must be a JSON object.'] };
  }
  const root = value as Row;
  const topKeys = ['app', 'schemaVersion', 'appVersion', 'exportedAt', 'data', 'settings'];
  for (const k of Object.keys(root)) {
    if (!topKeys.includes(k)) err(`unknown top-level key "${k}"`);
  }
  if (root.app !== 'sakuga') err('app must be "sakuga"');
  if (typeof root.schemaVersion !== 'number' || !Number.isInteger(root.schemaVersion) || root.schemaVersion < 1) {
    err('schemaVersion must be a positive integer');
  } else if (root.schemaVersion > BACKUP_SCHEMA_VERSION) {
    err(
      `schemaVersion ${root.schemaVersion} was written by a newer Sakuga (this app supports up to ${BACKUP_SCHEMA_VERSION})`
    );
  }
  if (typeof root.appVersion !== 'string' || root.appVersion.length === 0) {
    err('appVersion must be a non-empty string');
  }
  if (typeof root.exportedAt !== 'number' || !Number.isInteger(root.exportedAt) || root.exportedAt <= 0) {
    err('exportedAt must be a positive integer');
  }
  if (typeof root.data !== 'object' || root.data === null || Array.isArray(root.data)) {
    err('data must be an object');
    return { ok: false, errors };
  }
  const dataRoot = root.data as Row;
  for (const k of Object.keys(dataRoot)) {
    // (schema 8) kept manga in its own table; it is read into the
    // library below.
    if (k === 'manga_library' && root.schemaVersion === 8 && Array.isArray(dataRoot[k])) continue;
    if (!(TABLES as readonly string[]).includes(k)) err(`unknown table "${k}"`);
  }
  // v1 files predate the library depth fields and the tag tables:
  // tolerate the missing tables and normalize library rows to the v2 shape.
  const isV1 = root.schemaVersion === 1;
  const schemaVersion =
    typeof root.schemaVersion === 'number' ? root.schemaVersion : 0;
  const V1_LIBRARY_DEFAULTS: Record<string, unknown> = {
    score: null,
    notes: '',
    started_at: null,
    finished_at: null,
    favorite: 0,
    last_notified_episode: null
  };
  const rows = {} as Record<TableName, Row[]>;
  let total = 0;
  for (const t of TABLES) {
    const arr = dataRoot[t];
    if (!Array.isArray(arr)) {
      // v1 files predate the tag tables; v2 files predate watch_events
      //: tolerate the missing tables.
      const sv = typeof root.schemaVersion === 'number' ? root.schemaVersion : 0;
      const toleratedMissing =
        (isV1 && (t === 'tags' || t === 'library_tags')) ||
        (sv < 3 && t === 'watch_events') ||
        // an earlier version added the tables; a file from before it has neither.
        (sv < 5 && (t === 'source_map' || t === 'title_progress')) ||
        // an earlier version added manga; a file from before it has no manga tables.
        (sv < 8 && t === 'manga_progress');
      if (!toleratedMissing) {
        err(`data.${t} must be an array`);
      }
      rows[t] = [];
      continue;
    }
    const parsed: Row[] = [];
    arr.forEach((row, i) => {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        err(`${t}[${i}] must be an object`);
        return;
      }
      const r = row as Row;
      // v3 files predate the two id spaces. Their matches were
      // all found through MyAnimeList, so that is what their mal_id names.
      if (schemaVersion < 4 && t === 'mal_map') {
        if (!('anilist_id' in r)) r.anilist_id = null;
        if (!('id_space' in r)) r.id_space = 'mal';
      }
      if (schemaVersion < 5 && t === 'library') {
        // An entry from before the identity release carries no AniList id and
        // was never asked about: both stay null, which is what "nothing
        // matched it" and "never asked" mean. Nothing here invents one.
        if (!('anilist_id' in r)) r.anilist_id = null;
        if (!('title_resolved_at' in r)) r.title_resolved_at = null;
      }
      if (schemaVersion < 6 && t === 'library') {
        // A file from before the Library-unification release named no source
        // row for its last episode. The row the entry was added from IS the
        // row its record was made against — the same statement migration 25
        // makes on a database — so the row is named from the file's own words,
        // never guessed. With no recorded episode there is nothing to name.
        const named =
          r.last_episode_id !== null &&
          r.last_episode_id !== undefined &&
          String(r.last_episode_id) !== '';
        if (!('last_source_id' in r))
          r.last_source_id = named ? r.source_id : null;
        if (!('last_anime_id' in r))
          r.last_anime_id = named ? r.anime_id : null;
      }
      if (schemaVersion < 7 && t === 'library') {
        // Files from before an earlier version hid nothing from Continue watching.
        if (!('cw_hidden_at' in r)) r.cw_hidden_at = 0;
      }
      if (schemaVersion < 11 && t === 'library') {
        // (schema 11): the title-language option. A file from before it
        // carries no AniList title variants — the app fetches them on the
        // next library render (migration 33), so null is the honest value
        // here, never a guess at what AniList holds.
        if (!('title_romaji' in r)) r.title_romaji = null;
        if (!('title_english' in r)) r.title_english = null;
        if (!('title_native' in r)) r.title_native = null;
        if (!('title_variants_at' in r)) r.title_variants_at = null;
      }
      if (t === 'library') {
        // Files from before an earlier version hold anime only.
        r.media = r.media === 'manga' ? 'manga' : 'anime';
      }
      if (t === 'recent_searches') {
        r.media = r.media === 'manga' ? 'manga' : 'anime';
      }
      // (schema 10): files from before auto bookshelves hold only the
      // user's own shelves and placements.
      if (t === 'bookshelves') r.auto = r.auto === 1 ? 1 : 0;
      if (t === 'library_bookshelves') r.origin = r.origin === 'auto' ? 'auto' : 'user';
      if (isV1 && t === 'library') {
        for (const k of Object.keys(V1_LIBRARY_DEFAULTS)) {
          if (!(k in r)) r[k] = V1_LIBRARY_DEFAULTS[k];
        }
      }
      checkRowShape(t, i, r, err);
      parsed.push(r);
    });
    rows[t] = parsed;
    total += parsed.length;
  }
  // Mirror the normalization into the file object that is returned, so
  // countsOfFile/applyBackup see the same shape the validator accepted.
  if (isV1) {
    dataRoot.tags = rows.tags;
    dataRoot.library_tags = rows.library_tags;
  }
  if (!('watch_events' in dataRoot)) {
    dataRoot.watch_events = rows.watch_events;
  }
  // files from before manga carry no manga tables.
  if (!('manga_progress' in dataRoot)) dataRoot.manga_progress = rows.manga_progress;
  // a schema 8 file kept manga in its own table. Its rows become
  // library rows with media 'manga' (what migration 28 does on a database),
  // each with its own source row as its alias.
  if (schemaVersion === 8 && Array.isArray(dataRoot.manga_library)) {
    const mangaRows = rowsFromSchema8Manga(dataRoot.manga_library as Row[], rows.library);
    rows.library.push(...mangaRows.library);
    rows.source_map.push(...mangaRows.sourceMap);
    total += mangaRows.library.length + mangaRows.sourceMap.length;
    dataRoot.library = rows.library;
    dataRoot.source_map = rows.source_map;
  }
  delete dataRoot.manga_library;
  if (schemaVersion < 5) {
    // A file from before the identity release states an entry as one row per
    // source. The row the entry was added from IS its own source row — that is
    // what its library row says, so the alias is stated, not guessed — and the
    // episode progress it carries already has the episode number, so that part
    // is a re-key, the same fold migration 24 does on a database.
    const ownAlias = rows.library.map((r) => ({
      library_id: r.id,
      source_id: r.source_id,
      anime_id: r.anime_id,
      // The row's own words, which is what its library row carries.
      title: r.title,
      cover: r.cover,
      // Nothing was noticed by nothing: a file from before the resolver has no
      // evidence to carry, and empty means exactly that.
      notes: '',
      confidence: 1,
      // The user picked this row from that source's results.
      verdict: 'user',
      mapping: 'number',
      at: r.added_at
    }));
    if (!('source_map' in dataRoot)) dataRoot.source_map = ownAlias;
    const entryOf = new Map<string, unknown>(
      rows.library.map((r) => [
        `${String(r.source_id)}|${String(r.anime_id)}`,
        r.id
      ])
    );
    const keyed = rows.episode_progress
      .filter((e) => Number(e.episode_number ?? 0) > 0)
      .map((e) => ({
        library_id: entryOf.get(`${String(e.source_id)}|${String(e.anime_id)}`),
        episode_number: e.episode_number,
        position: e.position,
        duration: e.duration,
        completed: e.completed,
        updated_at: e.updated_at
      }))
      .filter((t) => t.library_id !== undefined);
    if (!('title_progress' in dataRoot)) dataRoot.title_progress = keyed;
    rows.source_map = dataRoot.source_map as Row[];
    rows.title_progress = dataRoot.title_progress as Row[];
  }
  const libIds2 = new Set(rows.library.map((r) => r.id));
  if (total > MAX_TOTAL_ROWS) {
    err(`too many rows (${total}; max ${MAX_TOTAL_ROWS})`);
  }

  // duplicate natural keys
  dupCheck('bookshelves', rows.bookshelves, ['id'], err);
  dupCheck('bookshelves', rows.bookshelves, ['name'], err);
  dupCheck('library', rows.library, ['id'], err);
  dupCheck('library', rows.library, ['source_id', 'anime_id'], err);
  dupCheck('library_bookshelves', rows.library_bookshelves, ['library_id', 'bookshelf_id'], err);
  dupCheck(
    'episode_progress',
    rows.episode_progress,
    ['source_id', 'anime_id', 'episode_id'],
    err
  );
  dupCheck('mal_map', rows.mal_map, ['library_id'], err);
  dupCheck('watch_events', rows.watch_events, ['id'], err);
  dupCheck('mal_skip', rows.mal_skip, ['library_id'], err);
  dupCheck('recent_searches', rows.recent_searches, ['media', 'query'], err);
  dupCheck('tags', rows.tags, ['id'], err);
  dupCheck('tags', rows.tags, ['name'], err);
  dupCheck('library_tags', rows.library_tags, ['library_id', 'tag_id'], err);
  dupCheck('source_map', rows.source_map, ['library_id', 'source_id', 'anime_id'], err);
  // One source row belongs to one entry, never two — the same rule the DB
  // enforces with a UNIQUE index, stated here so a hand-written file cannot
  // smuggle it past the app.
  dupCheck('source_map', rows.source_map, ['source_id', 'anime_id'], err);
  dupCheck('title_progress', rows.title_progress, ['library_id', 'episode_number'], err);

  // referential integrity (child tables must point at rows in this file)
  const libIds = new Set(rows.library.map((r) => r.id));
  const bsIds = new Set(rows.bookshelves.map((r) => r.id));
  for (const m of rows.library_bookshelves) {
    if (!libIds.has(m.library_id)) {
      err(`library_bookshelves references unknown library id ${String(m.library_id)}`);
    }
    if (!bsIds.has(m.bookshelf_id)) {
      err(`library_bookshelves references unknown bookshelf id ${String(m.bookshelf_id)}`);
    }
  }
  for (const m of rows.mal_map) {
    if (!libIds.has(m.library_id)) {
      err(`mal_map references unknown library id ${String(m.library_id)}`);
    }
  }
  for (const s of rows.mal_skip) {
    if (!libIds.has(s.library_id)) {
      err(`mal_skip references unknown library id ${String(s.library_id)}`);
    }
  }
  for (const e of rows.watch_events) {
    if (!libIds.has(e.library_id)) {
      err(`watch_events references unknown library id ${String(e.library_id)}`);
    }
  }
  const tagIds = new Set(rows.tags.map((r) => r.id));
  for (const m of rows.library_tags) {
    if (!libIds.has(m.library_id)) {
      err(`library_tags references unknown library id ${String(m.library_id)}`);
    }
    if (!tagIds.has(m.tag_id)) {
      err(`library_tags references unknown tag id ${String(m.tag_id)}`);
    }
  }
  for (const m of rows.source_map) {
    if (!libIds.has(m.library_id)) {
      err(`source_map references unknown library id ${String(m.library_id)}`);
    }
  }
  for (const m of rows.title_progress) {
    if (!libIds.has(m.library_id)) {
      err(`title_progress references unknown library id ${String(m.library_id)}`);
    }
  }

  // settings: known keys, typed, and the Client ID must never be present
  if (typeof root.settings !== 'object' || root.settings === null || Array.isArray(root.settings)) {
    err('settings must be an object');
  } else {
    const so = root.settings as Row;
    if ('malClientId' in so) err('settings must not include the MAL Client ID');
    // the same rule for the AniList registration and token.
    for (const cred of ['anilistClientId', 'anilistRedirect', 'anilistToken', 'anilistRefresh', 'anilistExpiresAt']) {
      if (cred in so) err(`settings must not include the AniList credentials (${cred})`);
    }
    for (const k of Object.keys(so)) {
      if (!(k in SETTING_SPECS)) {
        err(`settings has unknown key "${k}"`);
        continue;
      }
      if (!matchesKind(so[k], SETTING_SPECS[k])) {
        err(`settings.${k} has an invalid value`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  const file = value as unknown as BackupFile;
  return {
    ok: true,
    file,
    summary: {
      schemaVersion: file.schemaVersion,
      appVersion: file.appVersion,
      exportedAt: file.exportedAt,
      counts: countsOfFile(file),
      hasSettings: Object.keys(file.settings).length > 0
    }
  };
}

// ---- apply (transactional) ----

/** a schema 8 file's manga titles, as library rows (media 'manga'). */
function rowsFromSchema8Manga(old: Row[], library: Row[]): { library: Row[]; sourceMap: Row[] } {
  let nextId = library.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
  const claimed = new Map<number, number>();
  for (const r of library) {
    if (typeof r.anilist_id === 'number' && r.anilist_id > 0) claimed.set(r.anilist_id, Number(r.id));
  }
  const outLib: Row[] = [];
  const outMap: Row[] = [];
  const seenPair = new Set(library.map((r) => `${String(r.source_id)}\u0000${String(r.anime_id)}`));
  for (const r of old) {
    if (!r || typeof r !== 'object') continue;
    const src = String(r.source_id ?? '');
    const mid = String(r.manga_id ?? '');
    if (!src || !mid || seenPair.has(`${src}\u0000${mid}`)) continue;
    seenPair.add(`${src}\u0000${mid}`);
    const al = typeof r.anilist_id === 'number' && r.anilist_id > 0 ? r.anilist_id : null;
    const added = Number(r.added_at) || 0;
    const alias = (libraryId: number): Row => ({
      library_id: libraryId,
      source_id: src,
      anime_id: mid,
      title: String(r.title ?? ''),
      cover: String(r.cover ?? ''),
      notes: '',
      confidence: 1,
      verdict: 'user',
      mapping: 'number',
      at: added
    });
    if (al !== null && claimed.has(al)) {
      outMap.push(alias(claimed.get(al) as number));
      continue;
    }
    const id = nextId++;
    if (al !== null) claimed.set(al, id);
    const read = typeof r.last_chapter_id === 'string' && r.last_chapter_id !== '';
    outLib.push({
      id,
      source_id: src,
      anime_id: mid,
      title: String(r.title ?? ''),
      cover: String(r.cover ?? ''),
      status: r.status,
      last_episode_id: read ? r.last_chapter_id : null,
      last_episode_number: typeof r.last_chapter_number === 'number' ? r.last_chapter_number : null,
      last_position: Number(r.last_page) || 0,
      last_duration: Number(r.last_page_count) || 0,
      last_watched_at: Number(r.last_read_at) || 0,
      added_at: added,
      known_episode_count: typeof r.total_chapters === 'number' ? r.total_chapters : null,
      known_episode_checked_at: null,
      last_notified_episode: null,
      mal_id: typeof r.mal_id === 'number' ? r.mal_id : null,
      score: typeof r.score === 'number' ? r.score : null,
      notes: String(r.notes ?? ''),
      started_at: null,
      finished_at: null,
      favorite: 0,
      anilist_id: al,
      title_resolved_at: null,
      last_source_id: read ? src : null,
      last_anime_id: read ? mid : null,
      cw_hidden_at: Number(r.cw_hidden_at) || 0,
      media: 'manga'
    });
    outMap.push(alias(id));
  }
  return { library: outLib, sourceMap: outMap };
}

function insertRows(d: Database, t: TableName, rows: Row[]): number {
  if (rows.length === 0) return 0;
  const keys = Object.keys(rows[0]);
  const stmt = d.prepare(
    `INSERT INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
  );
  let n = 0;
  for (const r of rows) {
    n += stmt.run(...(keys.map((k) => r[k]) as unknown[])).changes;
  }
  return n;
}

function mergeInto(d: Database, file: BackupFile, inserted: BackupCounts): void {
  // reading rows match by chapter; rows already here are kept.
  const mpIns = d.prepare(
    `INSERT INTO manga_progress (source_id, manga_id, chapter_id, chapter_number, page, page_count, completed, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
  );
  for (const r of file.data.manga_progress ?? []) {
    mpIns.run(r.source_id, r.manga_id, r.chapter_id, r.chapter_number, r.page, r.page_count, r.completed, r.updated_at);
  }

  // bookshelves match by name; new names get a fresh autoincrement id
  const bsById = new Map<number, number>();
  const bsSel = d.prepare('SELECT id FROM bookshelves WHERE name = ?');
  const bsIns = d.prepare(
    'INSERT INTO bookshelves (name, position, auto) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING'
  );
  for (const b of file.data.bookshelves) {
    const name = b.name as string;
    const ex = bsSel.get(name) as { id: number } | undefined;
    if (!ex) bsIns.run(name, b.position as number, b.auto === 1 ? 1 : 0);
    const got = bsSel.get(name) as { id: number };
    bsById.set(b.id as number, got.id);
    inserted.bookshelves += ex === undefined ? 1 : 0;
  }

  // library matches by (source_id, anime_id); existing rows are kept
  const libById = new Map<number, number>();
  const libSel = d.prepare(
    'SELECT id FROM library WHERE source_id = ? AND anime_id = ?'
  );
  const libIns = d.prepare(
    `INSERT INTO library
      (source_id, anime_id, title, cover, status,
       last_episode_id, last_episode_number, last_position, last_duration,
       last_watched_at, added_at, known_episode_count, known_episode_checked_at,
       mal_id, score, notes, started_at, finished_at, favorite,
       last_notified_episode, anilist_id, title_resolved_at,
       last_source_id, last_anime_id, cw_hidden_at, media,
       title_romaji, title_english, title_native, title_variants_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, anime_id) DO NOTHING`
  );
  for (const r of file.data.library) {
    const res = libIns.run(
      r.source_id, r.anime_id, r.title, r.cover, r.status,
      r.last_episode_id, r.last_episode_number, r.last_position,
      r.last_duration, r.last_watched_at, r.added_at,
      r.known_episode_count, r.known_episode_checked_at, r.mal_id,
      r.score, r.notes, r.started_at, r.finished_at, r.favorite,
      r.last_notified_episode,
      // An entry matched to an AniList title stays matched through an import:
      // the identity is what its own row says, and null means "unmatched".
      r.anilist_id,
      r.title_resolved_at,
      // Item 7: the source row the last episode came from, so a
      // merged library keeps "continue" pointing at the source the user last
      // used. The validator above already names it for older files.
      r.last_source_id,
      r.last_anime_id,
      Number(r.cw_hidden_at ?? 0),
      r.media === 'manga' ? 'manga' : 'anime',
      // (schema 11): the title-language variants. A file from before the
      // option carries nulls (the validator normalizes them); the app
      // re-fetches what is missing on the next library render.
      r.title_romaji ?? null,
      r.title_english ?? null,
      r.title_native ?? null,
      r.title_variants_at ?? null
    );
    const got = libSel.get(r.source_id as string, r.anime_id as string) as {
      id: number;
    };
    libById.set(r.id as number, got.id);
    inserted.library += res.changes;
  }

  const memIns = d.prepare(
    'INSERT INTO library_bookshelves (library_id, bookshelf_id, origin) VALUES (?, ?, ?) ON CONFLICT(library_id, bookshelf_id) DO NOTHING'
  );
  for (const m of file.data.library_bookshelves) {
    const lib = libById.get(m.library_id as number);
    const bs = bsById.get(m.bookshelf_id as number);
    if (lib === undefined || bs === undefined) continue;
    inserted.memberships += memIns.run(lib, bs, m.origin === 'auto' ? 'auto' : 'user').changes;
  }

  // An entry's source rows and its title-keyed episode progress belong to it,
  // so they follow it through the remap. A source row that is already under a
  // different entry locally is left where it is: one row cannot sit under two
  // entries, and which one it belongs to is the user's choice in the library
  // screen, not this importer's.
  const aliasIns = d.prepare(
    `INSERT INTO source_map (library_id, source_id, anime_id, title, cover, notes, verdict, confidence, mapping, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
  );
  for (const m of file.data.source_map) {
    const lib = libById.get(m.library_id as number);
    if (lib === undefined) continue;
    inserted.sourceMap += aliasIns
      .run(
        lib,
        m.source_id,
        m.anime_id,
        m.title,
        m.cover,
        m.notes,
        m.verdict,
        m.confidence,
        m.mapping,
        m.at
      )
      .changes;
  }
  const tpIns = d.prepare(
    `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
  );
  for (const t of file.data.title_progress) {
    const lib = libById.get(t.library_id as number);
    if (lib === undefined) continue;
    inserted.titleProgress += tpIns
      .run(
        lib,
        t.episode_number,
        t.position,
        t.duration,
        t.completed,
        t.updated_at
      )
      .changes;
  }

  // Tags match by name; library_tags remap file ids to local ids.
  const tagSel = d.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE');
  const tagIns = d.prepare('INSERT INTO tags (name) VALUES (?)');
  const tagIdMap = new Map<number, number>();
  for (const t of file.data.tags) {
    const name = String(t.name);
    let got = tagSel.get(name) as { id: number } | undefined;
    if (!got) {
      tagIns.run(name);
      got = tagSel.get(name) as { id: number };
      inserted.tags += 1;
    }
    tagIdMap.set(t.id as number, got.id);
  }
  const ltIns = d.prepare(
    'INSERT INTO library_tags (library_id, tag_id) VALUES (?, ?) ON CONFLICT(library_id, tag_id) DO NOTHING'
  );
  for (const m of file.data.library_tags) {
    const lib = libById.get(m.library_id as number);
    const tg = tagIdMap.get(m.tag_id as number);
    if (lib === undefined || tg === undefined) continue;
    inserted.libraryTags += ltIns.run(lib, tg).changes;
  }

  const epIns = d.prepare(
    `INSERT INTO episode_progress
      (source_id, anime_id, episode_id, position, duration, completed, updated_at, episode_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`
  );
  for (const r of file.data.episode_progress) {
    inserted.episodeProgress += epIns.run(
      r.source_id, r.anime_id, r.episode_id, r.position,
      r.duration, r.completed, r.updated_at, r.episode_number
    ).changes;
  }

  // Watch-history events: drop the file's autoincrement id (local to the
  // exporting machine) and rely on the unique (library_id, episode, origin,
  // at) index for idempotent re-imports.
  const weIns = d.prepare(
    'INSERT INTO watch_events (library_id, episode, origin, at, duration_seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
  );
  for (const r of file.data.watch_events) {
    const lib = libById.get(r.library_id as number);
    if (lib === undefined) continue;
    inserted.watchEvents += weIns.run(
      lib,
      r.episode === null ? null : (r.episode as number),
      r.origin,
      r.at,
      r.duration_seconds
    ).changes;
  }

  const mapIns = d.prepare(
    `INSERT INTO mal_map (library_id, mal_id, anilist_id, id_space, title, episodes, confirmed, verdict, candidates)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(library_id) DO NOTHING`
  );
  for (const r of file.data.mal_map) {
    const lib = libById.get(r.library_id as number);
    if (lib === undefined) continue;
    // Validate the space again here rather than trusting the file: an
    // 'anilist' row must keep its AniList id in BOTH columns, and anything
    // unrecognizable is treated as MyAnimeList (the safe reading of an older
    // file, whose column the validator already defaulted to 'mal').
    const idSpace = r.id_space === 'anilist' ? 'anilist' : 'mal';
    const anilistId =
      idSpace === 'anilist'
        ? (r.mal_id as number)
        : typeof r.anilist_id === 'number'
          ? (r.anilist_id as number)
          : null;
    inserted.malMap += mapIns.run(
      lib,
      r.mal_id,
      anilistId,
      idSpace,
      r.title,
      r.episodes,
      r.confirmed,
      r.verdict,
      r.candidates
    ).changes;
  }

  const skipIns = d.prepare(
    'INSERT INTO mal_skip (library_id) VALUES (?) ON CONFLICT(library_id) DO NOTHING'
  );
  for (const r of file.data.mal_skip) {
    const lib = libById.get(r.library_id as number);
    if (lib === undefined) continue;
    inserted.malSkip += skipIns.run(lib).changes;
  }

  const rsIns = d.prepare(
    'INSERT INTO recent_searches (media, query, last_used_at, use_count) VALUES (?, ?, ?, ?) ON CONFLICT(media, query) DO NOTHING'
  );
  for (const r of file.data.recent_searches) {
    inserted.recentSearches += rsIns.run(r.media === 'manga' ? 'manga' : 'anime', r.query, r.last_used_at, r.use_count).changes;
  }
}

function applySettings(
  backupSettings: Row,
  mode: BackupImportMode,
  dataDirPath: string
): void {
  const current: SettingsData = loadSettings(dataDirPath);
  let next: SettingsData;
  if (mode === 'replace') {
    next = {
      ...current,
      ...(backupSettings as Partial<SettingsData>),
      // The backup never contains the Client ID; keep the local one.
      malClientId: current.malClientId
    };
  } else {
    next = { ...current };
    const nextObj = next as unknown as Row;
    for (const [k, v] of Object.entries(backupSettings)) {
      if (nextObj[k] === undefined) nextObj[k] = v;
    }
  }
  // Serialize first: if this throws, the DB transaction has already
  // committed and the settings file is still untouched.
  JSON.stringify(next);
  saveSettings(dataDirPath, next);
}

export function applyBackup(
  file: BackupFile,
  mode: BackupImportMode,
  dataDirPath: string
): BackupCounts {
  const d = getDb();
  const inserted: BackupCounts = {
    bookshelves: 0,
    library: 0,
    memberships: 0,
    episodeProgress: 0,
    watchEvents: 0,
    malMap: 0,
    malSkip: 0,
    recentSearches: 0,
    tags: 0,
    libraryTags: 0,
    sourceMap: 0,
    titleProgress: 0
  };
  const run = d.transaction(() => {
    if (mode === 'replace') {
      d.exec(
        'DELETE FROM library_bookshelves;' +
          ' DELETE FROM library_tags;' +
          ' DELETE FROM bookshelves;' +
          // library rows cascade to mal_map and mal_skip (FK ON DELETE CASCADE)
          ' DELETE FROM library;' +
          ' DELETE FROM tags;' +
          ' DELETE FROM episode_progress;' +
          ' DELETE FROM watch_events;' +
          ' DELETE FROM recent_searches;' +
          // The identity tables belong to the entries, so they go with them.
          ' DELETE FROM source_map;' +
          ' DELETE FROM title_progress;' +
          ' DELETE FROM manga_progress;'
      );
      inserted.bookshelves = insertRows(d, 'bookshelves', file.data.bookshelves);
      inserted.library = insertRows(d, 'library', file.data.library);
      inserted.memberships = insertRows(d, 'library_bookshelves', file.data.library_bookshelves);
      inserted.tags = insertRows(d, 'tags', file.data.tags);
      inserted.libraryTags = insertRows(d, 'library_tags', file.data.library_tags);
      inserted.episodeProgress = insertRows(d, 'episode_progress', file.data.episode_progress);
      inserted.watchEvents = insertRows(d, 'watch_events', file.data.watch_events);
      inserted.malMap = insertRows(d, 'mal_map', file.data.mal_map);
      inserted.malSkip = insertRows(d, 'mal_skip', file.data.mal_skip);
      inserted.recentSearches = insertRows(d, 'recent_searches', file.data.recent_searches);
      inserted.sourceMap = insertRows(d, 'source_map', file.data.source_map);
      inserted.titleProgress = insertRows(d, 'title_progress', file.data.title_progress);
      insertRows(d, 'manga_progress', file.data.manga_progress ?? []);
    } else {
      mergeInto(d, file, inserted);
    }
  });
  run();
  applySettings(file.settings, mode, dataDirPath);
  return inserted;
}
