/**
 * Cover image cache.
 *
 * Covers are stored on disk under <dataDir>/cache/covers/, keyed by the
 * sha256 hex digest of the cover URL. The renderer never fetches cover
 * URLs directly: it asks the bridge for a `covercache://<hash>` protocol
 * URL (see coverProtocolUrl) and the protocol handler in core/main.ts
 * serves the bytes from this cache.
 *
 * - Least-recently-used eviction (file mtime) keeps total size under the
 *   configured cap (Settings > Data > Cover cache).
 * - In-flight fetches are de-duplicated and limited to 4 concurrent.
 * - Fetches carry the source's Referer when the cover belongs to a known
 *   extension (injected via refererFor; main resolves it from the
 *   extension registry).
 * - A small manifest.json maps hash -> { url, referer, type } so the
 *   protocol handler can refetch a cover after a restart.
 *
 * No Electron imports: the fetcher and referer resolver are injected so
 * the module is unit-testable fully offline.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { CoverCacheInfo } from '../shared/ipc';

export const COVER_SCHEME = 'covercache';
const MAX_CONCURRENT = 4;
const FETCH_TIMEOUT_MS = 15_000;
const SERVE_TIMEOUT_MS = 15_000;
// A page's worth of covers is one burst: the renderer asks for every card's
// cover at first paint, so a queued fetch must wait for the fetches in front
// of it before its own timeout starts. `serve` is bounded by that, not by one
// fetch's timeout — see the measured rule in tests/cover-cache.test.ts.
const SERVE_MAX_WAIT_MS = 90_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; Sakuga/0.2)';

export interface CoverFetchResult {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type CoverFetcher = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal }
) => Promise<CoverFetchResult>;

export interface CoverServeResult {
  ok: boolean;
  status: number;
  body?: Uint8Array;
  contentType?: string;
}

export interface CoverCacheOptions {
  dir: string;
  fetchImpl: CoverFetcher;
  /** Size cap in bytes; re-read on every eviction so settings changes apply. */
  capBytes: () => number;
  /** Referer to send when fetching (the source's baseUrl, when known). */
  refererFor?: (url: string) => string | undefined;
  log?: (message: string, fields?: Record<string, unknown>) => void;
  /** protocol scheme (default `covercache`; manga uses `mangacache`). */
  scheme?: string;
  /** eviction trims to this fraction of the cap (default 1). */
  evictTo?: number;
  /** coalesce manifest writes (ms; default 0 = write at once). */
  manifestDebounceMs?: number;
  /** User-Agent for downloads (MangaDex refuses browser-looking agents). */
  userAgent?: string;
}

interface ManifestEntry {
  url: string;
  referer?: string;
  type: string;
}

/** sha256 hex of the cover URL; also the on-disk file name. */
export function coverKey(url: string): string {
  return crypto.createHash('sha256').update(url, 'utf8').digest('hex');
}

/** The protocol URL the renderer points <img> tags at. */
export function coverProtocolUrl(url: string): string {
  return `${COVER_SCHEME}://${coverKey(url)}`;
}

