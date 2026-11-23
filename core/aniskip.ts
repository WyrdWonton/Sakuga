/**
 * Opening / ending times from AniSkip.
 *
 * AniSkip is a community database of opening and ending times by MyAnimeList
 * id and episode number: `api.aniskip.com/v2/skip-times/{malId}/{episode}`.
 * Measured: ~0.5 s, several submissions per type, each with the length of the
 * release it was timed on. The one whose length is nearest the episode playing
 * is used; an ending timed on a different-length release is placed by its
 * distance from the end (credits sit at the end, whatever came before them).
 */
const API = 'https://api.aniskip.com/v2/skip-times';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';
const TTL_MS = 6 * 60 * 60 * 1000;

export interface SkipRange {
  start: number;
  end: number;
}

export interface SkipTimes {
  op: SkipRange | null;
  ed: SkipRange | null;
}

interface AniSkipResult {
  interval?: { startTime?: number; endTime?: number };
  skipType?: string;
  episodeLength?: number;
}

const cache = new Map<string, { at: number; times: SkipTimes }>();

function valid(r: SkipRange): boolean {
  return Number.isFinite(r.start) && Number.isFinite(r.end) && r.start >= 0 && r.end > r.start;
}

/** The op / ed to use for an episode `duration` seconds long (0 = unknown). */
export function pickSkipTimes(results: unknown, duration: number): SkipTimes {
  const list = (Array.isArray(results) ? results : []) as AniSkipResult[];
  const pick = (types: string[], fromEnd: boolean): SkipRange | null => {
    const rows = list.filter((r) => types.includes(String(r.skipType ?? '')) && r.interval);
    if (rows.length === 0) return null;
    // the plain type first ('op' before 'mixed-op'), then the nearest length
    rows.sort((a, b) => {
      const ta = types.indexOf(String(a.skipType));
      const tb = types.indexOf(String(b.skipType));
      if (ta !== tb) return ta - tb;
      if (!(duration > 0)) return 0;
      return Math.abs(Number(a.episodeLength ?? 0) - duration) - Math.abs(Number(b.episodeLength ?? 0) - duration);
    });
    const best = rows[0];
    let range: SkipRange = { start: Number(best.interval!.startTime), end: Number(best.interval!.endTime) };
    const len = Number(best.episodeLength ?? 0);
    if (fromEnd && duration > 0 && len > 0 && Math.abs(len - duration) > 3) {
      const shift = duration - len;
      range = { start: range.start + shift, end: range.end + shift };
    }
    if (duration > 0) range = { start: Math.max(0, range.start), end: Math.min(duration, range.end) };
    return valid(range) ? range : null;
  };
  return { op: pick(['op', 'mixed-op'], false), ed: pick(['ed', 'mixed-ed'], true) };
}

export type SkipFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Times for one episode, or nothing known (never throws). */
export async function getSkipTimes(
  malId: number,
  episode: number,
  duration: number,
  fetchImpl: SkipFetch = fetch as unknown as SkipFetch
): Promise<SkipTimes> {
  const none: SkipTimes = { op: null, ed: null };
  if (!(Number.isInteger(malId) && malId > 0) || !(Number.isFinite(episode) && episode > 0)) return none;
  const key = `${malId}/${episode}`;
  let raw: unknown = null;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    raw = (hit.times as unknown as { raw?: unknown }).raw ?? null;
  }
  if (raw === null) {
    const url = `${API}/${malId}/${Math.floor(episode)}?types=op&types=ed&types=mixed-op&types=mixed-ed&episodeLength=0`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: controller.signal });
      // 404 is AniSkip's "nothing submitted for this episode"
      if (!res.ok) {
        cache.set(key, { at: Date.now(), times: { ...none, raw: [] } as unknown as SkipTimes });
        return none;
      }
      const body = (await res.json()) as { found?: boolean; results?: unknown };
      raw = body && body.found !== false && Array.isArray(body.results) ? body.results : [];
      cache.set(key, { at: Date.now(), times: { ...none, raw } as unknown as SkipTimes });
    } catch {
      return none;
    } finally {
      clearTimeout(timer);
    }
  }
  return pickSkipTimes(raw, duration);
}
