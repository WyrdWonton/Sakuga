/**
 * A source's episode / chapter list in the title's numbers, for automatic
 * downloads. Same rules as the download menu: anime through the title's
 * episode-number mapping, manga one chapter per number in the reader's
 * languages.
 */
import { episodeNumberMap } from '../../shared/title-identity';
import type { LoadedExtension, LoadedMangaExtension } from '../extensions/loader';
import type { EpisodeRef } from './auto';

type Fail = { error: true; message: string };

function failed(r: unknown): r is Fail {
  return !!r && typeof r === 'object' && (r as { error?: unknown }).error === true;
}

export async function animeEpisodes(ext: LoadedExtension | undefined, animeId: string): Promise<EpisodeRef[] | Fail> {
  if (!ext) return { error: true, message: 'The source is not installed or is turned off.' };
  const got = await ext.getEpisodes(animeId);
  if (failed(got)) return { error: true, message: got.message || 'The source did not answer.' };
  const rows = (Array.isArray(got) ? got : [])
    .map((e) => ({ number: Number((e as { number?: unknown }).number ?? 0), id: String((e as { id?: unknown }).id ?? '') }))
    .filter((e) => e.id !== '');
  const map = episodeNumberMap(null, rows);
  const out: EpisodeRef[] = [];
  const max = Math.max(rows.length, ...rows.map((r) => (Number.isFinite(r.number) ? r.number : 0)), 0);
  for (let n = 1; n <= max; n++) {
    const at = map.at(n);
    if (at !== null) out.push({ number: n, episodeId: at });
  }
  return out;
}

export async function mangaChapters(ext: LoadedMangaExtension | undefined, mangaId: string, prefs: unknown): Promise<EpisodeRef[] | Fail> {
  if (!ext) return { error: true, message: 'The source is not installed or is turned off.' };
  const got = await ext.getChapters(mangaId, prefs as never);
  if (failed(got)) return { error: true, message: got.message || 'The source did not answer.' };
  const seen = new Set<number>();
  const out: EpisodeRef[] = [];
  for (const c of (Array.isArray(got) ? got : []) as Array<{ id: string; number: number | null }>) {
    if (c.number === null || !Number.isFinite(c.number) || seen.has(c.number)) continue;
    seen.add(c.number);
    out.push({ number: c.number, episodeId: c.id });
  }
  return out.sort((a, b) => a.number - b.number);
}
