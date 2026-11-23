/**
 * Download fetchers: one mp4 file with byte-range resume, an HLS
 * stream (segments, AES-128, fMP4 maps) joined into one MP4, small files
 * (subtitles, covers, manga pages).
 *
 * The network is injected (`DlFetch`): in the app it is the app session's
 * fetch, so each source's media header rules apply exactly as when
 * streaming; tests use a local HTTP server.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type DlFetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface Progress {
  (done: number, total: number): void;
}

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly retry: boolean
  ) {
    super(message);
  }
}

/** No answer (headers) within this long: give up on the request and retry. */
let ANSWER_TIMEOUT_MS = 30_000;
/** No bytes for this long while reading: the connection stalled; retry (resumes). */
let STALL_TIMEOUT_MS = 30_000;
/** Tests use short limits. */
export function setDownloadTimeouts(answerMs: number, stallMs: number): void {
  ANSWER_TIMEOUT_MS = answerMs;
  STALL_TIMEOUT_MS = stallMs;
}

/**
 * A request that gives up when the host does not answer: a request
 * that never answered used to hold its download slot for ever ("Starting…"),
 * and the jobs behind it said "Waiting" for ever.
 */
async function timedFetch(fetchImpl: DlFetch, url: string, headers: Record<string, string>, signal: AbortSignal | undefined, what: string): Promise<{ res: Response; ctrl: AbortController }> {
  const ctrl = new AbortController();
  const onAbort = (): void => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const t = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, ANSWER_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: ctrl.signal });
    return { res, ctrl };
  } catch (e) {
    if (signal?.aborted) throw new DownloadError('stopped', false);
    if (timedOut) throw new DownloadError(`${what} did not answer in ${ANSWER_TIMEOUT_MS / 1000} s`, true);
    throw new DownloadError(`network: ${e instanceof Error ? e.message : String(e)}`, true);
  } finally {
    clearTimeout(t);
    signal?.removeEventListener('abort', onAbort);
  }
}

function httpError(status: number, what: string): DownloadError {
  // 4xx (except 408/429) will not get better by asking again right away
  const retry = status >= 500 || status === 408 || status === 429;
  return new DownloadError(`${what} answered HTTP ${status}`, retry);
}

async function writeBody(res: Response, file: string, append: boolean, onBytes: (n: number) => void, signal?: AbortSignal, ctrl?: AbortController): Promise<void> {
  if (!res.body) throw new DownloadError('empty answer', true);
  const fd = fs.openSync(file, append ? 'a' : 'w');
  let stalled = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  const arm = (): void => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      stalled = true;
      ctrl?.abort();
    }, STALL_TIMEOUT_MS);
  };
  try {
    const reader = res.body.getReader();
    arm();
    for (;;) {
      if (signal?.aborted) throw new DownloadError('stopped', false);
      let chunk: { value?: Uint8Array; done: boolean };
      try {
        chunk = await reader.read();
      } catch (e) {
        if (signal?.aborted) throw new DownloadError('stopped', false);
        if (stalled) throw new DownloadError(`the connection stalled (no data for ${STALL_TIMEOUT_MS / 1000} s)`, true);
        throw new DownloadError(`the connection broke: ${e instanceof Error ? e.message : String(e)}`, true);
      }
      arm();
      const { value, done } = chunk;
      if (done) break;
      if (value && value.byteLength) {
        fs.writeSync(fd, value);
        onBytes(value.byteLength);
      }
    }
  } finally {
    if (watchdog) clearTimeout(watchdog);
    fs.closeSync(fd);
  }
}

/** One file, resumed from `<dest>.part` with a byte range when the server allows it. */
export async function downloadFile(
  fetchImpl: DlFetch,
  url: string,
  headers: Record<string, string>,
  dest: string,
  onProgress: Progress,
  signal?: AbortSignal
): Promise<number> {
  const part = dest + '.part';
  let have = 0;
  try {
    have = fs.statSync(part).size;
  } catch {
    have = 0;
  }
  const h = { ...headers };
  if (have > 0) h.Range = `bytes=${have}-`;
  const { res, ctrl } = await timedFetch(fetchImpl, url, h, signal, 'the video host');
  if (res.status === 416 && have > 0) {
    // the part is already the whole file
    fs.renameSync(part, dest);
    onProgress(have, have);
    return have;
  }
  if (!res.ok) throw httpError(res.status, 'the video host');
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (type.startsWith('text/html') || type.includes('json')) throw new DownloadError(`the host answered ${type.split(';')[0]}, not a video`, true);
  const resumed = res.status === 206 && have > 0;
  if (!resumed) have = 0;
  const len = Number(res.headers.get('content-length') ?? 0);
  const total = len > 0 ? have + len : 0;
  let done = have;
  onProgress(done, total);
  await writeBody(res, part, resumed, (n) => {
    done += n;
    onProgress(done, total);
  }, signal, ctrl);
  if (total > 0 && done < total) throw new DownloadError('the connection ended early', true);
  fs.renameSync(part, dest);
  return done;
}

