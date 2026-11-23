/**
 * AniList document invariants.
 *
 * These assertions are the machine-readable copy of what MEASURED on
 * the live host. Two of them exist because a guess would have been wrong:
 *
 *  - `$season` must be declared as `MediaSeason`. Declaring it `String` is a
 *    live 400 ('Variable "$season" of type "String" used in position expecting
 *    type "MediaSeason"'), and `SeasonQuerySeason` — the type name that appears
 *    in some AniList documentation — does not exist on the live schema.
 *  - `Page.media` accepts NO airing-window arguments (live 400), which is why
 *    the schedule document uses `Page.airingSchedules`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_DOCUMENTS,
  DETAIL_DOCUMENTS,
  LIST_DOCUMENTS
} from './anilist-stub';
import { GENRES_DOCUMENT, SCHEDULE_DOCUMENT } from '../core/anilist/documents';

test('every document declares exactly the variables it uses', () => {
  for (const doc of ALL_DOCUMENTS) {
    const used = [...doc.query.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
    const declared = new Set(
      [...doc.query.matchAll(/\(\s*\$?([A-Za-z_][A-Za-z0-9_]*)(?::|\s*\))/g)].map((m) => m[1])
    );
    // also catch `$var: Type` inside the variable list
    for (const m of doc.query.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*):/g)) declared.add(m[1]);
    for (const name of used) {
      assert.ok(
        declared.has(name),
        `${doc.name} uses $${name} without declaring it (live AniList 400s)`
      );
    }
  }
});

test('measured variable types: MediaSeason, String, Int (not the doc names)', () => {
  const season = ALL_DOCUMENTS.find((d) => d.name === 'season')!.query;
  assert.match(season, /\$season: MediaSeason/);
  assert.doesNotMatch(season, /\$season: String/);
  assert.doesNotMatch(season, /SeasonQuerySeason/);
  assert.match(season, /\$seasonYear: Int/);
  assert.match(ALL_DOCUMENTS.find((d) => d.name === 'search')!.query, /\$search: String/);
  assert.match(ALL_DOCUMENTS.find((d) => d.name === 'genreAnime')!.query, /\$genre: String/);
  assert.match(SCHEDULE_DOCUMENT, /\$from: Int, \$to: Int/);
});

test('every list document excludes adult and asks for ANIME only', () => {
  for (const doc of LIST_DOCUMENTS) {
    if (doc.name === 'schedule') {
      // Measured: `airingSchedules` has no adult filter argument — asking with
      // `mediaOption: { isAdult: false }` is HTTP 400 `Unknown argument
      // "mediaOption"`. The query must therefore SELECT isAdult so the layer
      // can drop the row, and it must not pretend to filter (an argument AniList
      // would reject). The drop itself is asserted in anilist-normalize.test.ts.
      assert.match(doc.query, /\bisAdult\b/, doc.name);
      assert.ok(
        !/isAdult: false|mediaOption/.test(doc.query),
        'schedule cannot filter adult at the provider'
      );
      continue;
    }
    assert.match(doc.query, /type: ANIME/, doc.name);
    assert.match(doc.query, /isAdult: false/, doc.name);
  }
});

test('paging documents send page/perPage and read hasNextPage only', () => {
  for (const doc of LIST_DOCUMENTS) {
    assert.match(doc.query, /Page\(page: \$page, perPage: \$perPage\)/, doc.name);
    assert.match(doc.query, /pageInfo \{ hasNextPage \}/, doc.name);
    assert.doesNotMatch(doc.query, /totalCount/, `${doc.name} must not trust totals`);
    assert.doesNotMatch(doc.query, /lastPage/, `${doc.name} must not trust totals`);
  }
});

test('list documents ask for every card field', () => {
  const required = [
    'title { romaji english native }',
    'coverImage {',
    'format',
    'status',
    'episodes',
    'averageScore',
    'season',
    'seasonYear',
    'nextAiringEpisode { airingAt timeUntilAiring episode }'
  ];
  for (const doc of LIST_DOCUMENTS) {
    for (const field of required) {
      assert.ok(doc.query.includes(field), `${doc.name} is missing ${field}`);
    }
  }
});

test('the single-title documents carry the fields the panes need', () => {
  const detail = ALL_DOCUMENTS.find((d) => d.name === 'detail')!.query;
  for (const field of ['description', 'synonyms', 'studios', 'trailer', 'genres', 'bannerImage'])
    assert.ok(detail.includes(field), `detail is missing ${field}`);
  for (const doc of DETAIL_DOCUMENTS) {
    assert.match(doc.byId, /Media\(id: \$id, type: ANIME\)/, doc.name);
    assert.match(doc.byIdMal, /Media\(idMal: \$idMal, type: ANIME\)/, `${doc.name} by MAL id`);
    assert.match(doc.byId, /\$id: Int/, doc.name);
    assert.match(doc.byIdMal, /\$idMal: Int/, `${doc.name} by MAL id`);
  }
});

test('a single-media document never asks with both ids', () => {
  // Measured: `Media(id: $id, idMal: $idMal)` with a null variable 404s for
  // BOTH ids, so the app may not combine them into one document.
  for (const doc of ALL_DOCUMENTS) {
    assert.doesNotMatch(doc.query, /Media\([^)]*id:[^)]*idMal:/, doc.name);
    assert.doesNotMatch(doc.query, /Media\([^)]*idMal:[^)]*id:/, doc.name);
  }
});

test('relations and recommendations ask for node type + relation label', () => {
  const relations = ALL_DOCUMENTS.find((d) => d.name === 'relations')!.query;
  assert.match(relations, /relationType/);
  assert.match(relations, /node \{/);
  const recs = ALL_DOCUMENTS.find((d) => d.name === 'recommendations')!.query;
  assert.match(recs, /mediaRecommendation \{/);
  assert.match(recs, /rating/);
});

test('genres come from GenreCollection with no variables', () => {
  assert.equal(GENRES_DOCUMENT, 'query { GenreCollection }');
});

test('no document sends a mutation or an introspection query', () => {
  for (const doc of ALL_DOCUMENTS) {
    assert.doesNotMatch(doc.query, /^\s*mutation/m, doc.name);
    assert.doesNotMatch(doc.query, /__schema|__type/, doc.name);
  }
});
