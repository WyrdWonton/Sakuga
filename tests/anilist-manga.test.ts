/** AniList asked about manga - search filters, documents, detail fields. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchVariables } from '../shared/search-surface';
import { MANGA_SEARCH_FILTERED_DOCUMENT, MANGA_DETAIL_DOCUMENT, TOP_DOCUMENTS, forMedia } from '../core/anilist/documents';
import { mediaToAnimeMeta } from '../core/anilist/normalize';

test('manga search: start-year range, country, manga formats and statuses; no season', () => {
  const v = searchVariables(
    { year: 2020, country: 'KR', formats: ['MANGA'], status: ['HIATUS'], season: 'WINTER' },
    'popularity',
    1,
    24,
    'MANGA'
  );
  assert.equal(v.variables.startDate_greater, 20200000);
  assert.equal(v.variables.startDate_lesser, 20210000);
  assert.equal(v.variables.countryOfOrigin, 'KR');
  assert.deepEqual(v.variables.format_in, ['MANGA']);
  assert.deepEqual(v.variables.status_in, ['HIATUS']);
  assert.equal(v.variables.seasonYear, undefined);
  assert.equal(v.variables.season, undefined);
  assert.ok(v.rejected.some((r) => r.control === 'season'));
});

test('anime keeps seasonYear; it can ask the country (Advanced)', () => {
  const v = searchVariables({ year: 2020, country: 'KR', formats: ['TV'] }, 'popularity', 1, 24);
  assert.equal(v.variables.seasonYear, 2020);
  assert.equal(v.variables.countryOfOrigin, 'KR');
  assert.ok(!v.rejected.some((r) => r.control === 'country'));
});

test('manga documents ask type MANGA with the manga arguments', () => {
  assert.match(MANGA_SEARCH_FILTERED_DOCUMENT, /type: MANGA/);
  assert.match(MANGA_SEARCH_FILTERED_DOCUMENT, /countryOfOrigin: \$countryOfOrigin/);
  assert.ok(!/seasonYear: \$seasonYear/.test(MANGA_SEARCH_FILTERED_DOCUMENT), 'no season-year argument');
  assert.match(forMedia(TOP_DOCUMENTS.popular, 'MANGA'), /type: MANGA/);
  assert.match(forMedia(TOP_DOCUMENTS.popular), /type: ANIME/);
  assert.match(MANGA_DETAIL_DOCUMENT, /chapters[\s\S]*volumes[\s\S]*countryOfOrigin[\s\S]*staff/);
});

test('a manga detail becomes meta with chapters, volumes, country and authors', () => {
  const m = mediaToAnimeMeta({
    id: 30013,
    type: 'MANGA',
    format: 'MANGA',
    title: { romaji: 'One Piece', english: 'One Piece' },
    chapters: null,
    volumes: 110,
    countryOfOrigin: 'JP',
    staff: { edges: [{ role: 'Story & Art', node: { name: { full: 'Eiichiro Oda' } } }, { role: 'Editor', node: { name: { full: 'X' } } }] }
  } as never);
  assert.equal(m.media, 'manga');
  assert.equal(m.volumes, 110);
  assert.equal(m.country, 'JP');
  assert.deepEqual(m.authors, ['Eiichiro Oda']);
  assert.equal(m.mediaType, 'manga');
});
