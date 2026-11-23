/**
 * The Browse grid's feed: one page of TITLES, from AniList.
 *
 * Browse shows AniList results, not a list of sources (by design): a row is
 * a title, and "where you can watch it" is a question the title page answers
 * when the row is opened. The old per-source result rows and the "N sources have
 * this title" match rows are gone with this feed taking their place — a title
 * this feed returns has no verified source row yet, so a count over it would be
 * a guess about rows the verification rules never accepted.
 *
 * Only the search call is here: one AniList request per page, so the grid costs
 * what the app already asked of the Discover search box (`shared/ipc.ts` says
 * the budget is the existing `RateLimiter(2, 20)` of AniList's 30/min).
 * Filters and the seven sorts arrive with the Search section, which is
 * where their arguments were probed; inventing an argument name here would be
 * unmeasured.
 */
import { searchTitlesMerged } from './search';
import type { AnilistDeps } from './client';
import {
  SEARCH_DEFAULT_SORT,
  type SearchFilterInput,
  type SearchSortKey
} from '../../shared/search-surface';
import type { AnimeMeta } from '../../shared/mal';
import {
  BrowseTitlesOpts,
  BrowseTitlesResult
} from '../../shared/ipc';

/**
 * One page of AniList titles for a query, or `{ error }` when AniList did not
 * answer. Nothing here is filtered by the sources: a title that exists is shown,
 * and the title page states what the sources say about it (including "no source
 * has this title").
 *
 * The Search section's grid is the MERGED search: a title
 * asked by one of its other names must find the same copies whatever the name
 * was, and 2f measured that the provider alone answers differently per
 * spelling. The typed query's page and the title's own other names are one
 * interaction here, so this is where that stays one call.
 */
export async function browseTitles(
  opts: BrowseTitlesOpts,
  deps: AnilistDeps = {}
): Promise<BrowseTitlesResult> {
  // the Search grid is a person waiting: it takes the next free slot
  deps = { priority: 'user', ...deps };
  const query = String(opts.query ?? '').trim();
  const filters = opts.filters as SearchFilterInput | null;
  const asked =
    (filters?.genres?.length ?? 0) +
      (filters?.genresNot?.length ?? 0) +
      (filters?.tags?.length ?? 0) +
      (filters?.formats?.length ?? 0) +
      (filters?.status?.length ?? 0) +
      (filters?.year ? 1 : 0) +
      (filters?.season ? 1 : 0) +
      (filters?.country ? 1 : 0) +
      // dub and the advanced filters
      (filters?.dub ? 1 : 0) +
      (filters?.licensedBy?.length ?? 0) +
      (filters?.source?.length ?? 0) +
      (filters?.yearRange ? 1 : 0) +
      (filters?.countRange ? 1 : 0) +
      (filters?.sizeRange ? 1 : 0) +
      (filters?.doujin ? 1 : 0);
  const media = opts.media === 'MANGA' ? 'MANGA' : 'ANIME';
  const sort = String(opts.sort ?? '');
  const altNames = Array.isArray(opts.altNames)
    ? opts.altNames.map((n) => String(n ?? ''))
    : [];
  if (query === '' && asked === 0 && sort === '') {
    // The idle Browse feed is the Latest rows and Continue Watching, which are
    // per-source feeds and are not this call's to answer. The Search section
    // asks for a sort (its default is the top anime), so it never lands here.
    return {
      entries: [],
      hasNextPage: false,
      error: 'Nothing was asked for.',
      rejected: []
    };
  }
  const page =
    Number.isInteger(opts.page) && Number(opts.page) > 0 ? Number(opts.page) : 1;
  // A typed search keeps the provider's relevance until the section's sort
  // control says otherwise; the idle grid — no query — is what the request
  // asks for: every top title. Neither is a guess about an argument name:
  // both enums come from the surface 2a measured.
  const key: SearchSortKey | string | null =
    sort === '' ? (query === '' ? SEARCH_DEFAULT_SORT : null) : sort;
  const got = await searchTitlesMerged(
    { query, page, sort: key, filters, altNames, media },
    // The Search section always asks for something; an empty query with the
    // sort on means "all anime", which is the section's default state.
    deps
  );
  if (!got) {
    return {
      entries: [],
      hasNextPage: false,
      error: 'Anime data is unavailable right now.',
      rejected: []
    };
  }
  return {
    entries: got.page.entries,
    hasNextPage: got.page.hasNextPage,
    error: null,
    rejected: got.rejected
  };
}
