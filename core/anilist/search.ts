/**
 * Metadata search over AniList.
 *
 * This is the provider behind the Discover search box and the automatic
 * library matcher (core/mal/match.ts in ). AniList answers first; the
 * official MyAnimeList API stays as the fallback in core/mal/index.ts, so the
 * result is tagged with the provider that produced it.
 */
import { prefixAnilistIds } from '../kitsu';
import { shortenQuery } from '../mal/index';
import type { AnimeMeta } from '../../shared/mal';
import {
  SEARCH_DOCUMENT,
  SEARCH_FILTERED_DOCUMENT,
  MANGA_SEARCH_FILTERED_DOCUMENT,
  TAG_VALUES_DOCUMENT,
  LINK_SOURCES_DOCUMENT
} from './documents';
import {
  SEARCH_PAGE_SIZE as SURFACE_PAGE,
  SEARCH_ALT_NAME_LIMIT,
  SEARCH_SORTS,
  searchVariables,
  type RejectedOption,
  type SearchFilterInput,
  type SearchSortKey
} from '../../shared/search-surface';
import { gql, type AnilistDeps, type GqlResult } from './client';
import { nameKey, nameSetOf } from '../../shared/title-identity';
import { isAdultBlocked, mediaToAnimeMeta } from './normalize';
import type { AnilistMedia, AnilistPage } from './types';
import type { AnilistTag } from './types';
import type { LinkSourceInfo, TagValueInfo } from '../../shared/ipc';

// The provider's tag names are a property of the provider, not of the query,
// and the tags filter's chips are built from them. Cached in
// memory for an hour, the same pattern as the genre list: one small request
// serves a session, and a session never re-pays it while the user types.
const TAG_VALUES_TTL_MS = 60 * 60 * 1000;
let tagValuesCache: { at: number; values: TagValueInfo[] } | null = null;

export const SEARCH_PAGE_SIZE = SURFACE_PAGE;

export interface AnimeMetaPage {
  entries: AnimeMeta[];
  /** AniList `pageInfo.hasNextPage` — the only paging signal we read. */
  hasNextPage: boolean;
}

type SearchEnvelope = { Page?: AnilistPage | null };

function pageOf(r: GqlResult<SearchEnvelope>): AnilistPage | null {
  return r.ok ? (r.data.Page ?? null) : null;
}

/**
 * One page of search results, or null when AniList did not answer (the caller
 * then decides whether to try MyAnimeList). Adult media never appears: the
 * document asks for `isAdult: false`.
 */
export async function searchAnimeMetaPage(
  query: string,
  page = 1,
  deps: AnilistDeps = {}
): Promise<AnimeMetaPage | null> {
  const q = shortenQuery(typeof query === 'string' ? query.trim() : '');
  if (!q) return null;
  const p = Number.isInteger(page) && page > 0 ? page : 1;
  const r = await gql<SearchEnvelope>(SEARCH_DOCUMENT, { page: p, perPage: SEARCH_PAGE_SIZE, search: q }, deps);
  if (!r.ok) return null;
  const pg = pageOf(r);
  const list = Array.isArray(pg?.media) ? (pg?.media as AnilistMedia[]) : [];
  return {
    entries: list
      .filter((m) => !isAdultBlocked(m))
      .map(mediaToAnimeMeta)
      .filter((e) => e.title !== ''),
    hasNextPage: pg?.pageInfo?.hasNextPage === true
  };
}

export interface SearchTitlesRequest {
  query: string;
  page: number;
  /** The Search section's sort control. `null` leaves the provider's default. */
  sort: SearchSortKey | string | null;
  /** The Search section's filters. Off controls contribute nothing. */
  filters: SearchFilterInput | null;
  /** Names a previously-shown title goes by, picked by
 * `altNamesForShown` in shared/title-identity.ts: a
   *  spelling the provider knows nothing about has no card to read names
   *  from, and the page the user was looking at has one. */
  altNames?: string[];
  perPage?: number;
  /** anime (default) or manga. */
  media?: 'ANIME' | 'MANGA';
}