/** A small file in one go (subtitle, cover, manga page). */
export async function downloadSmall(fetchImpl: DlFetch, url: string, headers: Record<string, string>, dest: string, signal?: AbortSignal): Promise<number> {
  const { res } = await timedFetch(fetchImpl, url, headers, signal, 'the host');
  if (!res.ok) throw httpError(res.status, 'the host');
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest + '.part', buf);
  fs.renameSync(dest + '.part', dest);
  return buf.length;
}

// ---------------------------------------------------------------- HLS

export interface HlsVariant {
  url: string;
  bandwidth: number;
  height: number;
}

export interface HlsKey {
  method: 'NONE' | 'AES-128';
  uri: string;
  iv: Buffer | null;
}

export interface HlsSegment {
  url: string;
  duration: number;
  seq: number;
  key: HlsKey | null;
  /** fMP4 init segment for this segment (EXT-X-MAP), resolved */
  map: string | null;
  range: { length: number; offset: number } | null;
}

function attrs(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  return out;
}

export function isMasterPlaylist(text: string): boolean {
  return /#EXT-X-STREAM-INF/.test(text);
}

export function parseMaster(text: string, base: string): HlsVariant[] {
  const lines = text.split(/\r?\n/);
  const out: HlsVariant[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const a = attrs(lines[i].slice(lines[i].indexOf(':') + 1));
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || lines[j].startsWith('#'))) j++;
    if (j >= lines.length) break;
    const res = /(\d+)x(\d+)/.exec(a.RESOLUTION ?? '');
    out.push({ url: new URL(lines[j].trim(), base).href, bandwidth: Number(a.BANDWIDTH) || 0, height: res ? Number(res[2]) : 0 });
    i = j;
  }
  return out;
}

/** The variant to download: the tallest at or below `cap` (or the tallest of all). */
export function pickVariant(vs: HlsVariant[], cap: number): HlsVariant | null {
  if (vs.length === 0) return null;
  const ok = vs.filter((v) => v.height === 0 || v.height <= cap);
  const pool = ok.length ? ok : vs;
  return pool.slice().sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)[0];
}

export function parseMedia(text: string, base: string): HlsSegment[] {
  const lines = text.split(/\r?\n/);
  const out: HlsSegment[] = [];
  let seq = 0;
  let key: HlsKey | null = null;
  let map: string | null = null;
  let dur = 0;
  let range: { length: number; offset: number } | null = null;
  let lastEnd = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = Number(line.split(':')[1]) || 0;
    else if (line.startsWith('#EXT-X-KEY:')) {
      const a = attrs(line.slice(11));
      const method = (a.METHOD ?? 'NONE').toUpperCase();
      if (method === 'NONE') key = null;
      else if (method === 'AES-128') key = { method: 'AES-128', uri: new URL(a.URI ?? '', base).href, iv: a.IV ? Buffer.from(a.IV.replace(/^0x/i, '').padStart(32, '0'), 'hex') : null };
      else throw new DownloadError(`this stream is protected (${method}); it cannot be downloaded`, false);
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attrs(line.slice(11));
      map = a.URI ? new URL(a.URI, base).href : null;
    } else if (line.startsWith('#EXTINF:')) dur = parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [len, off] = line.slice(17).split('@');
      const offset = off !== undefined ? Number(off) : lastEnd;
      range = { length: Number(len), offset };
      lastEnd = offset + Number(len);
    } else if (!line.startsWith('#')) {
      out.push({ url: new URL(line, base).href, duration: dur, seq, key, map, range });
      seq++;
      dur = 0;
      range = null;
    }
  }
  return out;
}

function ivFor(seg: HlsSegment): Buffer {
  if (seg.key?.iv) return seg.key.iv;
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(seg.seq >>> 0, 12);
  return iv;
}

