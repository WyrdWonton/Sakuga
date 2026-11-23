/**
 * The Search section's surface. What is under test is the
 * module the UI is forced to use: options → provider variables, with the
 * verified names (measured against the live API).
 *
 * The controls this test states, and why each is a control:
 *  - an option that is OFF puts nothing in the variables map. The test fails
 *    if an off control ever produces `null` or `[]` — both were measured to
 *    change the provider's answer (zero rows, or HTTP 500), so "off" cannot be
 *    a value.
 *  - an unverified enum value cannot reach the network: it is reported instead.
 *    The control runs the same option through the verified spelling and requires
 *    the map to change, so the test is not just checking a name.
 *  - the variables produced are only ever ones the shipped document declares
 *    (the document is parsed here, not re-typed).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SEARCH_FILTERED_DOCUMENT } from '../core/anilist/documents';
import {
  SEARCH_FORMATS,
  SEARCH_SEASONS,
  SEARCH_SORTS,
  SEARCH_STATUSES,
  SEARCH_DEFAULT_SORT,
  searchVariables
} from '../shared/search-surface';

function varsFor(
  filters: Record<string, unknown>,
  sort: string | null
): { variables: Record<string, unknown>; rejected: unknown[] } {
  return searchVariables(filters, sort, 1, 24);
}

function onlyVariables(
  got: Record<string, unknown>
): string[] {
  return Object.keys(got).filter((k) => k !== 'page' && k !== 'perPage');
}

test('the seven sorts are the verified enums, and there is no date-added sort', () => {
  assert.equal(
    SEARCH_SORTS.length,
    7,
    'the request names seven sorts; a control the provider cannot answer is not offered'
  );
  const byKey = new Map(SEARCH_SORTS.map((s) => [s.key, s.enum[0]]));
  const measured = {
    title: 'TITLE_ROMAJI',
    popularity: 'POPULARITY_DESC',
    'weighted-score': 'SCORE_DESC',
    trending: 'TRENDING_DESC',
    favorites: 'FAVOURITES_DESC',
    'recently-updated': 'UPDATED_AT_DESC',
    'release-date': 'START_DATE_DESC'
  };
  for (const [key, enumName] of Object.entries(measured)) {
    assert.equal(byKey.get(key), enumName, `${key} maps to the name 2a measured`);
  }
  assert.equal(SEARCH_DEFAULT_SORT, 'popularity', 'the section opens on the top anime');

  // The control: a name the provider does not have is not a sort. `MediaSort`
  // was read out of the schema (37 values) and has no ADDED_AT/USER_ADD_COUNT
  // member; the app offers "Recently updated" instead of a label it cannot ask.
  const unverified = searchVariables({}, 'date-added', 1, 24);
  assert.ok(
    unverified.rejected.some(
      (r) => (r.control === 'sort' && r.value === 'date-added')
    ),
    'an unverified sort key is reported, not sent'
  );
  assert.equal(
    onlyVariables(unverified.variables).includes('sort'),
    false,
    'and it never reaches the variables the document receives'
  );
});

test('an off control puts nothing in the variables (the empty-list control)', () => {
  const off = varsFor({ genres: [], status: [], year: null }, null);
  const keys = onlyVariables(off.variables);
  assert.deepEqual(keys, [], 'nothing was asked for');
  // The control: had "off" been written as a value, the provider's answer would
  // change (measured: [] → zero rows, null → HTTP 500). This is why the test
  // would fail if the module learned to write an empty list or a null.
  const written = searchVariables({ genres: [], status: [] }, 'popularity', 1, 24);
  assert.deepEqual(
    written.variables,
    { page: 1, perPage: 24, sort: ['POPULARITY_DESC'] },
    'an empty genre or status list writes no argument at all'
  );
  assert.notEqual(
    JSON.stringify(written.variables.genre_in),
    '[]',
    'and specifically not an empty list — that asks for nothing matching'
  );
});

test('every on control maps onto the argument 2a measured', () => {
  const got = searchVariables(
    {
      genres: ['Action', 'Mecha'],
      genresNot: ['Romance'],
      tags: ['Kaiju'],
      year: 2013,
      season: 'SPRING',
      formats: ['TV'],
      status: ['FINISHED']
    },
    'release-date',
    2,
    24
  );
  assert.deepEqual(
    got.variables,
    {
      page: 2,
      perPage: 24,
      sort: ['START_DATE_DESC'],
      genre_in: ['Action', 'Mecha'],
      genre_not_in: ['Romance'],
      tag_in: ['Kaiju'],
      seasonYear: 2013,
      season: 'SPRING',
      format_in: ['TV'],
      status_in: ['FINISHED']
    },
    'the variables are exactly the arguments of 2a table, as lists where the API asks for lists'
  );
  assert.deepEqual(got.rejected, [], 'nothing here was refused');

  // The measured request/response pair stays in step with the code: the
  // fixture 2a wrote is reproduced by the same options, so a change to either
  // one shows up here.
  const fixturePath = path.join(
    __dirname,
    'fixtures',
    'anilist',
    'search-filtered.json'
  );
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
    document: string;
    variables: Record<string, unknown>;
  };
  const rebuilt = searchVariables(
    {
      genres: ['Action'],
      season: 'SPRING',
      year: 2013,
      formats: ['TV'],
      status: ['FINISHED']
    },
    'popularity',
    1,
    6
  );
  // The query is the caller's to add (an empty query means "all anime"); this
  // fixture's request had one.
  const withQuery = { ...rebuilt.variables, search: 'attack on titan' };
  assert.deepEqual(withQuery, fixture.variables,
    'the same options build the request that answered with the fixture rows'
  );
  assert.equal(
    SEARCH_FILTERED_DOCUMENT.includes('$status_in: [MediaStatus!]'),
    true,
    'the shipped document declares the list arguments as the API types them'
  );
  assert.equal(
    SEARCH_FILTERED_DOCUMENT.includes('$sort: [MediaSort!]'),
    true,
    'and the sort as a list, like the API asks'
  );
});

test('an unverified enum value is reported and cannot reach the network', () => {
  const got = searchVariables(
    {
      formats: ['TV', 'ANIME'],
      status: ['ONGOING'],
      season: 'Q1'
    },
    null,
    1,
    24
  );
  const refused = (control: string, value: string) =>
    got.rejected.some((r) => r.control === control && r.value === value);
  assert.ok(refused('format', 'ANIME'), 'a type that is not MediaFormat is refused');
  assert.ok(refused('status', 'ONGOING'), 'a status the provider does not have is refused');
  assert.ok(refused('season', 'Q1'), 'a season spelled by hand is refused');
  assert.equal(
    onlyVariables(got.variables).includes('season'),
    false,
    'and none of them is sent'
  );

  // The control: the SAME options in the provider's spelling are accepted, so
  // the test is about the spelling and not about a key it never sets.
  const good = searchVariables(
    {
      formats: ['TV'],
      status: ['FINISHED'],
      season: 'SPRING'
    },
    null,
    1,
    24
  );
  assert.deepEqual(
    good.variables,
    {
      page: 1,
      perPage: 24,
      format_in: ['TV'],
      status_in: ['FINISHED'],
      season: 'SPRING'
    },
    'the verified spellings do reach the variables'
  );
  assert.deepEqual(good.rejected, [], 'and nothing is refused about them');
});

test(
  'the variables produced are only ever ones the shipped document declares',
  () => {
    const declared =
      SEARCH_FILTERED_DOCUMENT.match(/\$[a-zA-Z_]+:\s*[^,)]+/g) ?? [];
    const names = declared.map((d) => d.split(':')[0].replace('$', ''));
    const chipValues = (list: Array<{ value: string }>) => list.map((o) => o.value);
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        {
          genres: ['Action'],
          genresNot: ['Romance'],
          tags: ['Kaiju'],
          year: 2013,
          season: 'SPRING',
          formats: ['TV'],
          status: ['FINISHED']
        },
        'popularity'
      ],
      [{ genresNot: ['Romance'] }, 'title'],
      [{ tags: ['Kaiju'] }, null]
    ];
    for (const [filters, sort] of cases) {
      const got = searchVariables(filters, sort, 1, 24);
      for (const key of onlyVariables(got.variables)) {
        assert.ok(names.includes(key), `${key} is not declared by the document`);
      }
    }
    assert.ok(
      SEARCH_FILTERED_DOCUMENT.includes('$sort: [MediaSort!]'),
      'the sort argument is declared as a list, which is what the API asks'
    );
    assert.ok(
      chipValues(SEARCH_SEASONS).length === 4 &&
        chipValues(SEARCH_STATUSES).length === 5 &&
        chipValues(SEARCH_FORMATS).length === 7,
      'the chips are the provider\'s own values (4 seasons, 5 statuses, the ' +
        'playable formats), never a longer invented list'
    );
    assert.equal(
      SEARCH_FILTERED_DOCUMENT.includes('$year:'),
      false,
      'there is no year-range argument on this API (measured 400), so none is ' +
        'declared and no control can ask for one'
    );
  }
);