/**
 * The raw rows of one Search page, before any AnimeMeta
 * conversion — the merged search below needs the provider's own fields to
 * order the union, and AnimeMeta has only what the cards show.
 */
async function searchRawPage(
  req: SearchTitlesRequest,
  deps: AnilistDeps = {}
): Promise<{
  media: AnilistMedia[];
  hasNextPage: boolean;
  rejected: RejectedOption[];
} | null> {
  const media = req.media === 'MANGA' ? 'MANGA' : 'ANIME';
  const built = searchVariables(req.filters ?? {}, req.sort, req.page, req.perPage ?? SEARCH_PAGE_SIZE, media);
  const q = shortenQuery(
    typeof req.query === 'string' ? req.query : String(req.query ?? '')
  );
  if (q) built.variables.search = q;
  const r = await gql<SearchEnvelope>(
    media === 'MANGA' ? MANGA_SEARCH_FILTERED_DOCUMENT : SEARCH_FILTERED_DOCUMENT,
    built.variables,
    deps
  );
  if (!r.ok) return null;
  const pg = pageOf(r);
  const list = Array.isArray(pg?.media) ? (pg.media as AnilistMedia[]) : [];
  return {
    media: list.filter((m) => !isAdultBlocked(m)),
    hasNextPage: pg?.pageInfo?.hasNextPage === true,
    rejected: built.rejected
  };
}

/**
 * The names one title goes by, minus the one the user typed.
 * These are the three PRIMARY names the provider itself
 * declares — `title_romaji`, `title_english`, `title_native` — and 2a measured
 * that those three are enough to reach every copy of the title every installed
 * source carries. The widening synonyms (`SnK`, `AoT`, …) are deliberately not
 * candidates: they return unrelated rows for common abbreviations, and a page
 * of unrelated rows is a worse answer than not searching at all.
 *
 * A title has at most three primary names, so the cap in
 * `SEARCH_ALT_NAME_LIMIT` decides which of the remaining ones are searched.
 */
function altNamesFor(card: AnilistMedia, asked: string): string[] {
  const typed = nameKey(asked);
  const names: string[] = [];
  for (const name of nameSetOf(card)) {
    // nameSetOf puts the primary names first and then the widening names
    // shortest-first, so the first three are the primary trio.
    if (names.length >= 3) break;
    const n = String(name ?? '').trim();
    if (n === '' || nameKey(n) === typed) continue;
    names.push(n);
  }
  return names.slice(0, SEARCH_ALT_NAME_LIMIT);
}

/**
 * Order the merged rows by the sort the section asked for. A
 * merged page is the union of answers asked with different names, so "the
 * requested sort orders the results" is only true if the order can be
 * recomputed — which is why the Search card carries the sort's keys. `SEARCH_MATCH`
 * is the provider's relevance, which cannot be recomputed locally, so the
 * provider's own order is kept and the extra rows follow it.
 */
function mediaSortValue(m: AnilistMedia, key: string): number | string {
  const t = m.title ?? null;
  switch (key) {
    case 'TITLE_ROMAJI':
      return String(t?.romaji ?? '').toLocaleLowerCase();
    case 'POPULARITY_DESC':
      return Number(m.popularity ?? 0);
    case 'SCORE_DESC':
      return Number(m.averageScore ?? 0);
    case 'TRENDING_DESC':
      return Number(m.trending ?? 0);
    case 'FAVOURITES_DESC':
      return Number(m.favourites ?? 0);
    case 'UPDATED_AT_DESC':
      return Number(m.updatedAt ?? 0);
    case 'START_DATE_DESC': {
      const d = m.startDate ?? null;
      return (
        Number(d?.year ?? 0) * 10000 + Number(d?.month ?? 0) * 100 + Number(d?.day ?? 0)
      );
    }
    default:
      return 0;
  }
}