async function fetchBytes(fetchImpl: DlFetch, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Buffer> {
  const { res, ctrl } = await timedFetch(fetchImpl, url, headers, signal, 'the stream host');
  if (!res.ok) throw httpError(res.status, 'the stream host');
  // a segment that stops arriving is retried like a stalled file
  const t = setTimeout(() => ctrl.abort(), STALL_TIMEOUT_MS * 2);
  try {
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    if (signal?.aborted) throw new DownloadError('stopped', false);
    throw new DownloadError(`a stream part stalled: ${e instanceof Error ? e.message : String(e)}`, true);
  } finally {
    clearTimeout(t);
  }
}

async function fetchText(fetchImpl: DlFetch, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<string> {
  return (await fetchBytes(fetchImpl, url, headers, signal)).toString('utf8');
}

/** The segments of an HLS stream (master playlists resolved to one variant). */
export async function resolveHls(fetchImpl: DlFetch, url: string, headers: Record<string, string>, cap: number, signal?: AbortSignal): Promise<{ segments: HlsSegment[]; height: number }> {
  let text = await fetchText(fetchImpl, url, headers, signal);
  let at = url;
  let height = 0;
  if (isMasterPlaylist(text)) {
    const v = pickVariant(parseMaster(text, url), cap);
    if (!v) throw new DownloadError('the stream lists no video', false);
    at = v.url;
    height = v.height;
    text = await fetchText(fetchImpl, at, headers, signal);
  }
  if (/#EXT-X-PLAYLIST-TYPE:EVENT/.test(text) || (!/#EXT-X-ENDLIST/.test(text) && /#EXT-X-TARGETDURATION/.test(text) && !/#EXTINF/.test(text))) {
    throw new DownloadError('this is a live stream; it cannot be downloaded', false);
  }
  const segments = parseMedia(text, at);
  if (segments.length === 0) throw new DownloadError('the stream lists no segments', false);
  return { segments, height };
}

/**
 * Download every segment into `work` (seg-<n>.bin, decrypted), resuming the
 * ones already there, then join them into `dest` as one MP4: fMP4 segments
 * after their init segment; MPEG-TS through mux.js into fragmented MP4.
 */
export async function downloadHls(
  fetchImpl: DlFetch,
  url: string,
  headers: Record<string, string>,
  cap: number,
  work: string,
  dest: string,
  onProgress: Progress,
  signal?: AbortSignal
): Promise<{ bytes: number; height: number }> {
  fs.mkdirSync(work, { recursive: true });
  const { segments, height } = await resolveHls(fetchImpl, url, headers, cap, signal);
  const keys = new Map<string, Buffer>();
  const total = segments.length;
  let done = 0;
  const segFile = (i: number) => path.join(work, `seg-${String(i).padStart(6, '0')}.bin`);
  for (let i = 0; i < total; i++) if (fs.existsSync(segFile(i))) done++;
  onProgress(done, total);
  const fetchSeg = async (i: number): Promise<void> => {
    const f = segFile(i);
    if (fs.existsSync(f)) return;
    const s = segments[i];
    const h = { ...headers };
    if (s.range) h.Range = `bytes=${s.range.offset}-${s.range.offset + s.range.length - 1}`;
    let data = await fetchBytes(fetchImpl, s.url, h, signal);
    if (s.key && s.key.method === 'AES-128') {
      let k = keys.get(s.key.uri);
      if (!k) {
        k = await fetchBytes(fetchImpl, s.key.uri, headers, signal);
        if (k.length !== 16) throw new DownloadError('the stream key is not a 16-byte AES key', false);
        keys.set(s.key.uri, k);
      }
      const d = crypto.createDecipheriv('aes-128-cbc', k, ivFor(s));
      data = Buffer.concat([d.update(data), d.final()]);
    }
    fs.writeFileSync(f + '.part', data);
    fs.renameSync(f + '.part', f);
    done++;
    onProgress(done, total);
  };
  // a few at a time, in order of need
  let next = 0;
  const lanes = Array.from({ length: 3 }, async () => {
    while (next < total) {
      const i = next++;
      await fetchSeg(i);
    }
  });
  await Promise.all(lanes);
  if (signal?.aborted) throw new DownloadError('stopped', false);

  const out = dest + '.part';
  const fmp4 = segments[0].map !== null;
  if (fmp4) {
    const fd = fs.openSync(out, 'w');
    try {
      let lastMap: string | null = null;
      for (let i = 0; i < total; i++) {
        const m = segments[i].map;
        if (m && m !== lastMap) {
          if (lastMap === null) fs.writeSync(fd, await fetchBytes(fetchImpl, m, headers, signal));
          lastMap = m;
        }
        fs.writeSync(fd, fs.readFileSync(segFile(i)));
      }
    } finally {
      fs.closeSync(fd);
    }
  } else {
    await transmuxTs(total, segFile, out);
  }
  const bytes = fs.statSync(out).size;
  if (bytes === 0) throw new DownloadError('joining the stream produced nothing', false);
  fs.renameSync(out, dest);
  return { bytes, height };
}

/** MPEG-TS segments -> one fragmented MP4 (mux.js). */
async function transmuxTs(total: number, segFile: (i: number) => string, out: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const muxjs = require('mux.js') as { mp4: { Transmuxer: new (o: Record<string, unknown>) => MuxTransmuxer } };
  const tm = new muxjs.mp4.Transmuxer({ remux: true, keepOriginalTimestamps: false });
  const fd = fs.openSync(out, 'w');
  let wroteInit = false;
  let failed: Error | null = null;
  tm.on('data', (seg: { initSegment: Uint8Array; data: Uint8Array }) => {
    try {
      if (!wroteInit) {
        fs.writeSync(fd, seg.initSegment);
        wroteInit = true;
      }
      fs.writeSync(fd, seg.data);
    } catch (e) {
      failed = e as Error;
    }
  });
  try {
    for (let i = 0; i < total; i++) {
      tm.push(new Uint8Array(fs.readFileSync(segFile(i))));
      tm.flush();
      if (failed) throw failed;
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!wroteInit) throw new DownloadError('the stream is not in a format the app can join (MPEG-TS or fMP4)', false);
}

interface MuxTransmuxer {
  on(ev: 'data', cb: (seg: { initSegment: Uint8Array; data: Uint8Array }) => void): void;
  push(b: Uint8Array): void;
  flush(): void;
}