function guessContentType(url: string): string {
  const u = url.toLowerCase().split(/[?#]/)[0];
  if (u.endsWith('.png')) return 'image/png';
  if (u.endsWith('.webp')) return 'image/webp';
  if (u.endsWith('.gif')) return 'image/gif';
  if (u.endsWith('.avif')) return 'image/avif';
  return 'image/jpeg';
}

export class CoverCache {
  private readonly dir: string;
  private readonly fetchImpl: CoverFetcher;
  private readonly capBytes: () => number;
  private readonly refererFor?: (url: string) => string | undefined;
  private readonly log?: (message: string, fields?: Record<string, unknown>) => void;
  private manifest: Record<string, ManifestEntry> = {};
  private manifestLoaded = false;
  private readonly inFlight = new Map<string, Promise<void>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private evicting = false;
  private readonly scheme: string;
  private readonly evictTo: number;
  private readonly manifestDebounceMs: number;
  private manifestTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly userAgent: string;

  constructor(opts: CoverCacheOptions) {
    this.dir = opts.dir;
    this.fetchImpl = opts.fetchImpl;
    this.capBytes = opts.capBytes;
    this.refererFor = opts.refererFor;
    this.log = opts.log;
    this.scheme = opts.scheme ?? COVER_SCHEME;
    this.evictTo = Math.min(1, Math.max(0.1, opts.evictTo ?? 1));
    this.manifestDebounceMs = Math.max(0, opts.manifestDebounceMs ?? 0);
    this.userAgent = opts.userAgent ?? USER_AGENT;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /**
   * Protocol URL for a cover. Warms the cache in the background; the
   * returned URL is stable for the URL (sha256), so repeated renders
   * reuse the same file.
   */
  urlFor(url: string, stableKey?: string, referer?: string): string {
    // a link that expires (MangaDex page links) is cached under a
    // stable key; the manifest keeps the newest link for a later refetch.
    const key = coverKey(stableKey ?? url);
    if (stableKey) {
      this.loadManifest();
      const known = this.manifest[key];
      if (known && known.url !== url) {
        known.url = url;
        this.saveManifest();
      }
    }
    if (!fs.existsSync(this.filePath(key))) this.ensureFetch(url, key, referer);
    return `${this.scheme}://${key}`;
  }

  /** Serve a cached cover by hash, for the protocol handler. */
  async serve(hash: string): Promise<CoverServeResult> {
    this.loadManifest();
    const file = this.filePath(hash);
    const cached = this.readFile(file);
    if (cached) {
      return {
        ok: true,
        status: 200,
        body: cached,
        contentType: this.manifest[hash]?.type ?? 'image/jpeg'
      };
    }
    const known = this.manifest[hash];
    if (!known) return { ok: false, status: 404 };
    this.ensureFetch(known.url, hash);
    const pending = this.inFlight.get(hash);
    if (pending) {
      const bound = this.serveWaitMs();
      let expired = false;
      await Promise.race([
        pending,
        (async (): Promise<void> => {
          await new Promise<void>((r) => setTimeout(r, bound));
          expired = true;
        })()
      ]);
      if (expired) {
        // A page's
        // covers are one burst, and this one's turn had not come inside the
        // bounded wait — the answer we give is 503 and the tile is blank.
        this.log?.(
          'cover still queued past its bound',
          {
            url: known.url,
            waitedMs: bound,
            inFlight: this.inFlight.size,
            queued: this.waiting.length
          }
        );
      }
    }
    const refetched = this.readFile(file);
    if (!refetched) return { ok: false, status: 503 };
    return {
      ok: true,
      status: 200,
      body: refetched,
      contentType: this.manifest[hash]?.type ?? 'image/jpeg'
    };
  }

  info(): CoverCacheInfo {
    const files = this.listFiles();
    return {
      sizeBytes: files.reduce((s, f) => s + f.size, 0),
      fileCount: files.length,
      capBytes: this.capBytes()
    };
  }

  /** Remove every cached cover; returns the number of files removed. */
  clear(): number {
    let removed = 0;
    for (const f of this.listFiles()) {
      try {
        fs.unlinkSync(f.path);
        removed += 1;
      } catch {
        /* already gone */
      }
    }
    this.manifest = {};
    this.manifestLoaded = true;
    this.saveManifest();
    return removed;
  }

  // ---- internals ----

  private filePath(hash: string): string {
    return path.join(this.dir, hash);
  }

  private readFile(file: string): Uint8Array | null {
    try {
      const buf = fs.readFileSync(file);
      try {
        // LRU access refresh: bump atime, keep mtime for ordering.
        const st = fs.statSync(file);
        fs.utimesSync(file, new Date(), new Date(st.mtime));
      } catch {
        /* LRU refresh is best-effort */
      }
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  private listFiles(): Array<{ hash: string; size: number; mtime: number; path: string }> {
    const out: Array<{ hash: string; size: number; mtime: number; path: string }> = [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return out;
    }
    for (const n of names) {
      if (!/^[a-f0-9]{64}$/.test(n)) continue;
      const full = path.join(this.dir, n);
      try {
        const st = fs.statSync(full);
        out.push({ hash: n, size: st.size, mtime: st.mtimeMs, path: full });
      } catch {
        /* gone mid-list */
      }
    }
    return out;
  }

  /**
   * How long a cold request may wait for its own fetch. One fetch's timeout
   * is NOT the bound: a first paint asks for every card's cover at once, the
   * fetches are capped at MAX_CONCURRENT, and this cover's turn comes only
   * after the wave in front of it finishes (measured: a 12-cover page at a
   * 5.2s-per-fetch fixture leaves the last covers 15.6s deep — past one
   * fetch's timeout, which is why the first cards of a page used to come
   * back blank once). The bound is one fetch's timeout per
   * wave in front of us, capped so a page cannot hold the protocol handler
   * hostage forever.
   */
  private serveWaitMs(): number {
    const ahead = this.waiting.length + this.active;
    const waves = 1 + Math.ceil(ahead / MAX_CONCURRENT);
    return Math.min(SERVE_MAX_WAIT_MS, waves * SERVE_TIMEOUT_MS);
  }

  private ensureFetch(url: string, key: string, referer?: string): void {
    // the manifest entry is registered BEFORE the fetch
    // starts. `urlFor` returns the protocol URL synchronously and the protocol
    // handler calls `serve(hash)` right away; with the entry written only AFTER
    // a successful fetch (the old shape), a cold `serve` found neither file nor
    // manifest and answered 404 without ever awaiting the in-flight fetch —
    // every first-ever cover request was broken, and only the second one
    // worked. Registering first is what lets `serve` find the pending fetch
    // and wait for it. The real content type overwrites the guess when the
    // response lands; a failed fetch leaves the entry (serve retries honestly).
    if (!this.manifest[key]) {
      this.manifest[key] = {
        url,
        referer: referer ?? this.refererFor?.(url),
        type: guessContentType(url)
      };
      this.saveManifest();
    }
    const existing = this.inFlight.get(key);
    if (existing) return;
    const p = this.runFetch(url, key);
    this.inFlight.set(key, p);
    void p.finally(() => this.inFlight.delete(key));
  }

  private async runFetch(url: string, key: string): Promise<void> {
    this.loadManifest();
    const referer = this.refererFor?.(url) ?? this.manifest[key]?.referer;
    await this.acquire();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = { 'user-agent': this.userAgent };
      if (referer) headers.referer = referer;
      const res = await this.fetchImpl(url, { headers, signal: ctrl.signal });
      if (!res.ok || res.status < 200 || res.status >= 300) {
        this.log?.(`cover fetch failed (${res.status})`, { url });
        return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const tmp = this.filePath(key) + '.part';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, this.filePath(key));
      const ct = (res.headers.get('content-type') ?? '').split(';')[0]?.trim();
      this.manifest[key] = { url, referer, type: ct || guessContentType(url) };
      this.saveManifest();
      this.evict();
    } catch (e) {
      try {
        fs.unlinkSync(this.filePath(key) + '.part');
      } catch {
        /* no partial file */
      }
      this.log?.('cover fetch error', {
        url,
        error: e instanceof Error ? e.message : String(e)
      });
    } finally {
      clearTimeout(timer);
      this.release();
    }
  }

  private evict(): void {
    if (this.evicting) return;
    this.evicting = true;
    try {
      const cap = this.capBytes();
      const files = this.listFiles();
      let total = files.reduce((s, f) => s + f.size, 0);
      if (total > cap) {
        // One listing, oldest first, trimmed down to `evictTo` of the cap (a
        // full cache would otherwise evict one file per fetch, forever).
        const target = cap * this.evictTo;
        files.sort((a, b) => a.mtime - b.mtime);
        let changed = false;
        for (const victim of files) {
          if (total <= target) break;
          try {
            fs.unlinkSync(victim.path);
          } catch {
            /* already gone */
          }
          if (this.manifest[victim.hash]) {
            delete this.manifest[victim.hash];
            changed = true;
          }
          total -= victim.size;
        }
        if (changed) this.saveManifest();
      }
    } finally {
      this.evicting = false;
    }
  }

  private acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiting.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active -= 1;
    const next = this.waiting.shift();
    if (next) next();
  }

  private manifestPath(): string {
    return path.join(this.dir, 'manifest.json');
  }

  private loadManifest(): void {
    if (this.manifestLoaded) return;
    this.manifestLoaded = true;
    try {
      const raw = fs.readFileSync(this.manifestPath(), 'utf8');
      const parsed = JSON.parse(raw) as Record<string, ManifestEntry>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.manifest = parsed;
      }
    } catch {
      /* first run or corrupt manifest */
    }
  }

  private saveManifest(): void {
    if (this.manifestDebounceMs > 0) {
      if (this.manifestTimer) return;
      this.manifestTimer = setTimeout(() => {
        this.manifestTimer = null;
        this.writeManifest();
      }, this.manifestDebounceMs);
      return;
    }
    this.writeManifest();
  }

  private writeManifest(): void {
    try {
      fs.writeFileSync(this.manifestPath(), JSON.stringify(this.manifest));
    } catch (e) {
      this.log?.('failed to write cover manifest', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
  }
}