function orderMedia(rows: AnilistMedia[], sortKey: string): void {
  const order = SEARCH_SORTS.find((s) => s.key === sortKey);
  const enumKey = order === undefined ? '' : String(order.enum[0] ?? '');
  if (enumKey === '' || enumKey === 'SEARCH_MATCH') return;
  const desc = enumKey.endsWith('_DESC');
  rows.sort((a, b) => {
    const va = mediaSortValue(a, enumKey);
    const vb = mediaSortValue(b, enumKey);
    const cmp =
      typeof va === 'string' || typeof vb === 'string'
        ? String(va).localeCompare(String(vb))
        : Number(va) - Number(vb);
    return desc ? -cmp : cmp;
  });
}

/**
 * The Search section's answer: the typed query's page, plus
 * the pages asked with the typed title's own other names.
 *
 * Measured today, this is what makes the alt spellings agree — the AoT family
 * answers differently per name (`search-synonyms.json`'s rows: 20 for
 * 'Attack on Titan', 22 for 'Shingeki no Kyojin', 12 for 'SnK', 1 for
 * '进击的巨人', 2 for 'Ataque a los Titanes'), and searching the primary
 * names reaches the same set whichever spelling was typed. The pass is one
 * request for the typed query plus at most `SEARCH_ALT_NAME_LIMIT` requests,
 * run in sequence so the network's rate limit still applies.
 *
 * A failed extra search leaves the first page rather than failing the
 * interaction; a query that matches no card's names searches nothing extra.
 */
export async function searchTitlesMerged(
  req: SearchTitlesRequest,
  deps: AnilistDeps = {}
): Promise<{ page: AnimeMetaPage; rejected: RejectedOption[] } | null> {
  const first = await searchRawPage(req, deps);
  if (first === null) return null;
  const rows: AnilistMedia[] = [...first.media];
  const ids = new Set<number>(rows.map((m) => Number(m.id)));
  const asked = String(req.query ?? '').trim();
  if (asked !== '' && rows.length > 0) {
    const typed = nameKey(asked);
    const hit = rows.find((m) =>
      nameSetOf(m).some((n) => nameKey(String(n ?? '')) === typed)
    );
    if (hit !== undefined) {
      for (const name of altNamesFor(hit, asked)) {
        const more = await searchRawPage({ ...req, query: name, page: 1 }, deps);
        if (more === null) continue;
        for (const m of more.media) {
          if (ids.has(Number(m.id))) continue;
          ids.add(Number(m.id));
          rows.push(m);
        }
      }
    }
  }
  // The provider knows nothing for some spellings (measured: 'Atak Tytanów'
  // and 'Ataque dos Titãs' answer 0 rows), and an empty page has no card to
  // take names from. The names of the title the user was looking at are then
  // the candidate, and `altNamesForShown` already insisted the typed text is
  // one of that title's names before offering any.
  if (rows.length === 0 && asked !== '') {
    for (const name of (req.altNames ?? []).slice(0, SEARCH_ALT_NAME_LIMIT)) {
      const more = await searchRawPage({ ...req, query: name, page: 1 }, deps);
      if (more === null) continue;
      for (const m of more.media) {
        if (ids.has(Number(m.id))) continue;
        ids.add(Number(m.id));
        rows.push(m);
      }
    }
  }
  // AniList matches whole words, so text still being typed ("fri")
  // finds nothing. Kitsu searches by word start and names the AniList ids;
  // those titles are then asked of AniList with the same sort and filters.
  let more = first.hasNextPage;
  if (rows.length === 0 && asked !== '' && (req.page ?? 1) === 1) {
    const media = req.media === 'MANGA' ? 'MANGA' : 'ANIME';
    const ids = await (deps.prefixIds ?? prefixAnilistIds)(asked, media);
    if (ids.length > 0) {
      const byId = await searchRawPage(
        { ...req, query: '', page: 1, filters: { ...(req.filters ?? {}), ids } },
        deps
      );
      if (byId !== null) {
        rows.push(...byId.media);
        if (String(req.sort ?? '') === '') {
          rows.sort((a, b) => ids.indexOf(Number(a.id)) - ids.indexOf(Number(b.id)));
        }
        more = false;
      }
    }
  }
  orderMedia(rows, String(req.sort ?? ''));
  return {
    page: {
      entries: rows.map(mediaToAnimeMeta).filter((e) => e.title !== ''),
      hasNextPage: more
    },
    rejected: first.rejected
  };
}

