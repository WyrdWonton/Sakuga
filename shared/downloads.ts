/**
 * Downloads: the shapes shared by the main process, the Downloads
 * page and the phone, plus the pure rules (safe names, the `sakuga.json`
 * record, server choice). No Node or DOM imports.
 */

export type DownloadMedia = 'anime' | 'manga';
export type DownloadAudio = 'sub' | 'dub';

/** Where an item came from. Optional everywhere: an item without it still plays. */
export interface DownloadOrigin {
  sourceId: string;
  animeId: string;
  episodeId: string;
  serverName?: string;
}

/** One downloaded episode (anime) or chapter (manga) in a title's record. */
export interface RecordItem {
  /** stable id inside the record ("e5-sub-1080p", "c12") */
  key: string;
  /** episode or chapter number (chapters may be fractional) */
  number: number;
  /** anime: the video file; manga: the chapter folder (relative to the title folder) */
  file: string;
  /** manga: page files inside `file`, in order */
  pages?: string[];
  bytes: number;
  audio: DownloadAudio | null;
  quality: string;
  subtitles?: Array<{ file: string; lang: string; label: string }>;
  addedAt: number;
  origin: DownloadOrigin | null;
}

/** `sakuga.json`, one per title folder. */
export interface TitleRecord {
  format: 1;
  media: DownloadMedia;
  anilistId: number | null;
  title: string;
  /** cover image file in the title folder ('' = none) */
  cover: string;
  /** the remote cover URL it was saved from (informational) */
  coverUrl?: string;
  items: RecordItem[];
}

/** What the app lists for one item after a scan. */
export interface DownloadedItem extends RecordItem {
  /** opaque id: the app serves it by this, never by path */
  id: string;
  /** false when the file is gone or the wrong size */
  present: boolean;
}

export interface DownloadedTitle {
  /** opaque id of the title folder */
  id: string;
  media: DownloadMedia;
  anilistId: number | null;
  title: string;
  /** opaque id of the cover file, or '' */
  coverId: string;
  folder: string;
  bytes: number;
  items: DownloadedItem[];
}

export interface DownloadFolderInfo {
  path: string;
  isDefault: boolean;
  connected: boolean;
  /** bytes used by Sakuga downloads in this folder */
  used: number;
  /** free bytes on its drive, or null when unknown / not connected */
  free: number | null;
}

export type JobState = 'queued' | 'downloading' | 'paused' | 'failed' | 'done' | 'cancelled';

