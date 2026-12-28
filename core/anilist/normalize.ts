/**
 * Pure normalizers: AniList GraphQL media -> the app's provider-neutral
 * metadata shapes.
 *
 * Ground truth is `tests/fixtures/anilist/` (real payloads). Two rules run
 * through every function here:
 *
 * - **Never invent an id.** `malId = idMal ?? null`; an entry without a MAL id
 *   is still usable (two of the six "Frieren" search hits have `idMal: null`).
 * - **Adult media never reaches the UI.** The queries already ask
 *   `isAdult: false`, and the mappers drop adult nodes again so a provider-side
 *   default change cannot leak through.
 */
import { adultAllowed } from './adult';
import type {
  AnimeRelationEntry,
  AnimeRecommendationEntry,
  ScheduleEntry,
  TopAnimeEntry
} from '../../shared/ipc';
import type { AnimeMeta } from '../../shared/mal';
import {
  pickTitle,
  sanitizeTitleLanguage,
  type TitleLanguage
} from '../../shared/title-language';
import type {
  AnilistAiringSchedule,
  AnilistMedia,
  AnilistRelationNode,
  AnilistStudioEdge,
  AnilistStudioNode,
  AnilistTitle
} from './types';

const DAY_KEYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday'
] as const;

/** `MediaEdge.relationType` -> the label the UI shows (Jikan-era wording). */
const RELATION_LABEL: Record<string, string> = {
  PREQUEL: 'Prequel',
  SEQUEL: 'Sequel',
  ALTERNATIVE: 'Alternative version',
  ALTERNATIVE_SETTING: 'Alternative setting',
  ADAPTATION: 'Adaptation',
  SOURCE: 'Source',
  PARENT: 'Parent story',
  CONTAINS: 'Full story',
  SPIN_OFF: 'Spin-off',
  SIDE_STORY: 'Side story',
  CHARACTER: 'Character',
  SUMMARY: 'Summary',
  RECAP: 'Recap',
  TAG: 'Tag',
  REFERENCE: 'Reference',
  YOUTUBE_VIDEO: 'YouTube video',
  OTHER: 'Other'
};

/**
 * The title-language choice (Settings > Anime data > Title language), held
 * here because every AniList surface normalises through this file. Set once
 * at startup and after every settings save (core/ipc.ts); the default keeps
 * today's behaviour — romaji first, english, then native.
 */
let titleLanguagePref: TitleLanguage = 'romaji';

export function setTitleLanguagePref(lang: unknown): void {
  titleLanguagePref = sanitizeTitleLanguage(lang);
}

export function titleLanguage(): TitleLanguage {
  return titleLanguagePref;
}

function titleOf(t: AnilistTitle | null | undefined): string {
  // The pref chains (shared/title-language.ts) all end in the old
  // romaji → english → native order, so the default is byte-identical to
  // the loop this replaced.
  return pickTitle(t, titleLanguagePref);
}

/**
 * The names the matcher compares a source row against: every title AniList
 * carries (romaji, english, native) plus the synonyms, deduped.
 *
 * This is deliberately LANGUAGE-INDEPENDENT: the title-language setting
 * decides which title is DISPLAYED (titleOf), and a matcher that only saw
 * the displayed one would stop recognising rows named in another language —
 * a source row named in romaji must still match an entry shown in english,
 * and vice versa. Consumers that SHOW these names drop the one already
 * shown (the title page's AKA list filters the displayed title out).
 */
