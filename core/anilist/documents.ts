/**
 * AniList GraphQL documents.
 *
 * Every query here was run against the live host first (see the fixtures in
 * `tests/fixtures/anilist/`); arguments and enum names are only used where the
 * API accepted them. Rules the app follows:
 *
 * - POST only (GET on this host answers 404 "Use POST request…").
 * - `isAdult: false` on every LIST query. Anonymous AniList already excludes
 *   adult media, and the filter is provably honoured (`isAdult: true` returns
 *   50/50 adult entries), so the predicate is kept as a deliberate choice
 *   rather than a hope.
 * - Pagination uses `pageInfo.hasNextPage` only. `totalCount` / `lastPage`
 *   exist on AniList but the app never reads them, so a list stays correct if
 *   the provider changes its totals.
 * - `Page.media` accepts no airing-window arguments (measured 400), so the
 *   weekly schedule comes from `Page.airingSchedules(airingAt_*)`.
 */

/** Card fields shared by every list-ish response. */
const CARD = `
  id
  idMal
  isAdult
  type
  title { romaji english native }
  coverImage { extraLarge large medium }
  format
  status
  episodes
  duration
  season
  seasonYear
  averageScore
  popularity
  genres
  nextAiringEpisode { airingAt timeUntilAiring episode }
`;

const PAGE_INFO = 'pageInfo { hasNextPage }';

/**
 * One-page media list wrapper. A document may only use variables it declares:
 * AniList answers 400 "Variable "$x" is not defined" (measured), which is why
 * the extra declarations are explicit here — and why
 * `tests/anilist-documents.test.ts` asserts the invariant over every export.
 */
