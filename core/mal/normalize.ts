/**
 * Pure normalizers: official MyAnimeList v2 JSON -> shared MalAnime.
 */
import type { MalAnime } from '../../shared/mal';

function nameList(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  return x
    .map((i) =>
      i && typeof i === 'object'
        ? String((i as Record<string, unknown>).name ?? '')
        : ''
    )
    .filter((s) => s !== '');
}

function strList(x: unknown): string[] {
  return Array.isArray(x)
    ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '')
    : [];
}

function str(x: unknown): string {
  return typeof x === 'string' ? x.trim() : '';
}

function dedupe(list: string[], exclude: string): string[] {
  const seen = new Set<string>([exclude.toLowerCase()]);
  const out: string[] = [];
  for (const s of list) {
    const k = s.trim();
    if (k === '' || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out;
}

/**
 * Official API: `alternative_titles: { synonyms: string[], en, ja }`.
 * (The English title is what source sites use; it is NOT the main title.)
 */
export function altTitlesMal(rec: Record<string, unknown>): string[] {
  const a = rec.alternative_titles;
  const o =
    a !== null && typeof a === 'object' ? (a as Record<string, unknown>) : {};
  return dedupe(
    [str(o.en), str(o.ja), ...strList(o.synonyms)],
    String(rec.title ?? '')
  );
}

function normStatus(x: unknown): string {
  switch (String(x ?? '')) {
    case 'airing':
    case 'currently_airing':
      return 'airing';
    case 'finished_airing':
      return 'finished';
    case 'not_yet_aired':
      return 'upcoming';
    default:
      return '';
  }
}

function normMediaType(x: unknown): string {
  const s = String(x ?? '').toLowerCase();
  return ['tv', 'movie', 'ova', 'special', 'music'].includes(s)
    ? s
    : 'unknown';
}

function cover(x: unknown): string {
  const o = x as { jpg?: { image_url?: string } } | undefined;
  return o?.jpg?.image_url ?? '';
}

/**
 * Cover URL from either API. The official MyAnimeList API returns
 * `main_picture: { medium, large }` (v2 shape; no other provider is parsed here).
 */
export function coverOf(rec: Record<string, unknown>): string {
  const mp = rec.main_picture as
    | { large?: unknown; medium?: unknown }
    | null
    | undefined;
  if (mp && typeof mp === 'object') {
    if (typeof mp.large === 'string' && mp.large !== '') return mp.large;
    if (typeof mp.medium === 'string' && mp.medium !== '') return mp.medium;
  }
  return cover(rec.images);
}

function numOrNull(x: unknown): number | null {
  return x === null || x === undefined || x === '' ? null : Number(x);
}

/**
 * Episode count, with the official API's convention honoured: `num_episodes: 0`
 * means "not known yet" (every still-airing title reports 0), not a 0-episode
 * show. Nothing downstream has to special-case it.
 */
function episodesOrNull(x: unknown): number | null {
  const n = numOrNull(x);
  return n === null || n <= 0 ? null : n;
}

export function normalizeMal(json: Record<string, unknown>): MalAnime {
  const season = (json.start_season ?? {}) as Record<string, unknown>;
  const mean = numOrNull(json.mean);
  return {
    malId: Number(json.id),
    title: String(json.title ?? ''),
    altTitles: altTitlesMal(json),
    episodes: episodesOrNull(json.num_episodes),
    status: normStatus(json.status),
    mediaType: normMediaType(json.media_type),
    genres: nameList(json.genres),
    synopsis: String(json.synopsis ?? ''),
    score: mean === null || mean === 0 ? null : mean,
    studios: nameList(json.studios),
    coverUrl: coverOf(json),
    season: String(season.season ?? ''),
    year: numOrNull(season.year)
  };
}