export interface DownloadJobInfo {
  id: number;
  media: DownloadMedia;
  state: JobState;
  title: string;
  anilistId: number | null;
  sourceId: string;
  animeId: string;
  episodeId: string;
  number: number;
  audio: DownloadAudio | null;
  quality: string;
  folder: string;
  bytesDone: number;
  bytesTotal: number;
  /** bytes per second over the last few seconds, while downloading */
  speed: number;
  /** what bytesDone / bytesTotal count: file bytes, or stream parts / pages */
  unit?: 'bytes' | 'parts';
  error: string;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export type QualityPref = 'highest' | '1080p' | '720p' | '480p';
export type PlayChoice = 'ask' | 'download' | 'stream';

/** What the download menu sends for one episode/chapter. */
export interface DownloadRequest {
  media: DownloadMedia;
  sourceId: string;
  animeId: string;
  title: string;
  anilistId: number | null;
  cover: string;
  items: Array<{ episodeId: string; number: number }>;
  audio: DownloadAudio | null;
  quality: QualityPref;
  folder: string | null;
}

// ---------------------------------------------------------------- names

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** A folder or file name that is valid on Windows and Linux. */
export function safeName(raw: string, max = 120): string {
  let s = String(raw ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/[. ]+$/g, ''); // Windows drops trailing dots and spaces
  if (s.length > max) s = s.slice(0, max).replace(/[. ]+$/g, '');
  if (s === '' || RESERVED.test(s)) s = '_' + s;
  return s;
}

export function numberWord(n: number, width = 3): string {
  if (!Number.isFinite(n)) return '000';
  const whole = Math.floor(n);
  const frac = n - whole;
  const w = String(whole).padStart(width, '0');
  return frac > 0 ? `${w}.${String(Math.round(frac * 100)).replace(/0+$/, '')}` : w;
}

/** The title folder's name: "<Title> [anilist-<id>]" or "<Title> [<source>-<id>]". */
export function titleFolderName(title: string, anilistId: number | null, origin: { sourceId: string; animeId: string } | null): string {
  const tag =
    anilistId && anilistId > 0
      ? `anilist-${anilistId}`
      : origin
        ? `${origin.sourceId}-${origin.animeId}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60)
        : 'unknown';
  return `${safeName(title, 90)} [${tag}]`;
}

/** "Episode 005 [sub 1080p]" / "Chapter 012". */
export function itemBaseName(media: DownloadMedia, n: number, audio: DownloadAudio | null, quality: string): string {
  if (media === 'manga') return `Chapter ${numberWord(n)}`;
  const bits = [audio ?? '', quality ?? ''].map((x) => safeName(x, 20).replace(/^_$/, '')).filter((x) => x !== '');
  return `Episode ${numberWord(n)}${bits.length ? ` [${bits.join(' ')}]` : ''}`;
}

export function itemKey(media: DownloadMedia, n: number, audio: DownloadAudio | null, quality: string): string {
  if (media === 'manga') return `c${n}`;
  return `e${n}-${audio ?? 'x'}-${String(quality || 'q').toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
}

// ---------------------------------------------------------------- record

function str(v: unknown, max = 1000): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function relSafe(p: string): boolean {
  // a record names files inside its own folder only
  return p !== '' && !p.startsWith('/') && !p.startsWith('\\') && !/^[a-zA-Z]:/.test(p) && !p.split(/[\\/]/).some((x) => x === '..' || x === '');
}

/** A `sakuga.json` as read from disk, or null when it is not one (never throws). */
export function parseTitleRecord(raw: unknown): TitleRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.format !== 1) return null;
  const media = r.media === 'manga' ? 'manga' : r.media === 'anime' ? 'anime' : null;
  if (!media) return null;
  const aid = Number(r.anilistId);
  const items: RecordItem[] = [];
  const seen = new Set<string>();
  for (const x of Array.isArray(r.items) ? r.items : []) {
    if (!x || typeof x !== 'object') continue;
    const it = x as Record<string, unknown>;
    const key = str(it.key, 80);
    const file = str(it.file, 400);
    const n = Number(it.number);
    if (!key || seen.has(key) || !relSafe(file) || !Number.isFinite(n)) continue;
    seen.add(key);
    const o = it.origin as Record<string, unknown> | null | undefined;
    const origin: DownloadOrigin | null =
      o && typeof o === 'object' && str(o.sourceId) && str(o.animeId) && str(o.episodeId)
        ? { sourceId: str(o.sourceId, 100), animeId: str(o.animeId, 400), episodeId: str(o.episodeId, 400), serverName: str(o.serverName, 200) || undefined }
        : null;
    const pages = Array.isArray(it.pages) ? it.pages.map((p) => str(p, 200)).filter((p) => relSafe(p)) : undefined;
    const subs = Array.isArray(it.subtitles)
      ? (it.subtitles as Array<Record<string, unknown>>)
          .filter((s) => s && relSafe(str(s.file, 400)))
          .map((s) => ({ file: str(s.file, 400), lang: str(s.lang, 20), label: str(s.label, 80) }))
      : undefined;
    items.push({
      key,
      number: n,
      file,
      pages,
      bytes: Math.max(0, Number(it.bytes) || 0),
      audio: it.audio === 'sub' || it.audio === 'dub' ? it.audio : null,
      quality: str(it.quality, 40),
      subtitles: subs,
      addedAt: Number(it.addedAt) || 0,
      origin
    });
  }
  items.sort((a, b) => a.number - b.number || a.key.localeCompare(b.key));
  const cover = str(r.cover, 200);
  return {
    format: 1,
    media,
    anilistId: Number.isInteger(aid) && aid > 0 ? aid : null,
    title: str(r.title, 400) || 'Untitled',
    cover: cover && relSafe(cover) ? cover : '',
    coverUrl: str(r.coverUrl, 1000) || undefined,
    items
  };
}

// ---------------------------------------------------------------- server choice

export interface ServerLike {
  id: string;
  name: string;
  variant?: string;
}

/** A quality number from a server's name ("Sub 1080p" -> 1080), or 0. */
export function qualityOf(name: string): number {
  const m = /(\d{3,4})\s*p\b/i.exec(name);
  return m ? Number(m[1]) : 0;
}

/**
 * The order to try servers for a download: the wanted audio first (when the
 * source marks audio), then quality (highest, or nearest at/below the
 * preference; unknown quality after known), then the learned name order.
 */
export function orderServersForDownload(
  servers: ServerLike[],
  audio: DownloadAudio | null,
  quality: QualityPref,
  learned: string[] = []
): ServerLike[] {
  const cap = quality === 'highest' ? Infinity : Number(quality.replace('p', ''));
  const rank = (s: ServerLike): number[] => {
    const a = audio && s.variant ? (s.variant === audio ? 0 : 1) : 0;
    const q = qualityOf(s.name);
    const qRank = q === 0 ? 2 : q <= cap ? 0 : 1;
    const qVal = q === 0 ? 0 : qRank === 0 ? -q : q; // at/below cap: higher first; above: lower first
    const li = learned.findIndex((n) => n.toLowerCase() === s.name.toLowerCase());
    return [a, qRank, qVal, li < 0 ? 999 : li];
  };
  return servers
    .map((s, i) => ({ s, r: rank(s), i }))
    .sort((x, y) => {
      for (let k = 0; k < x.r.length; k++) if (x.r[k] !== y.r[k]) return x.r[k] - y.r[k];
      return x.i - y.i;
    })
    .map((x) => x.s);
}

/** "Next N" after the last watched: the next episodes not already downloaded. */
export function nextEpisodes<T extends { number: number }>(all: T[], lastWatched: number, n: number, have: Set<number>): T[] {
  return all
    .filter((e) => e.number > lastWatched && !have.has(e.number))
    .sort((a, b) => a.number - b.number)
    .slice(0, n);
}

export function formatBytes(n: number): string {
  if (!(n > 0)) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
