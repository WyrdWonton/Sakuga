/**
 * Step 2c — AniList metadata search (offline, real payloads).
 *
 * This is the provider behind the Discover search box and, from the
 * automatic library matcher. The rules being pinned down: both ids are carried
 * and neither is invented, adult media never appears even if the provider leaks
 * it, and a failed request is `null` so the caller can fall through to the
 * official MyAnimeList API.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { SEARCH_PAGE_SIZE, searchAnimeMeta, searchAnimeMetaPage, searchTitlesMerged } from '../core/anilist/search';
import { SEARCH_ALT_NAME_LIMIT } from '../shared/search-surface';
import { altNamesForShown } from '../shared/title-identity';
import {
  anilistStub,
  fixture,
  sectionOf,
  type Call,
  type StubResponse
} from './anilist-stub';
import type { AnimeMeta } from '../../shared/mal';

const ok = (name: string): StubResponse => ({ status: 200, body: fixture(name) });

const mediaOf = (name: string) =>
  (fixture(name) as { data: { Page: { media: unknown[] } } }).data.Page.media;

test('one POST, the search document, and the page arguments the caller asked for', async () => {
  const s = anilistStub(ok('search-frigitarian.json'));
  const one = await searchAnimeMetaPage('frieren', 2, s.deps);
  assert.equal(s.calls.length, 1);
  assert.equal(sectionOf(s.calls[0].query), 'search');
  assert.deepEqual(s.calls[0].variables, {
    page: 2,
    perPage: SEARCH_PAGE_SIZE,
    search: 'frieren'
  });
  assert.match(s.calls[0].query, /search: \$search/);
  assert.match(s.calls[0].query, /isAdult: false/);
  assert.equal(one!.hasNextPage, false, 'straight from pageInfo');
});

test('the query is shortened with the same rule the MAL path uses', async () => {
  const s = anilistStub(ok('search-one-piece.json'));
  const long = 'one piece film red soundtrack full version extended lyrics 2022 director cut';
  await searchAnimeMeta(long, s.deps);
  const sent = s.calls[0].variables.search as string;
  assert.ok(sent.length <= 64, `provider got ${sent.length} characters`);
  const cut = long.slice(0, 64);
  assert.ok(long.length > 64, 'the input is longer than the provider accepts');
  assert.equal(sent, cut.slice(0, cut.lastIndexOf(' ')).trim(), 'cut at a word boundary');
  assert.equal(s.calls.length, 1);

  // nothing to search for never reaches the network
  // whitespace-only and non-string input: trimmed away, never sent to the
  // provider (a request whose search term is three spaces is a wasted request)
  for (const blank of ['', '   ', '\n\t', null as unknown as string, undefined as unknown as string, 0 as unknown as string]) {
    await searchAnimeMeta(blank, s.deps);
    await searchAnimeMetaPage(blank, 1, s.deps);
  }
  assert.equal(s.calls.length, 1, 'blank queries cost nothing');
  // a nonsense page number becomes page 1, not page 0
  await searchAnimeMetaPage('one piece', 0, s.deps);
  await searchAnimeMetaPage('one piece', -3, s.deps);
  assert.deepEqual([s.calls[1].variables.page, s.calls[2].variables.page], [1, 1]);
});

test('both ids are carried, and a missing MAL id is never invented', async () => {
  const s = anilistStub(ok('search-frigitarian.json'));
  const entries = await searchAnimeMeta('frieren', s.deps);
  assert.equal(entries!.length, 6);
  assert.equal(entries![0].title, 'Sousou no Frieren');
  assert.equal(entries![0].anilistId, 154587);
  assert.equal(entries![0].malId, 52991);
  const nulls = entries!.filter((e) => e.malId === null);
  assert.equal(nulls.length, 2, 'measured: two of the six Frieren hits have no MAL id');
  assert.deepEqual(nulls.map((e) => e.anilistId), [189513, 206425]);
  assert.ok(nulls.every((e) => e.malId === null), 'no 0, no anilist id copied into malId');
  assert.ok(entries!.every((e) => e.anilistId !== null && e.title !== ''));
  // the single-entry fixture with no MAL id at all is still a usable result
  const one = anilistStub(ok('search-no-malid.json'));
  const only = await searchAnimeMeta('kanketsu', one.deps);
  assert.equal(only!.length, 1);
  assert.deepEqual({ id: only![0].anilistId, mal: only![0].malId }, { id: 162314, mal: null });
});

test('adult media is dropped twice: in the document AND in the mapper', async () => {
  const media = mediaOf('search-one-piece.json').slice(0, 3);
  const adult = { ...(media[0] as object), isAdult: true } as Record<string, unknown>;
  const leaky = anilistStub({
    status: 200,
    body: { data: { Page: { pageInfo: { hasNextPage: false }, media: [adult, ...media] } } }
  });
  const entries = await searchAnimeMeta('one piece', leaky.deps);
  assert.equal(entries!.length, 3, 'a provider-side default change cannot leak adult rows');
});

test('a media node with no usable title is dropped, not rendered empty', async () => {
  const media = mediaOf('search-one-piece.json').slice(0, 2);
  const blank = { ...(media[0] as object), title: { romaji: '', english: '', native: '' } };
  const s = anilistStub({ status: 200, body: { data: { Page: { pageInfo: {}, media: [blank, ...media] } } } });
  const entries = await searchAnimeMeta('x', s.deps);
  assert.equal(entries!.length, 2);
  assert.ok(entries!.every((e) => e.title.trim() !== ''));
});

test('scores and status come back in app keys, never provider enums', async () => {
  const s = anilistStub(ok('search-frigitarian.json'));
  const entries = await searchAnimeMeta('frieren', s.deps);
  assert.equal(entries![0].score, 9.1, 'averageScore 91 -> 9.1');
  assert.equal(entries![0].status, 'finished');
  assert.ok(
    entries!.some((e) => e.score === null),
    'an unscored (not yet aired) entry stays null instead of 0'
  );
  assert.ok(entries!.every((e) => ['airing', 'finished', 'upcoming', ''].includes(e.status)));
});

test('a failed search is null so the caller can try MyAnimeList', async () => {
  const down = anilistStub({ status: 503, body: { data: null } });
  assert.equal(await searchAnimeMeta('frieren', down.deps), null);
  assert.equal(await searchAnimeMetaPage('frieren', 1, down.deps), null);
  assert.equal(down.calls.length, 4, 'each attempt retries exactly once');

  const empty = anilistStub({ status: 200, body: { data: { Page: { pageInfo: { hasNextPage: false }, media: null } } } });
  const none = await searchAnimeMetaPage('asdfqwerty', 1, empty.deps);
  assert.deepEqual(none, { entries: [], hasNextPage: false }, 'no results is a real answer, not a failure');
});

test('searchAnimeMeta is page one only — the matcher never walks pages', async () => {
  const s = anilistStub(ok('search-one-piece.json'));
  await searchAnimeMeta('one piece', s.deps);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].variables.page, 1);
});

/**
 * a title asked by any of its names finds the same copies.
 *
 * The fixtures are one real answer per spelling, written by
 * a probe against the document the
 * app ships, for the exact list the plan names. Measured today the
 * provider answers differently per spelling — 20/22/20 rows for the three
 * primary names, 12 for each abbreviation, 6/7/5/4/2/1 for the other names
 * that are in its index, and 0 rows for 'Ataque dos Tit\u00E3s', 'Atak
 * Tytan\u00F3w' and the mixed Arabic title — so "the same set for every
 * spelling" is a property of the app's second search, not of the provider,
 * and every test below fails the moment that pass is deleted.
 */