/**
 * One page of Search, with the arguments the Search section sends.
 */
export async function searchTitlesPage(
  req: SearchTitlesRequest,
  deps: AnilistDeps = {}
): Promise<{ page: AnimeMetaPage; rejected: RejectedOption[] } | null> {
  const raw = await searchRawPage(req, deps);
  if (raw === null) return null;
  return {
    page: {
      entries: raw.media.map(mediaToAnimeMeta).filter((e) => e.title !== ''),
      hasNextPage: raw.hasNextPage
    },
    rejected: raw.rejected
  };
}

/** First page only — what the matcher and "search anime data" box need. */
export async function searchAnimeMeta(
  query: string,
  deps: AnilistDeps = {}
): Promise<AnimeMeta[] | null> {
  const one = await searchAnimeMetaPage(query, 1, deps);
  return one === null ? null : one.entries;
}

/**
 * The tags the provider knows. The Search section's Tags
 * control picks from these — never from a hand-written list, because a tag
 * AniList spells differently is a different tag and `tag_in` answers nothing
 * for it (measured at 2a).
 *
 * Measured here again on 2026-11-04: 430 names, and every one of them answers
 * `rank: null`, so there is no "most used tags" to show and no order to sort
 * by — the caller gets the provider's own order and decides how to present it
 * (which is why the UI asks by name instead of showing a top-N slice).
 *
 * Returns null when the provider did not answer; an empty list is a real
 * answer.
 */
export async function getTagValues(
  deps: AnilistDeps = {}
): Promise<TagValueInfo[] | null> {
  if (tagValuesCache && Date.now() - tagValuesCache.at < TAG_VALUES_TTL_MS) {
    return tagValuesCache.values;
  }
  const r = await gql<{ MediaTagCollection?: unknown }>(TAG_VALUES_DOCUMENT, {}, deps);
  if (!r.ok) return null;
  const raw = r.data.MediaTagCollection;
  const values: TagValueInfo[] = (Array.isArray(raw) ? raw : [])
    .filter((t): t is AnilistTag => typeof t === 'object' && t !== null)
    .map((t) => ({
      name: typeof t.name === 'string' ? t.name.trim() : '',
      rank: Number.isFinite(Number(t.rank)) ? Math.floor(Number(t.rank)) : null,
      category: typeof t.category === 'string' ? t.category : 'Other',
      isAdult: t.isAdult === true
    }))
    .filter((t) => t.name !== '');
  tagValuesCache = { at: Date.now(), values };
  return values;
}

const linkCache = new Map<'ANIME' | 'MANGA', { at: number; values: LinkSourceInfo[] }>();

/**
 * the sites AniList lists as streaming (anime) or reading (manga)
 * places, for Advanced: Streaming on / Readable on. Cached for a day. Null
 * when AniList did not answer.
 */
export async function getLinkSources(
  media: 'ANIME' | 'MANGA',
  deps: AnilistDeps = {}
): Promise<LinkSourceInfo[] | null> {
  const hit = linkCache.get(media);
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return hit.values;
  const r = await gql<{ ExternalLinkSourceCollection?: unknown }>(LINK_SOURCES_DOCUMENT, { type: media }, deps);
  if (!r.ok) return null;
  const raw = Array.isArray(r.data.ExternalLinkSourceCollection) ? r.data.ExternalLinkSourceCollection : [];
  const values: LinkSourceInfo[] = (raw as Array<{ id?: unknown; site?: unknown; language?: unknown; isDisabled?: unknown }>)
    .filter((x) => x && x.isDisabled !== true && Number(x.id) > 0 && typeof x.site === 'string')
    .map((x) => ({ id: Number(x.id), site: String(x.site), language: typeof x.language === 'string' ? x.language : null }))
    .sort((a, b) => a.site.localeCompare(b.site) || String(a.language).localeCompare(String(b.language)));
  linkCache.set(media, { at: Date.now(), values });
  return values;
}

