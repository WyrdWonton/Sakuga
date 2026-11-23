/**
 * Ad/tracker blocking engine.
 *
 * Wraps the @ghostery/adblocker engine (uBlock-Origin style filter lists,
 * "ads and tracking" set) with Sakuga's disk cache under
 * <dataDir>/cache/filters/ :
 *
 * - engine.bin    : the serialized engine (fast startup, no re-parse).
 * - metadata.json : list names, last-updated stamp, rule count.
 *
 * Startup always succeeds offline: a readable cache is used when present,
 * otherwise the small seed list (assets/filters/seed.txt) is parsed. A
 * network update happens at most once per 24 hours (or on demand); on
 * failure the current engine is kept.
 *
 * Everything here is importable from plain Node (the tests rely on it):
 * a fetch implementation is always injected for updates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { adsAndTrackingLists, ENGINE_VERSION } from '@ghostery/adblocker';
import type { Fetch } from '@ghostery/adblocker';
import { ElectronBlocker } from '@ghostery/adblocker-electron';

export interface EngineMeta {
  lists: string[];
  lastUpdated: number | null;
  ruleCount: number;
}

export interface AdblockEngine {
  engine: ElectronBlocker;
  meta: EngineMeta | null;
  from: 'cache' | 'seed';
}

/**
 * Cosmetic filters are OFF: applying them requires a preload script inside
 * third-party frames (nodeIntegrationInSubFrames / IPC in sub-frames),
 * which the hard rules forbid. Network + CSP filtering stay on.
 */
export function makeEngineConfig(): {
  loadCosmeticFilters: boolean;
  loadGenericCosmeticsFilters: boolean;
} {
  return { loadCosmeticFilters: false, loadGenericCosmeticsFilters: false };
}

export function engineDir(dataDir: string): string {
  return path.join(dataDir, 'cache', 'filters');
}

/** Hostname (lowercased) of a URL, 'unknown' when unparseable. */
export function hostOf(url: string): string {
  try {
    let host = new URL(url).hostname.toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
      host = host.slice(1, -1);
    }
    return host;
  } catch {
    return 'unknown';
  }
}

/**
 * Requests the blocker must never evaluate: non-http(s) schemes (file:,
 * devtools:, data:, about:, covercache:, ...) and the app's own origin
 * (the Vite dev server in dev).
 */
export function isExempt(url: string, appOrigin: string | null): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  if (appOrigin !== null && u.origin === appOrigin) return true;
  return false;
}

/** Update policy: force always wins; otherwise at most once per interval. */
export function shouldUpdate(
  meta: EngineMeta | null,
  now: number,
  force: boolean,
  minIntervalMs: number
): boolean {
  if (force) return true;
  if (meta === null || meta.lastUpdated === null) return true;
  return now - meta.lastUpdated >= minIntervalMs;
}

/** Human-readable names of the fetched lists (for the IPC status). */
export function listNames(): string[] {
  return adsAndTrackingLists.map((u) => {
    const base = u.split('/').pop() ?? 'list';
    return base.replace(/\.txt$/, '');
  });
}

/**
 * Fallback seed list (kept in sync with assets/filters/seed.txt). Used only
 * when the seed file cannot be read at all.
 */
export const EMBEDDED_SEED = [
  '||doubleclick.net^',
  '||googlesyndication.com^',
  '||google-analytics.com^',
  '||googletagmanager.com^',
  '||adservice.google.com^',
  '||facebook.net^',
  '||amazon-adsystem.com^',
  '||criteo.com^',
  '||taboola.com^',
  '||outbrain.com^',
  '||scorecardresearch.com^',
  '||quantserve.com^',
  '||mopub.com^',
  '||unityads.unity3d.com^'
].join('\n');

/** Seed text: explicit override, else the committed file, else embedded. */
export function loadSeedText(explicit: string | null): string {
  if (explicit !== null && explicit.trim().length > 0) return explicit;
  // Compiled: dist/core/adblock/engine.js → project root is three up.
  const file = path.resolve(__dirname, '../../../assets/filters/seed.txt');
  try {
    const t = fs.readFileSync(file, 'utf8');
    if (t.trim().length > 0) return t;
  } catch {
    // missing/unreadable → embedded fallback
  }
  return EMBEDDED_SEED;
}

/** Parse a filter string into an engine (sync, no network). */
export function makeSeedEngine(seed: string): ElectronBlocker {
  return ElectronBlocker.parse(seed, makeEngineConfig());
}

/** Fetch and parse the full "ads and tracking" list set (network). */
export function buildUpdatedEngine(fetchImpl: Fetch): Promise<ElectronBlocker> {
  return ElectronBlocker.fromLists(fetchImpl, adsAndTrackingLists, makeEngineConfig());
}

/** Atomically persist the serialized engine plus its metadata. */
export function saveEngine(dataDir: string, engine: ElectronBlocker, meta: EngineMeta): void {
  const dir = engineDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const bin = path.join(dir, 'engine.bin');
  fs.writeFileSync(`${bin}.tmp`, engine.serialize());
  fs.renameSync(`${bin}.tmp`, bin);
  const metaFile = path.join(dir, 'metadata.json');
  const out = { ...meta, engineVersion: ENGINE_VERSION };
  fs.writeFileSync(`${metaFile}.tmp`, JSON.stringify(out, null, 2));
  fs.renameSync(`${metaFile}.tmp`, metaFile);
}

/**
 * Load the engine for startup: cache first (deserialize), seed list when
 * there is no cache or the cache is unreadable (engine version mismatch,
 * corruption, missing file).
 */
export function loadEngine(
  dataDir: string,
  seed: string,
  log?: (message: string, fields?: Record<string, unknown>) => void
): AdblockEngine {
  const dir = engineDir(dataDir);
  const bin = path.join(dir, 'engine.bin');
  const metaFile = path.join(dir, 'metadata.json');
  let meta: EngineMeta | null = null;
  if (fs.existsSync(metaFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as {
        lists?: unknown;
        lastUpdated?: unknown;
        ruleCount?: unknown;
      };
      if (Array.isArray(raw.lists) && typeof raw.ruleCount === 'number') {
        meta = {
          lists: raw.lists.filter((l): l is string => typeof l === 'string'),
          lastUpdated: typeof raw.lastUpdated === 'number' ? raw.lastUpdated : null,
          ruleCount: raw.ruleCount
        };
      }
    } catch {
      meta = null;
    }
  }
  if (fs.existsSync(bin)) {
    try {
      const buf = fs.readFileSync(bin);
      const engine = ElectronBlocker.deserialize(new Uint8Array(buf));
      return { engine, meta, from: 'cache' };
    } catch (e) {
      log?.('engine cache unreadable, falling back to seed list', {
        error: e instanceof Error ? e.message : String(e)
      });
    }
  }
  const engine = makeSeedEngine(seed);
  // A seed engine never carries a "last updated" stamp: the update scheduler
  // must retry the network on the next run.
  return {
    engine,
    meta: { lists: ['seed'], lastUpdated: null, ruleCount: engine.getFilters().networkFilters.length },
    from: 'seed'
  };
}