function page(document: string, declarations = ''): string {
  return `query ($page: Int, $perPage: Int${declarations}) {
  Page(page: $page, perPage: $perPage) {
    ${PAGE_INFO}
    ${document}
  }
}`;
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

/**
 * Cross-reference search (the Discover "search anime data" box).
 * `search:` is a String argument (measured 200 with `$search: String`).
 */
export const SEARCH_DOCUMENT = page(
  `media(type: ANIME, search: $search, sort: SEARCH_MATCH, isAdult: false) { ${CARD} }`,
  ', $search: String'
);

/**
 * The Search section's grid. Everything the Search controls
 * can ask for is declared here, and the arguments and enum names are only the
 * ones measured against the live API: `sort`
 * is a LIST argument, `seasonYear` is an Int with no range form, `year` does
 * not exist, and the format/status enums are `MediaFormat`/`MediaStatus`
 * (`AnimeFormat` is a 400).
 *
 * The card adds `synonyms` — an alt-title match must be findable on the card,
 * and 2f's second search needs it. `synonyms` is a field of `Media`, not of
 * `title` (measured: 'Cannot query field "synonyms" on type MediaTitle'), and
 * it is +3.5 KB per page. `tags` is deliberately NOT on the card: it is +21.7
 * KB per page and the tag values come from `TAG_VALUES_DOCUMENT` instead, so
 * the chips stay the provider's own words without paying for every tag.
 */
export const SEARCH_CARD = `${CARD}
  synonyms
`;

/**
 * The fields the seven sorts order by. The alt-title pass
 * merges pages asked with different names into one grid, and "the requested
 * sort orders the union" is only true if the order can be recomputed
 * locally — so the merged rows carry the keys the sorts use. `startDate` is a
 * FuzzyDate and must have a sub selection (measured 400 'Field "startDate"
 * of type "FuzzyDate" must have a sub selection'), so the year/month/day are
 * asked as its parts, not as one value.
 *
 * Measured today against the live host (
 * printed per request): the card with `synonyms` is 22,843 B for a page of
 * 24 (20 rows) for "attack on titan", and with these five fields it is
 * 24,445 B — +1,602 B per page. The Search section is one page per
 * interaction, so this is what the fixtures cost.
 */
export const SEARCH_SORT_KEYS = 'trending favourites updatedAt startDate { year month day }';

export const SEARCH_FILTERED_DOCUMENT = page(
  `media(type: ANIME, isAdult: false, search: $search, sort: $sort, genre_in: $genre_in, ` +
    'genre_not_in: $genre_not_in, tag_in: $tag_in, season: $season, seasonYear: $seasonYear, ' +
    // the dub list (idMal) and AniList's advanced filters
    'idMal_in: $idMal_in, idMal_not_in: $idMal_not_in, episodes_greater: $episodes_greater, ' +
    'episodes_lesser: $episodes_lesser, duration_greater: $duration_greater, duration_lesser: $duration_lesser, ' +
    'id_in: $id_in, countryOfOrigin: $countryOfOrigin, licensedById_in: $licensedById_in, source_in: $source_in, startDate_greater: $startDate_greater, startDate_lesser: $startDate_lesser, isLicensed: $isLicensed, minimumTagRank: $minimumTagRank, ' +
    `format_in: $format_in, status_in: $status_in) { ${SEARCH_CARD} ${SEARCH_SORT_KEYS} }`,
  ', $search: String, $sort: [MediaSort!], $genre_in: [String!], $genre_not_in: [String!], ' +
    '$tag_in: [String!], $season: MediaSeason, $seasonYear: Int, $format_in: [MediaFormat!], ' +
    '$idMal_in: [Int], $idMal_not_in: [Int], $episodes_greater: Int, $episodes_lesser: Int, ' +
    '$duration_greater: Int, $duration_lesser: Int, $id_in: [Int], $countryOfOrigin: CountryCode, $licensedById_in: [Int], $source_in: [MediaSource], $startDate_greater: FuzzyDateInt, $startDate_lesser: FuzzyDateInt, $isLicensed: Boolean, $minimumTagRank: Int, ' +
    '$status_in: [MediaStatus!]'
);

/**
 * the same search for manga. No season (manga do not air); the year is
 * a start-date range; `countryOfOrigin` tells manga, manhwa and manhua apart.
 */
export const MANGA_SEARCH_FILTERED_DOCUMENT = page(
  `media(type: MANGA, isAdult: false, search: $search, sort: $sort, genre_in: $genre_in, ` +
    'genre_not_in: $genre_not_in, tag_in: $tag_in, ' +
    // AniList's advanced filters
    'chapters_greater: $chapters_greater, chapters_lesser: $chapters_lesser, ' +
    'volumes_greater: $volumes_greater, volumes_lesser: $volumes_lesser, ' +
    'id_in: $id_in, countryOfOrigin: $countryOfOrigin, licensedById_in: $licensedById_in, source_in: $source_in, startDate_greater: $startDate_greater, startDate_lesser: $startDate_lesser, isLicensed: $isLicensed, minimumTagRank: $minimumTagRank, ' +
    `format_in: $format_in, status_in: $status_in) { ${SEARCH_CARD} ${SEARCH_SORT_KEYS} countryOfOrigin chapters }`,
  ', $search: String, $sort: [MediaSort!], $genre_in: [String!], $genre_not_in: [String!], ' +
    '$tag_in: [String!], $chapters_greater: Int, $chapters_lesser: Int, $volumes_greater: Int, ' +
    '$volumes_lesser: Int, $id_in: [Int], $countryOfOrigin: CountryCode, $licensedById_in: [Int], $source_in: [MediaSource], $startDate_greater: FuzzyDateInt, $startDate_lesser: FuzzyDateInt, $isLicensed: Boolean, $minimumTagRank: Int, ' +
    '$format_in: [MediaFormat!], $status_in: [MediaStatus!]'
);

/**
 * the manga twin of any `type: ANIME` document (lists, one title).
 * The documents are otherwise identical, so the switch is the one argument.
 */
export function forMedia(doc: string, media: 'ANIME' | 'MANGA' = 'ANIME'): string {
  return media === 'MANGA' ? doc.replace(/type: ANIME/g, 'type: MANGA') : doc;
}

/**
 * The provider's own tag names (measured: a ranked list of 430). The Tags
 * filter's chips are built from this, never typed by hand — a tag the provider
 * spells differently is a different tag, and `tag_in` answers nothing for it.
 */
export const TAG_VALUES_DOCUMENT = 'query { MediaTagCollection { name rank category isAdult } }';

/** the streaming / reading sites AniList knows (Advanced: Streaming on / Readable on). */
export const LINK_SOURCES_DOCUMENT =
  'query ($type: ExternalLinkMediaType) { ExternalLinkSourceCollection(mediaType: $type, type: STREAMING) { id site language isDisabled } }';

// ---------------------------------------------------------------------------
// discover lists
// ---------------------------------------------------------------------------

/**
 * One season. `season:` is NOT a String on this API: a String variable answers
 * 400 'Variable "$season" of type "String" used in position expecting type
 * "MediaSeason"', and `SeasonQuerySeason` (the name in some AniList docs) does
 * not exist. The type is `MediaSeason`; the value sent is the enum name.
 */
export const SEASON_DOCUMENT = page(
  `media(type: ANIME, season: $season, seasonYear: $seasonYear, sort: POPULARITY_DESC, isAdult: false) { ${CARD} }`,
  ', $season: MediaSeason, $seasonYear: Int'
);

export const TOP_DOCUMENTS: Record<'popular' | 'airing' | 'upcoming' | 'trending', string> = {
  popular: page(`media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) { ${CARD} }`),
  // "right now" (the manga feed's AniList row asks for this one)
  trending: page(`media(type: ANIME, sort: TRENDING_DESC, isAdult: false) { ${CARD} }`),
  airing: page(
    `media(type: ANIME, status: RELEASING, sort: POPULARITY_DESC, isAdult: false) { ${CARD} }`
  ),
  upcoming: page(
    `media(type: ANIME, status: NOT_YET_RELEASED, sort: POPULARITY_DESC, isAdult: false) { ${CARD} }`
  )
};

/** Genre identity on AniList is the name (`genre:` is a String, measured 200). */
export const GENRE_DOCUMENT = page(
  `media(type: ANIME, genre: $genre, sort: POPULARITY_DESC, isAdult: false) { ${CARD} }`,
  ', $genre: String'
);

/**
 * Weekly airing schedule: the seven-day window is passed as epoch seconds so
 * one request answers "this week" in the caller's clock. `sort: TIME` gives a
 * chronological stream; the day-of-week bucketing happens locally.
 */
export const SCHEDULE_DOCUMENT = `query ($page: Int, $perPage: Int, $from: Int, $to: Int) {
  Page(page: $page, perPage: $perPage) {
    ${PAGE_INFO}
    airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      airingAt
      timeUntilAiring
      episode
      media { ${CARD} }
    }
  }
}`;

/** Genre names. AniList has no numeric genre ids and no per-genre totals. */
export const GENRES_DOCUMENT = 'query { GenreCollection }';

// ---------------------------------------------------------------------------
// one media
// ---------------------------------------------------------------------------

/**
 * Every single-media document exists in two lookups: by AniList id and by MAL
 * id. Library rows carry MAL ids (until migration 23 adds AniList ids), so the
 * idMal variant is what the Details pane actually uses today.
 *
 * Measured: `Media(id: $id, idMal: $idMal)` with one of the two variables null
 * answers 404 for BOTH lookups — a null argument is an explicit filter on this
 * API, not an ignored one. So the two ids need separate documents, and no
 * caller may ever send both.
 */
function byId(name: string, selection: string): string {
  return `query ($id: Int) {
  Media(id: $id, type: ANIME) {
${selection}
  }
}`;
}

function byIdMal(name: string, selection: string): string {
  return `query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME) {
${selection}
  }
}`;
}

const RELATION_SELECT = `    id
    idMal
    relations {
      edges {
        relationType
        node {
          id
          idMal
          type
          title { romaji english native }
          synonyms
          coverImage { extraLarge large }
          format
          status
          episodes
          season
          seasonYear
          averageScore
          isAdult
        }
      }
    }`;

const RECOMMENDATION_SELECT = `    id
    idMal
    recommendations(perPage: 8, sort: RATING_DESC) {
      nodes {
        rating
        mediaRecommendation {
          id
          idMal
          type
          title { romaji english native }
          coverImage { extraLarge large }
          format
          status
          episodes
          season
          seasonYear
          averageScore
          isAdult
        }
      }
    }`;

const TRAILER_SELECT = `    id
    idMal
    trailer { id site thumbnail }`;

export const RELATIONS_DOCUMENT = byId('relations', RELATION_SELECT);
export const RELATIONS_BY_MAL_DOCUMENT = byIdMal('relations', RELATION_SELECT);
export const RECOMMENDATIONS_DOCUMENT = byId('recommendations', RECOMMENDATION_SELECT);
export const RECOMMENDATIONS_BY_MAL_DOCUMENT = byIdMal(
  'recommendations',
  RECOMMENDATION_SELECT
);
export const TRAILER_DOCUMENT = byId('trailer', TRAILER_SELECT);
export const TRAILER_BY_MAL_DOCUMENT = byIdMal('trailer', TRAILER_SELECT);

/** The random-pick lookup (light field set; a miss is an HTTP 404). */
const MEDIA_BY_ID_SELECT = `    id
    idMal
    isAdult
    title { romaji english native }
    coverImage { extraLarge large }
    format
    status
    episodes
    season
    seasonYear
    averageScore
    popularity
    genres`;

export const MEDIA_BY_ID_DOCUMENT = byId('mediaById', MEDIA_BY_ID_SELECT);

/** Full detail: the card fields plus everything the Details pane shows. */
const DETAIL_SELECT = `
    id
    idMal
    isAdult
    type
    title { romaji english native }
    coverImage { extraLarge large medium color }
    bannerImage
    format
    status
    episodes
    duration
    season
    seasonYear
    averageScore
    meanScore
    popularity
    genres
    synonyms
    description
    nextAiringEpisode { airingAt timeUntilAiring episode }
    trailer { id site thumbnail }
    studios {
      edges { isMain node { id name } }
      nodes { id name }
    }
    relations {
      edges {
        relationType
        node {
          id
          idMal
          type
          title { romaji english native }
          coverImage { extraLarge large }
          format
          status
          episodes
          season
          seasonYear
          averageScore
          isAdult
        }
      }
    }
    recommendations(perPage: 8, sort: RATING_DESC) {
      nodes {
        rating
        mediaRecommendation {
          id
          idMal
          type
          title { romaji english native }
          coverImage { extraLarge large }
          format
          status
          episodes
          season
          seasonYear
          averageScore
          isAdult
        }
      }
    }`;

/** Full detail, looked up by AniList id or by MAL id. */
/** manga detail adds chapters, volumes, origin and the story/art staff. */
const MANGA_DETAIL_SELECT =
  DETAIL_SELECT +
  `
    chapters
    volumes
    countryOfOrigin
    staff(perPage: 8, sort: RELEVANCE) { edges { role node { name { full } } } }`;
export const MANGA_DETAIL_DOCUMENT = byId('detail', MANGA_DETAIL_SELECT).replace(/type: ANIME/g, 'type: MANGA');
export const DETAIL_DOCUMENT = byId('detail', DETAIL_SELECT);
export const DETAIL_BY_MAL_DOCUMENT = byIdMal('detail', DETAIL_SELECT);
