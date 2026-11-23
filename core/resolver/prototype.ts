/**
 * Embed resolver — pure capture logic (prototype; the base
 * of the capture module).
 *
 * NO Electron imports: plain data in, data out, unit-testable in Node.
 * The Electron driver (window, hooks, clicks) lives in the probe script /
 * driver and calls these helpers.
 *
 * Privacy: hostPath() and the candidate types carry host + path only —
 * never a query string. Full URLs stay inside the driver.
 */

export type CandidateKind = 'hls' | 'video' | 'subtitle';

/** Content types that identify an HLS playlist regardless of the path. */
const HLS_CONTENT_TYPES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/vnd.apple.mpegurl',
  'audio/x-mpegurl',
  'video/mpegurl'
]);

/** Phrases that identify a bot-check / captcha / CDN interstitial page. */
export const CHALLENGE_MARKERS = [
  'just a moment',
  'checking your browser',
  'cf-challenge',
  'challenge-platform',
  'captcha',
  'verify you are human',
  'verifying you are human',
  'are you a robot',
  'attention required',
  'pardon our interruption',
  'enable javascript and cookies'
];

export interface HostPath {
  host: string;
  /** pathname only — no query, no hash. */
  path: string;
}

/** { host, path } for an http(s) URL; null for other/invalid URLs. */
export function hostPath(url: string): HostPath | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return { host: u.hostname.toLowerCase(), path: u.pathname || '/' };
  } catch {
    return null;
  }
}

/**
 * Classify one request as a capture candidate.
 * - hls: `.m3u8` path or an mpegurl content type
 * - video: `video/*` content type, or a `.mp4` / `.webm` path
 *   (a large content-length is checked by the caller)
 * - subtitle: `.vtt` / `.srt` path or a `text/vtt` / `text/srt` type
 * Everything else returns null (ignored).
 */
export function classifyCandidate(url: string, contentType?: string): CandidateKind | null {
  const hp = hostPath(url);
  if (!hp) return null;
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  const p = hp.path.toLowerCase();
  if (p.endsWith('.m3u8') || (ct !== '' && HLS_CONTENT_TYPES.has(ct))) return 'hls';
  if (ct.startsWith('video/')) return 'video';
  if (p.endsWith('.mp4') || p.endsWith('.webm')) return 'video';
  if (p.endsWith('.vtt') || p.endsWith('.srt') || ct === 'text/vtt' || ct === 'text/srt') {
    return 'subtitle';
  }
  return null;
}

/** True when the page title or text looks like a bot check (abort + fallback). */
export function isChallengeText(text: string): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  for (const m of CHALLENGE_MARKERS) if (t.includes(m)) return true;
  return false;
}

const FORWARD_HEADER_NAMES: Record<string, string> = {
  referer: 'Referer',
  origin: 'Origin',
  'user-agent': 'User-Agent'
};

/**
 * From the FULL request headers the window used, keep only Referer, Origin
 * and User-Agent. Cookie, Authorization and every other header are dropped
 * (cookies come from the session, never from header copying).
 */
export function selectForwardHeaders(
  requestHeaders: Record<string, string> | undefined | null
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!requestHeaders) return out;
  for (const [k, v] of Object.entries(requestHeaders)) {
    if (typeof v !== 'string') continue;
    const name = FORWARD_HEADER_NAMES[k.toLowerCase()];
    if (name) out[name] = v;
  }
  return out;
}

export function isMasterPlaylist(body: string): boolean {
  return body.includes('#EXT-X-STREAM-INF');
}

/** Resolve a (possibly relative) playlist URI against a base URL. */
export function resolveUri(base: string, ref: string): string {
  try {
    return new URL(ref.trim(), base).toString();
  } catch {
    return ref;
  }
}

/** First non-comment, non-empty line of a playlist body. */
export function firstUriLine(body: string): string | null {
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    return t;
  }
  return null;
}

/** The URI= value of the first EXT-X-KEY tag, or null. */
export function keyUri(body: string): string | null {
  const m = body.match(/#EXT-X-KEY:[^\r\n]*URI="([^"]+)"/i);
  return m ? m[1] : null;
}

/** The URI= value of the first EXT-X-MAP tag, or null. */
export function mapUri(body: string): string | null {
  const m = body.match(/#EXT-X-MAP:[^\r\n]*URI="([^"]+)"/i);
  return m ? m[1] : null;
}

export interface PlaylistPick {
  url: string;
  isMaster: boolean;
}

/**
 * Choose the playlist to capture from the seen HLS candidates.
 * Prefer a MASTER playlist (body contains #EXT-X-STREAM-INF); when only
 * media playlists are seen use the first. `body` is null when the body has
 * not been inspected yet (treated as a media playlist).
 */
export function choosePlaylist(
  candidates: { url: string; body?: string | null }[]
): PlaylistPick | null {
  for (const c of candidates) {
    if (c.body && isMasterPlaylist(c.body)) return { url: c.url, isMaster: true };
  }
  for (const c of candidates) {
    if (c.url) return { url: c.url, isMaster: false };
  }
  return null;
}