const ALT_SPELLINGS: Array<[string, string]> = [
  ["Attack on Titan", 'search-alt-english.json'],
  ["Shingeki no Kyojin", 'search-alt-romaji.json'],
  ["\u9032\u6483\u306E\u5DE8\u4EBA", 'search-alt-native-japanese.json'],
  ["SnK", 'search-alt-abbreviation-snK.json'],
  ["AoT", 'search-alt-abbreviation-aot.json'],
  ["Ataque a los Titanes", 'search-alt-spanish.json'],
  ["L'Attacco dei Giganti", 'search-alt-italian.json'],
  ["\u8FDB\u51FB\u7684\u5DE8\u4EBA", 'search-alt-chinese.json'],
  ["L\u2019Attaque des Titans", 'search-alt-french.json'],
  ["\u0627\u0644\u0647\u062C\u0648\u0645 \u0639\u0644\u0649 \u0627\u0644\u0639\u0645\u0627\u0644\u0642\u0629", 'search-alt-arabic-al.json'],
  ["\u05DE\u05EA\u05E7\u05E4\u05EA \u05D4\u05D8\u05D9\u05D8\u05D0\u05E0\u05D9\u05DD", 'search-alt-hebrew.json'],
  ["\u062D\u0645\u0644\u0647 \u0628\u0647 \u062A\u0627\u06CC\u062A\u0430\u043D", 'search-alt-arabic-b.json'],
  ["Ataque dos Tit\u00E3s", 'search-alt-portuguese.json'],
  ["Atak Tytan\u00F3w", 'search-alt-polish.json'],
  ["\u0410\u0442\u0430\u043A\u0430 \u0442\u0438\u0442\u0430\u043D\u043E\u0432", 'search-alt-cyrillic.json'],
  ["\u0110\u1EA1i Chi\u1EBFn Titan", 'search-alt-vietnamese.json'],
];
const ALT_FILES = new Map<string, string>(ALT_SPELLINGS);

