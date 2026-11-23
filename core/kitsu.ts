/**
 * Partial-word title lookup.
 *
 * AniList's `search` matches whole words: "frieren" finds Frieren, "fri" and
 * "frie" find nothing (measured), so a user still typing sees an empty grid.
 * Kitsu's public API searches by word start ("fri" -> Frieren, Friends …) and
 * states each title's AniList id. When AniList answers nothing for typed text,
 * the search asks Kitsu for the AniList ids of what the words start, then asks
 * AniList for exactly those titles (same sort, same filters), so the grid is
 * still AniList's titles.
 */
const API = 'https://kitsu.io/api/edge';
const UA = 'Sakuga/0.7.3 (desktop anime and manga app)';
const LIMIT = 20;
const TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; ids: number[] }>();

export type KitsuFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

interface KitsuBody {
  data?: Array<{ relationships?: { mappings?: { data?: Array<{ id: string }> } } }>;
  included?: Array<{ type: string; id: string; attributes?: { externalSite?: string; externalId?: string } }>;
}

/** AniList ids in a Kitsu answer, in Kitsu's order (best match first). */
export function anilistIdsOf(body: unknown, media: 'ANIME' | 'MANGA'): number[] {
  const b = (body ?? {}) as KitsuBody;
  const site = media === 'MANGA' ? 'anilist/manga' : 'anilist/anime';
  const maps = new Map<string, number>();
  for (const inc of b.included ?? []) {
    if (inc.type !== 'mappings' || inc.attributes?.externalSite !== site) continue;
    const n = Number(inc.attributes.externalId);
    if (Number.isInteger(n) && n > 0) maps.set(inc.id, n);
  }
  const out: number[] = [];
  for (const row of b.data ?? []) {
    for (const m of row.relationships?.mappings?.data ?? []) {
      const n = maps.get(m.id);
      if (n !== undefined && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

/** AniList ids of titles whose words start with the typed text, or [] (never throws). */
export async function prefixAnilistIds(
  text: string,
  media: 'ANIME' | 'MANGA',
  fetchImpl: KitsuFetch = fetch as unknown as KitsuFetch
): Promise<number[]> {
  const q = text.trim().slice(0, 100);
  if (q.length < 2) return [];
  const key = `${media}|${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ids;
  const kind = media === 'MANGA' ? 'manga' : 'anime';
  const url =
    `${API}/${kind}?filter%5Btext%5D=${encodeURIComponent(q)}&page%5Blimit%5D=${LIMIT}` +
    `&fields%5B${kind}%5D=mappings&include=mappings&fields%5Bmappings%5D=externalSite,externalId`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/vnd.api+json' }, signal: controller.signal });
    if (!res.ok) return [];
    const ids = anilistIdsOf(await res.json(), media);
    cache.set(key, { at: Date.now(), ids });
    return ids;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
