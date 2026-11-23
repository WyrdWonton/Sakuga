/**
 * Embed resolver — pure capture logic.
 *
 * NO Electron imports: plain data in, plain data out, unit-testable in
 * Node. Built on the prototype, which is re-exported here so the
 * driver and the tests have a single module to import.
 *
 * Privacy: only host + path cross module boundaries (see hostPath). Full
 * URLs stay inside the driver and are never logged with query strings.
 */

export * from './prototype';

import {
  classifyCandidate,
  hostPath,
  isMasterPlaylist,
  selectForwardHeaders
} from './prototype';

/** One request the hidden window made, as observed by the driver. */
export interface SeenRequest {
  /** Full URL as requested (driver-internal; never logged whole). */
  url: string;
  contentType?: string | null;
  method?: string | null;
  resourceType?: string | null;
  /** Response content-length in bytes, when known. */
  contentLength?: number | null;
  /** Response body for playlist candidates (inspected by the driver). */
  body?: string | null;
  /** Request headers the window sent; only Referer/Origin/UA are kept. */
  requestHeaders?: Record<string, string> | null;
}

export interface SubtitleCandidate {
  /** Human label derived from the file name (e.g. "eng-2"). */
  label: string;
  /** Full URL (driver-internal; never logged whole). */
  url: string;
}

export interface StreamPick {
  kind: 'hls' | 'mp4';
  /** Full URL of the playlist or video file (driver-internal). */
  url: string;
  /** True when the body contained #EXT-X-STREAM-INF. */
  isMaster: boolean;
  /** Only Referer/Origin/User-Agent, from the window's request headers. */
  headers: Record<string, string>;
}

export type ResolveFailureReason = 'timeout' | 'challenge' | 'no-stream' | 'error';

export type ResolveResult =
  | {
      kind: 'hls' | 'mp4';
      url: string;
      headers: Record<string, string>;
      subtitles: SubtitleCandidate[];
      capturedMs: number;
      /** Which verification arm proved it fetchable. */
      via?: 'session' | 'plain';
    }
  | { failed: ResolveFailureReason; detail: string };

/** Minimum KNOWN content-length (bytes) for a progressive-video candidate. */
export const MIN_VIDEO_BYTES = 1_000_000;

/**
 * True when the request looks like a progressive video file: classified as
 * video AND (content-length unknown OR at least minBytes). Small video files
 * (bumpers, previews) are not worth capturing.
 */
export function isVideoCandidate(req: SeenRequest, minBytes: number = MIN_VIDEO_BYTES): boolean {
  if (classifyCandidate(req.url, req.contentType ?? undefined) !== 'video') return false;
  const len = req.contentLength;
  return len == null || len >= minBytes;
}

/**
 * Choose the stream to capture from all seen requests.
 *
 * - candidates on blockedHosts (ad hosts) are never chosen
 * - a MASTER playlist (body contains #EXT-X-STREAM-INF) wins over media
 *   playlists; with only media playlists the first one is used
 * - otherwise the first progressive video candidate is used
 * - key files (.key / key.bin), scripts, images etc. are never candidates
 */
export function pickStream(
  reqs: SeenRequest[],
  opts: { blockedHosts?: string[] } = {}
): StreamPick | null {
  const blocked = new Set((opts.blockedHosts ?? []).map((h) => h.toLowerCase()));
  const hls: SeenRequest[] = [];
  let video: SeenRequest | null = null;

  for (const r of reqs) {
    const hp = hostPath(r.url);
    if (!hp) continue;
    if (blocked.has(hp.host)) continue;
    const kind = classifyCandidate(r.url, r.contentType ?? undefined);
    if (kind === 'hls') {
      hls.push(r);
    } else if (kind === 'video' && !video && isVideoCandidate(r)) {
      video = r;
    }
  }

  let pick: { req: SeenRequest; kind: 'hls' | 'mp4'; isMaster: boolean } | null = null;
  for (const c of hls) {
    if (c.body && isMasterPlaylist(c.body)) {
      pick = { req: c, kind: 'hls', isMaster: true };
      break;
    }
  }
  if (!pick && hls.length > 0) pick = { req: hls[0], kind: 'hls', isMaster: false };
  if (!pick && video) pick = { req: video, kind: 'mp4', isMaster: false };
  if (!pick) return null;

  return {
    kind: pick.kind,
    url: pick.req.url,
    isMaster: pick.isMaster,
    headers: selectForwardHeaders(pick.req.requestHeaders)
  };
}

/** Label for a subtitle file: file name without extension. */
export function subtitleLabel(url: string): string {
  const hp = hostPath(url);
  const base = hp ? (hp.path.split('/').pop() ?? '') : '';
  return base.replace(/\.[a-z0-9]{2,4}$/i, '');
}

/**
 * Collect subtitle candidates (deduplicated by host+path), skipping blocked
 * hosts. Order follows request order, so the first track wins the label.
 */
export function pickSubtitles(
  reqs: SeenRequest[],
  blockedHosts: string[] = []
): SubtitleCandidate[] {
  const blocked = new Set(blockedHosts.map((h) => h.toLowerCase()));
  const out: SubtitleCandidate[] = [];
  const seen = new Set<string>();
  for (const r of reqs) {
    const hp = hostPath(r.url);
    if (!hp) continue;
    if (blocked.has(hp.host)) continue;
    if (classifyCandidate(r.url, r.contentType ?? undefined) !== 'subtitle') continue;
    const key = hp.host + hp.path;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: subtitleLabel(r.url), url: r.url });
  }
  return out;
}

/** Counts of seen requests by candidate kind (for driver logging). */
export function summarizeSeen(reqs: SeenRequest[]): {
  hls: number;
  video: number;
  subtitle: number;
  other: number;
} {
  const out = { hls: 0, video: 0, subtitle: 0, other: 0 };
  for (const r of reqs) {
    const hp = hostPath(r.url);
    if (!hp) {
      out.other++;
      continue;
    }
    const kind = classifyCandidate(r.url, r.contentType ?? undefined);
    if (kind === 'hls') out.hls++;
    else if (kind === 'video') out.video++;
    else if (kind === 'subtitle') out.subtitle++;
    else out.other++;
  }
  return out;
}

export function successResult(input: {
  kind: 'hls' | 'mp4';
  url: string;
  headers: Record<string, string>;
  subtitles: SubtitleCandidate[];
  capturedMs: number;
  via?: 'session' | 'plain';
}): ResolveResult {
  return { ...input };
}

export function failureResult(failed: ResolveFailureReason, detail: string): ResolveResult {
  return { failed, detail };
}
