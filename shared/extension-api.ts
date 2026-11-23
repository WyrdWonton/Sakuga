/**
 * Canonical type definitions for the Sakuga extension API.
 *
 * This file is the single source of truth for the shapes extensions must
 * export. The human-readable contract lives in docs/extension-api.md.
 * Extensions are plain JavaScript (CommonJS) modules loaded by the main
 * process; they are not compiled.
 */

/** Static metadata every extension must export as `metadata`. */
export interface ExtensionMetadata {
  /** Unique id, used in the registry and library rows (e.g. "mock"). */
  id: string;
  /** Human-readable display name (e.g. "Mock Source"). */
  name: string;
  /** Extension version, semver-ish string. */
  version: string;
  /** Base URL of the source site (informational; used for link-outs). */
  baseUrl: string;
  /**
 * optional, shown on the Sources page: the audio the source offers
   * ('sub', 'dub') and whose player its videos play in — 'app' when it returns
   * mp4/hls the app's own player plays (resume, Anime4K), 'site' when it
   * returns the site's own player page (embed).
   */
  audio?: Array<'sub' | 'dub'>;
  player?: 'app' | 'site' | 'mixed';
}

/** One search/detail result entry. */
export interface AnimeEntry {
  /** Title as shown by the source. */
  title: string;
  /** Stable url on the source site (used for "open in browser" and matching). */
  url: string;
  /** Cover image url (absolute). */
  cover: string;
  /** Source-internal id. Combined with the extension id this uniquely
   *  identifies an anime within one source. */
  id: string;
}

/** Extended details for the detail page. */
export interface AnimeDetails {
  title: string;
  description: string;
  cover: string;
  genres: string[];
  /** e.g. "ongoing" | "completed" | "unknown" (free-form from source). */
  status: string;
}

/** One episode of an anime. */
export interface Episode {
  /** 1-based episode number as listed by the source. */
  number: number;
  /** Episode title (may duplicate the show title on some sources). */
  title: string;
  /** Source-internal episode id. */
  id: string;
}

/** One playable server offered for an episode. */
export interface Server {
  /** Display name of the server (e.g. "Vidstreaming", "Duck"). */
  name: string;
  /** Source-internal server id, used with getStream(). */
  id: string;
  /**
 * the audio this server plays, when the source knows it. Used by the
   * Sub / dub preference; without it the app reads "Sub"/"Dub" words in `name`.
   */
  variant?: 'sub' | 'dub';
}

/** A resolved stream. */
export interface Stream {
  /** Media url. For "hls" this is an .m3u8 playlist. */
  url: string;
  /** Kind of media: hls playlist, direct mp4, or an embed page url. */
  type: 'hls' | 'mp4' | 'embed';
  /** Extra headers the player must send (e.g. Referer, User-Agent). */
  headers?: Record<string, string>;
  /** Optional subtitle tracks. */
  subtitles?: SubtitleTrack[];
  /** true when the ad-free resolver produced this hls/mp4 stream
   *  from an embed page (the phone plays it natively). */
  resolved?: boolean;
  /** set when the resolver was attempted but failed; `url` stays
   *  the embed page url and the client falls back to the iframe path. */
  resolverFailed?: string;
  /** for resolved streams, the original embed page url so the
   *  client can fall back to the iframe if native playback fails. */
  embedUrl?: string;
}

export interface SubtitleTrack {
  /** BCP-47-ish language code, e.g. "en", "ja". */
  lang: string;
  /** Display label. */
  label: string;
  /** vtt/srt url. */
  url: string;
}

/** Shape returned on failure. Extensions must return this instead of
 *  throwing, so the app can show a clean error. */
export interface ExtensionError {
  error: true;
  message: string;
}

export type Result<T> = T | ExtensionError;

/** Type guard for Result<T> values. */
export function isExtensionError<T>(
  r: Result<T>
): r is ExtensionError {
  return (
    !!r && typeof r === 'object' && (r as ExtensionError).error === true
  );
}

/**
 * A request-header rule an extension needs for ITS hosts.
 *
 * Some CDNs reject media requests whose *request shape* gives away a browser:
 * AnimeHeaven's CDN answers 400 (which the player reports as
 * "Media error (code 4)") to a plain MP4 range request carrying
 * `Sec-Fetch-Site: cross-site`. The extension - not the app - knows which of
 * its hosts behaves that way.
 *
 * Scope rules enforced by core/media-headers.ts:
 * - the host must be this extension's own host family: an exact host or a
 *   `*.example.com` wildcard, never a public suffix or a one-label host;
 * - `remove`/`set` name ordinary headers; this hook exists for CDN
 *   request-shape quirks, NOT for identity spoofing or paywall bypass - the
 *   validator caps rule count, header count and header-name shape.
 */
export interface MediaHeaderRule {
  /** exact host ('a.example.com') or subdomain wildcard ('*.example.com') */
  host: string;
  /** header names to delete from the outgoing request (case-insensitive) */
  remove?: string[];
  /** headers to set/override on the outgoing request */
  set?: Record<string, string>;
}

/** The interface every extension must implement. */
export interface AnimeExtension {
  metadata: ExtensionMetadata;
  search(query: string, page: number): Promise<Result<AnimeEntry[]>>;
  getDetails(id: string): Promise<Result<AnimeDetails>>;
  getEpisodes(id: string): Promise<Result<Episode[]>>;
  getServers(episodeId: string): Promise<Result<Server[]>>;
  getStream(serverId: string): Promise<Result<Stream>>;
  /** OPTIONAL. Most recent additions (newest first), 1-based `page`.
   *  Extensions without this method are skipped in the Browse latest rows. */
  getLatest?(page: number): Promise<Result<AnimeEntry[]>>;
  /** OPTIONAL. Request-header rules for this source's own hosts.
   *  Applies to outbound requests whose host matches one of these rules,
   *  including media/subresource requests made by the player. Must not be
   *  used to spoof identity headers; invalid rules are dropped, never thrown. */
  mediaHeaders?():
    | MediaHeaderRule[]
    | Result<MediaHeaderRule[]>
    | Promise<MediaHeaderRule[] | Result<MediaHeaderRule[]>>;
}

/** Registry entry for an installed extension (extensions/registry.json). */
export interface RegistryEntry {
  /** Folder name under extensions/. */
  folder: string;
  /** True when the user disabled the extension in Settings. */
  enabled: boolean;
  /** Display name cached from the extension's metadata (last successful load). */
  name?: string;
  /** Version cached from the extension's metadata (last successful load). */
  version?: string;
  /** Human note, optional. */
  note?: string;
  /** 'manga' for a manga source; absent = anime. */
  kind?: 'anime' | 'manga';
}

/** Health of a source, derived from its recent call stats. */
export type HealthLevel = 'green' | 'yellow' | 'red' | 'gray';

/** Per-source health snapshot for the UI dots and the Settings rows. */
export interface SourceHealth {
  status: HealthLevel;
  calls: number;
  /** Success ratio (0..1) over the recent-call window; null = no calls. */
  successRate: number | null;
  avgMs: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

/** One measured leg of the "Test this source" probe. */
export interface ProbeLeg {
  ok: boolean;
  ms: number;
  /** Error text when ok is false (truncated). */
  error: string | null;
  /** Result count on success, null when unavailable. */
  count: number | null;
}

/** Probe outcome: search always, getLatest when the source has it. */
export interface ExtensionProbeResult {
  search: ProbeLeg;
  getLatest: ProbeLeg | null;
}
