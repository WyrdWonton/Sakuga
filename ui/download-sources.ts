/**
 * Where a title can be downloaded from, and a source's own episode list in
 * the title's numbers. Shared by the title page and the Downloads
 * page (Change source, Download more).
 */
import { episodeNumberMap } from '../shared/title-identity';
import { sourceInstalled, sourceName } from './sources';
import type { MenuSource } from './download-menu';

/** Every enabled source that has this AniList title (not Downloads itself). */
export async function sourcesOfTitle(media: 'anime' | 'manga', anilistId: number, title: string): Promise<MenuSource[]> {
  const found = media === 'manga' ? await window.sakuga.mangaFind(anilistId, [title]) : await window.sakuga.sourcesFind(anilistId, title, [title], '', null, false);
  return found.aliases
    .filter((a) => a.sourceId !== 'local' && a.sourceId !== 'anilist' && sourceInstalled(a.sourceId))
    .map((a) => ({ sourceId: a.sourceId, sourceName: sourceName(a.sourceId), animeId: a.animeId }));
}

/** A source's own list as the title's numbers -> its episode / chapter ids. */
export async function episodesOfSource(media: 'anime' | 'manga', a: { sourceId: string; animeId: string }, titleEpisodes = 0): Promise<Array<{ number: number; episodeId: string }>> {
  if (media === 'manga') {
    const got = await window.sakuga.mangaChapters(a.sourceId, a.animeId);
    const seen = new Set<number>();
    const out: Array<{ number: number; episodeId: string }> = [];
    for (const c of got.chapters as Array<{ id: string; number: number | null }>) {
      if (c.number === null || !Number.isFinite(c.number) || seen.has(c.number)) continue;
      seen.add(c.number);
      out.push({ number: c.number, episodeId: c.id });
    }
    return out.sort((x, y) => x.number - y.number);
  }
  const got = await window.sakuga.getEpisodes(a.sourceId, a.animeId);
  const rows = (Array.isArray(got) ? got : [])
    .map((raw) => {
      const e = raw as { number?: unknown; id?: unknown };
      return { number: Number(e.number ?? 0), id: String(e.id ?? '') };
    })
    .filter((e) => e.id !== '');
  // the title's numbers, through the row's own mapping (the title page's rule)
  const map = episodeNumberMap(null, rows);
  const out: Array<{ number: number; episodeId: string }> = [];
  const max = Math.max(titleEpisodes, rows.length, ...rows.map((r) => r.number));
  for (let n = 1; n <= max; n++) {
    const at = map.at(n);
    if (at !== null) out.push({ number: n, episodeId: at });
  }
  return out;
}