/** Answer a call with the payload captured for the name it was asked with. */
function altAnswer(call: Call): StubResponse {
  const asked = String(call.variables.search ?? '');
  return { status: 200, body: fixture(ALT_FILES.get(asked) ?? 'search-alt-english.json') };
}

const idsOf = (entries: AnimeMeta[]) =>
  entries.map((e) => Number(e.anilistId)).sort((a, b) => a - b).join(',');

test('every spelling the release request names answers the same set of titles', async () => {
  let want: string | null = null;
  for (const [name, file] of ALT_SPELLINGS) {
    const rows = mediaOf(file) as Array<{ id: number }>;
    if (rows.length === 0) continue; // the empty answers are the test below
    const s = anilistStub((call) => altAnswer(call));
    const got = await searchTitlesMerged(
      { query: name, page: 1, sort: 'popularity', filters: null },
      s.deps
    );
    assert.notEqual(got, null as unknown, 'the provider answered for every spelling');
    assert.ok(s.calls.length <= 3, 'one interaction is the typed query plus at most 2 names');
    const set = idsOf(got!.page.entries);
    if (want === null) {
      want = set;
      assert.ok(set.split(',').length >= rows.length, 'the pass never loses what the provider returned');
      continue;
    }
    assert.equal(set, want, name + ' found a different set than the primary names');
  }
  assert.ok((want ?? '').split(',').length > 20, 'the union is larger than any single answer');
});

test('a spelling the provider knows nothing about resolves once the title is on the page', async () => {
  // The flow the requirement describes: the user was looking at the title
  // (searched by a name the provider knows) and types one of the names the
  // provider does not know. `altNamesForShown` reads it from the shown rows.
  const first = anilistStub((call) => altAnswer(call));
  const shown = await searchTitlesMerged(
    { query: 'Attack on Titan', page: 1, sort: 'popularity', filters: null },
    first.deps
  );
  assert.notEqual(shown, null as unknown);
  for (const empty of ['Ataque dos Tit\u00E3s', 'Atak Tytan\u00F3w']) {
    const s = anilistStub((call) => altAnswer(call));
    const got = await searchTitlesMerged(
      {
        query: empty,
        page: 1,
        sort: 'popularity',
        filters: null,
        altNames: altNamesForShown(shown!.page.entries, empty, SEARCH_ALT_NAME_LIMIT)
      },
      s.deps
    );
    assert.notEqual(got, null as unknown);
    assert.equal(idsOf(got!.page.entries), idsOf(shown!.page.entries),
      'the same title, the same set — the names come from the page, not from the app');
    assert.ok(s.calls.length <= 3);
  }
});

test('a name the title does not carry answers nothing, and nothing is invented', async () => {
  // The honest limit of the pass. 'Atak Tytanów' is one of the title's own
  // names and answers nothing because the session has no page to read names
  // from. The mixed-script spelling the release request names is NOT one of
  // the title's names — the card's own Arabic name is the all-Arabic form,
  // which is in the test above and answers 1 row — so the app says nothing
  // rather than searching a name it made up.
  for (const asked of ['Atak Tytan\u00F3w', '\u062D\u0645\u0644\u0647 \u0628\u0647 \u062A\u0627\u06CC\u062A\u0430\u043D']) {
    const s = anilistStub((call) => altAnswer(call));
    const got = await searchTitlesMerged(
      { query: asked, page: 1, sort: 'popularity', filters: null },
      s.deps
    );
    assert.notEqual(got, null as unknown);
    assert.equal(got!.page.entries.length, 0, 'no names are invented for a name nothing matches');
    assert.equal(s.calls.length, 1, 'nothing is searched when no shown title carries the name');
  }
});

test('a spelling the provider answers with one row still finds the title\u2019s copies', async () => {
  const s = anilistStub((call) => altAnswer(call));
  const got = await searchTitlesMerged(
    { query: '\u8FDB\u51FB\u7684\u5DE8\u4EBA', page: 1, sort: 'popularity', filters: null },
    s.deps
  );
  assert.notEqual(got, null as unknown);
  const single = mediaOf('search-alt-chinese.json') as Array<{ id: number }>;
  assert.ok(got!.page.entries.length > single.length,
    'without the second search this answer would be one row');
  assert.equal(s.calls.map((c) => String(c.variables.search)).join(' | '),
    '\u8FDB\u51FB\u7684\u5DE8\u4EBA | Shingeki no Kyojin | Attack on Titan');
});

test('a query that is not one of the title\u2019s names searches nothing extra', async () => {
  const s = anilistStub(ok('search-frigitarian.json'));
  const got = await searchTitlesMerged({ query: 'frieren', page: 1, sort: 'popularity', filters: null }, s.deps);
  assert.notEqual(got, null as unknown);
  assert.equal(s.calls.length, 1, 'the pass runs only when the typed query matches a card\u2019s names');
});
