/**
 * Which anime have an English dub.
 *
 * A dub is a fact about the title, not about a source (a source may simply
 * lack one), and AniList does not record it. The community-kept MAL-Dubs list
 * does: MyAnimeList ids of anime with an English dub (`dubbed`) and of anime
 * only partly dubbed (`incomplete`). It is AGPL-licensed, so it is downloaded
 * at runtime and kept in the data folder, never shipped with the app.
 *
 *   https://github.com/MAL-Dubs/MAL-Dubs  (data/dubInfo.json)
 *
 * The saved copy is refreshed when older than 7 days; when the download fails
 * the saved copy is used, however old. Only when there is no copy at all does
 * the caller hear "unavailable".
 */
import fs from 'node:fs';
import path from 'node:path';

export const DUB_LIST_URL = 'https://raw.githubusercontent.com/MAL-Dubs/MAL-Dubs/main/data/dubInfo.json';
export const DUB_LIST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FILE = 'dub-list.json';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';

export interface DubList {
  /** MyAnimeList ids with an English dub (complete or partial). */
  ids: number[];
  fetchedAt: number;
}

let memory: DubList | null = null;
let inFlight: Promise<DubList | null> | null = null;

/** The ids in a dubInfo.json body (dubbed + incomplete), or null when it is not one. */
export function parseDubInfo(body: unknown): number[] | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as { dubbed?: unknown; incomplete?: unknown };
  if (!Array.isArray(o.dubbed)) return null;
  const out = new Set<number>();
  for (const v of [...o.dubbed, ...(Array.isArray(o.incomplete) ? o.incomplete : [])]) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return out.size > 0 ? [...out].sort((a, b) => a - b) : null;
}

function readSaved(dataDir: string): DubList | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, FILE), 'utf8')) as Partial<DubList>;
    const ids = Array.isArray(raw.ids) ? raw.ids.filter((n) => Number.isInteger(n) && n > 0) : [];
    if (ids.length === 0) return null;
    return { ids, fetchedAt: Number(raw.fetchedAt) || 0 };
  } catch {
    return null;
  }
}

export type DubFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

async function download(fetchImpl: DubFetch): Promise<number[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetchImpl(DUB_LIST_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) return null;
    return parseDubInfo(await res.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The dub list: memory, else the saved copy, refreshed when stale. Null = none at all. */
export async function getDubList(
  dataDir: string,
  opts: { now?: number; fetchImpl?: DubFetch } = {}
): Promise<DubList | null> {
  const now = opts.now ?? Date.now();
  if (!memory) memory = readSaved(dataDir);
  if (memory && now - memory.fetchedAt < DUB_LIST_MAX_AGE_MS) return memory;
  if (!inFlight) {
    inFlight = (async () => {
      const ids = await download(opts.fetchImpl ?? (fetch as unknown as DubFetch));
      if (ids) {
        memory = { ids, fetchedAt: now };
        try {
          fs.writeFileSync(path.join(dataDir, FILE), JSON.stringify(memory));
        } catch {
          /* kept in memory; saved next time */
        }
      }
      return memory;
    })().finally(() => {
      inFlight = null;
    });
  }
  return await inFlight;
}

/** Tests only. */
export function resetDubListMemory(): void {
  memory = null;
  inFlight = null;
}