export function altTitlesAnilist(m: {
  title?: AnilistTitle | null;
  synonyms?: string[] | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (s: unknown): void => {
    const v = typeof s === 'string' ? s.trim() : '';
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push(v);
  };
  push(m.title?.romaji);
  push(m.title?.english);
  push(m.title?.native);
  if (Array.isArray(m.synonyms)) for (const s of m.synonyms) push(s);
  return out;
}

/**
 * AniList descriptions are HTML (`<em>`, `<br>`). Paragraph breaks become
 * blank lines, every other tag is dropped, and the handful of entities that
 * appear in real payloads are decoded. The output is what the Details pane
 * renders as plain text.
 */
export function stripAnilistHtml(html: unknown): string {
  if (typeof html !== 'string') return '';
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 0-100 AniList score -> 0-10 with one decimal; unscored stays null. */
export function scoreOf(m: {
  averageScore?: number | null;
}): number | null {
  const s = m.averageScore;
  if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0) return null;
  return Math.round(s) / 10;
}

/** RELEASING / FINISHED / NOT_YET_RELEASED / FINISHING -> app status keys. */
export function statusToUi(status: unknown): string {
  switch (String(status ?? '').toUpperCase()) {
    case 'RELEASING':
    case 'FINISHING':
      return 'airing';
    case 'FINISHED':
      return 'finished';
    case 'NOT_YET_RELEASED':
      return 'upcoming';
    default:
      return '';
  }
}

/**
 * TV / TV_SHORT / MOVIE / SPECIAL / OVA / ONA / MUSIC -> the lowercase media
 * type the UI already understands. ONA maps to 'ova' because both are
 * web-only releases and the UI has no web-only label (the MAL normalizer maps
 * anything outside its list to 'unknown', which would hide the type).
 */
export function formatToMediaType(format: unknown): string {
  switch (String(format ?? '').toUpperCase()) {
    case 'TV':
    case 'TV_SHORT':
      return 'tv';
    case 'MOVIE':
      return 'movie';
    case 'OVA':
    case 'ONA':
      return 'ova';
    case 'SPECIAL':
      return 'special';
    case 'MUSIC':
      return 'music';
    // manga formats
    case 'MANGA':
      return 'manga';
    case 'NOVEL':
      return 'novel';
    case 'ONE_SHOT':
      return 'one shot';
    default:
      return 'unknown';
  }
}

/** 'SPRING' -> 'spring' (the app stores season names lowercase). */
export function seasonToUi(season: unknown): string {
  const s = String(season ?? '').toLowerCase();
  return ['winter', 'spring', 'summer', 'fall'].includes(s) ? s : '';
}

export function yearOf(m: { seasonYear?: number | null }): number | null {
  return typeof m.seasonYear === 'number' && Number.isFinite(m.seasonYear)
    ? m.seasonYear
    : null;
}

export function coverOfAnilist(m: {
  coverImage?: { extraLarge?: string | null; large?: string | null; medium?: string | null } | null;
}): string {
  const c = m.coverImage;
  if (!c) return '';
  for (const key of ['extraLarge', 'large', 'medium'] as const) {
    const v = typeof c[key] === 'string' ? (c[key] as string) : '';
    if (v.startsWith('https://')) return v;
  }
  return '';
}

/**
 * Studio names, main studio first (the app shows the first one prominently).
 * Both real shapes are accepted: `studios { edges { isMain node } }` (what the
 * live host returns today) and a plain `nodes` list.
 */
export function studiosOf(m: {
  studios?: { edges?: AnilistStudioEdge[] | null; nodes?: AnilistStudioNode[] | null } | null;
}): string[] {
  const main: string[] = [];
  const other: string[] = [];
  const seen = new Set<string>();
  const push = (name: unknown, isMain: boolean): void => {
    const v = typeof name === 'string' ? name.trim() : '';
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    (isMain ? main : other).push(v);
  };
  for (const e of m.studios?.edges ?? []) {
    push(e?.node?.name, e?.isMain === true);
  }
  for (const n of m.studios?.nodes ?? []) {
    push(n?.name, false);
  }
  return [...main, ...other];
}

/** True when the entry (or a node) must not be shown. */
export function isAdultBlocked(m: { isAdult?: boolean | null; type?: string | null }): boolean {
  if (m.isAdult !== true) return false;
  // allowed when Settings says so for that medium.
  return !adultAllowed(m.type === 'MANGA' ? 'MANGA' : 'ANIME');
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function genresOf(m: { genres?: string[] | null }): string[] {
  return Array.isArray(m.genres)
    ? m.genres.filter((g): g is string => typeof g === 'string' && g.trim() !== '')
    : [];
}

/**
 * The provider-neutral metadata row. `anilistId` is always present (it is the
 * AniList `id`), `malId` only when the entry is also on MyAnimeList.
 */
export function mediaToAnimeMeta(m: AnilistMedia): AnimeMeta {
  return {
    anilistId: m.id,
    malId: numOrNull(m.idMal),
    title: titleOf(m.title),
    altTitles: altTitlesAnilist(m),
    episodes: numOrNull(m.episodes),
    status: statusToUi(m.status),
    mediaType: formatToMediaType(m.format),
    genres: genresOf(m),
    synopsis: stripAnilistHtml(m.description),
    score: scoreOf(m),
    studios: studiosOf(m),
    coverUrl: coverOfAnilist(m),
    season: seasonToUi(m.season),
    year: yearOf(m),
    ...(m.type === 'MANGA'
      ? {
          media: 'manga' as const,
          chapters: numOrNull(m.chapters),
          volumes: numOrNull(m.volumes),
          country: typeof m.countryOfOrigin === 'string' ? m.countryOfOrigin : null,
          authors: [
            ...new Set(
              (m.staff?.edges ?? [])
                .filter((e) => /story|art|original/i.test(String(e?.role ?? '')))
                .map((e) => String(e?.node?.name?.full ?? '').trim())
                .filter(Boolean)
            )
          ].slice(0, 4)
        }
      : m.type === 'ANIME'
        ? { media: 'anime' as const }
        : {})
  };
}

/** One row of a Discover "top" list; `ranked` is the 1-based position given by the caller. */
export function mediaToTopEntry(
  m: AnilistMedia,
  ranked: number | null = null
): TopAnimeEntry | null {
  if (isAdultBlocked(m)) return null;
  const title = titleOf(m.title);
  if (!title) return null;
  return {
    malId: numOrNull(m.idMal),
    anilistId: m.id,
    title,
    cover: coverOfAnilist(m),
    score: scoreOf(m),
    ranked,
    episodes: numOrNull(m.episodes),
    status: statusToUi(m.status)
  };
}

/**
 * One weekly airing. `airingAt` is the epoch seconds of the NEXT unaired
 * episode, so the weekday/hour come straight from that timestamp (UTC) and
 * `episodesAired` is the episode number minus one — the count already shown
 * when that episode has not aired yet.
 */
export function airingToScheduleEntry(row: AnilistAiringSchedule): ScheduleEntry | null {
  const m = row?.media;
  if (!m || isAdultBlocked(m)) return null;
  const at = numOrNull(row.airingAt);
  if (at === null) return null;
  const title = titleOf(m.title);
  if (!title) return null;
  const d = new Date(at * 1000);
  const expected = numOrNull(m.episodes);
  const ep = numOrNull(row.episode);
  return {
    malId: numOrNull(m.idMal),
    anilistId: m.id,
    title,
    cover: coverOfAnilist(m),
    day: DAY_KEYS[(d.getUTCDay() + 6) % 7],
    utcHour: d.getUTCHours(),
    utcMinute: d.getUTCMinutes(),
    status: statusToUi(m.status),
    episodesAired: ep === null ? null : Math.max(0, ep - 1),
    episodesExpected: expected
  };
}

/** Type guard: a node of the page's own medium that we are allowed to show.
 * An anime page lists anime relations, a manga page manga ones: the
 *  two stay apart, as everywhere else. */
function usableNode(
  node: AnilistRelationNode | null | undefined,
  media: 'ANIME' | 'MANGA' = 'ANIME'
): node is AnilistRelationNode {
  return !!node && node.type === media && !isAdultBlocked(node);
}

function mediaOfNode(node: AnilistRelationNode): 'anime' | 'manga' {
  return node.type === 'MANGA' ? 'manga' : 'anime';
}

/**
 * Relations of one media. Relation nodes are not all anime (an `ADAPTATION`
 * edge points at the source manga, an `ALTERNATIVE` edge at a novel), and this
 * app can only open an anime card — so non-anime nodes are dropped.
 */
export function relationsToEntries(m: {
  relations?: { edges?: { relationType?: string | null; node: AnilistRelationNode }[] | null } | null;
}, media: 'ANIME' | 'MANGA' = 'ANIME'): AnimeRelationEntry[] {
  const out: AnimeRelationEntry[] = [];
  const seen = new Set<number>();
  for (const e of m.relations?.edges ?? []) {
    const node = e?.node;
    if (!usableNode(node, media)) continue;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    const type = String(e.relationType ?? '').toUpperCase();
    out.push({
      malId: numOrNull(node.idMal),
      anilistId: node.id,
      title: titleOf(node.title),
      cover: coverOfAnilist(node),
      relation: RELATION_LABEL[type] ?? type.replace(/_/g, ' ').toLowerCase(),
      media: mediaOfNode(node),
      // the names, format and length the title matcher compares against, so
      // matching needs no lookup per related title
      altTitles: altTitlesAnilist(node),
      mediaType: formatToMediaType(node.format),
      episodes: numOrNull(node.episodes)
    });
  }
  return out;
}

export function recommendationsToEntries(m: {
  recommendations?: {
    nodes?: { mediaRecommendation?: AnilistRelationNode | null }[] | null;
  } | null;
}, media: 'ANIME' | 'MANGA' = 'ANIME'): AnimeRecommendationEntry[] {
  const out: AnimeRecommendationEntry[] = [];
  const seen = new Set<number>();
  for (const n of m.recommendations?.nodes ?? []) {
    const node = n?.mediaRecommendation;
    if (!usableNode(node, media)) continue;
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    out.push({
      malId: numOrNull(node.idMal),
      anilistId: node.id,
      title: titleOf(node.title),
      cover: coverOfAnilist(node),
      media: mediaOfNode(node)
    });
  }
  return out;
}

/**
 * Trailer URL for one media (https only). AniList's `trailer.id` is the video
 * id on the named site; anything other than the two sites it actually uses is
 * treated as "no trailer" rather than guessed at.
 */
export function trailerToUrl(m: {
  trailer?: { id?: string | null; site?: string | null } | null;
}): string | null {
  const id = typeof m.trailer?.id === 'string' ? m.trailer.id.trim() : '';
  const site = String(m.trailer?.site ?? '').toLowerCase();
  if (!id) return null;
  if (site === 'youtube') return `https://www.youtube.com/watch?v=${id}`;
  if (site === 'dailymotion') return `https://www.dailymotion.com/video/${id}`;
  return null;
}
