/**
 * The title → source-rows resolver.
 *
 * Hermetic: the AniList side answers from the shared stub and the same fixture
 * files the AniList tests use; the "sources" are literal objects shaped like
 * an extension, answering what measured (tests/fixtures/resolve).
 * What is under test here is the resolver's OWN behaviour — which names it
 * tries, in what order, how many fetches it spends, what it records, and how
 * it orders the answer. The matching rules themselves are tested in
 * tests/title-identity.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { findTitleAliases, clearAnswerMemo } from '../core/title-aliases';
import type { AnimeExtension, Episode } from '../shared/extension-api';
import {
  DETAIL_DOCUMENTS,
  anilistStub,
  fixture,
  type StubResponse
} from './anilist-stub';

function ints(from: number, to: number): number[] {
  const out: number[] = [];
  for (let n = from; n <= to; n++) out.push(n);
  return out;
}

/** The resolver records its answer in the library, so it needs a DB. */
function fresh(): void {
  clearAnswerMemo();
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-title-aliases-'));
  db.openDb(dir);
}

/**
 * The card is Steins;Gate (9253): the detail fixture carries its relations too,
 * so both documents answer from it. Its real siblings — the SEQUEL OVA
 * "Steins;Gate: Oukoubakko no Poriomania", the SIDE_STORY movie, the ALTERN-
 * ATIVE manga — are what the "a sibling is not the title" test needs.
 */
const ok = (name: string): StubResponse => ({ status: 200, body: fixture(name) });
const detailDoc = DETAIL_DOCUMENTS.find((d) => d.name === 'detail')!;
const relationDoc = DETAIL_DOCUMENTS.find((d) => d.name === 'relations')!;
const stub = anilistStub((call, _index) => {
  if (call.query === detailDoc.byId) return ok('detail.json');
  if (call.query === relationDoc.byId) return ok('detail.json');
  return { status: 404 };
});

interface SearchLog {
  queries: string[];
}

const ANILIST_ID = 9253;
const PRIMARY = 'Steins;Gate';
const SIBLING = 'Steins;Gate: Oukoubakko no Poriomania';

function makeSource(
  id: string,
  rowsByName: Record<string, Array<{ id: string; title: string }>>,
  log: SearchLog,
  failWith?: string,
  episodesFor?: (animeId: string) => Episode[]
): AnimeExtension {
  const search = async (query: string, page: number) => {
    log.queries.push(`${id} ${query} p${page}`);
    if (failWith !== undefined) return { error: true, message: failWith };
    const rows = rowsByName[query];
    if (rows === undefined) return [];
    return rows.map((r) => ({ title: r.title, url: `https://fixture.invalid/${r.id}`, cover: 'c', id: r.id }));
  };
  const episodes = async (animeId: string) => {
    if (episodesFor === undefined) return ints(1, 12).map((n) => ({ number: n, id: `ep-${n}`, title: '' }));
    return episodesFor(animeId);
  };
  return {
    metadata: { id, name: `Fixture ${id}`, version: '1', baseUrl: 'https://fixture.invalid' },
    search,
    getDetails: async (_id: string) => ({ title: '', cover: '', episodes: null, duration: null }),
    getEpisodes: episodes,
    getServers: async (_episodeId: string) => [],
    getStream: async (_serverId: string) => ({ url: 'https://fixture.invalid/a.m3u8', type: 'hls' })
  } as AnimeExtension;
}

async function ask(
  sources: AnimeExtension[],
  altTitles: string[],
  episodeNumber: number | null
) {
  return await findTitleAliases({
    look: { anilistId: ANILIST_ID, title: PRIMARY, altTitles },
    episodeNumber,
    sources,
    deps: stub.deps
  });
}

test('the primary name is searched first and ends the search when it answers', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const good = makeSource(
    'good',
    { [PRIMARY]: [{ id: 'fa-row', title: PRIMARY }] },
    log
  );
  const got = await ask([good], ['Scienceadvventur', 'Steins;Gate'], null);
  console.log(`DBG ${JSON.stringify(got.stats)} ${JSON.stringify(log.queries)} ${JSON.stringify(got.aliases)}`);
  assert.equal(got.stats.nameSearches, 1, 'one query, because it answered');
  assert.deepEqual(log.queries, [`good ${PRIMARY} p1`], 'the typed title first');
  assert.equal(got.aliases.length, 1);
  assert.deepEqual(got.aliases.map((a) => `${a.sourceId} ${a.animeId}`), ['good fa-row']);
  assert.equal(got.stats.candidates, 1, 'the row passed verification');
});

test('a name that answers nothing is followed by the next name', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const src = makeSource(
    'speller',
    { [SIBLING]: [{ id: 'sib-row', title: SIBLING }] },
    log
  );
  const got = await ask([src], [], null);
  assert.ok(
    got.stats.nameSearches >= 2,
    'the primary name missed, so the card’s own names were tried too'
  );
  assert.equal(
    got.aliases.length,
    0,
    'and a row named after a sibling is not the title'
  );
});

test('the number of name queries per source is capped', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const src = makeSource('never', {}, log);
  const got = await ask([src], ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], null);
  assert.equal(got.stats.nameSearches, 6, 'six queries, no seventh');
  assert.equal(got.aliases.length, 0);
});

test('a source that fails is reported and does not remove the others', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const broken = makeSource('broken', { [PRIMARY]: [{ id: 'x', title: PRIMARY }] }, log, 'site unavailable');
  const fine = makeSource('fine', { [PRIMARY]: [{ id: 'y', title: PRIMARY }] }, log);
  const got = await ask([broken, fine], [], null);
  assert.equal(got.aliases.length, 1, 'the answer is what did answer');
  assert.deepEqual(got.aliases.map((a) => a.sourceId), ['fine']);
  assert.ok(
    got.stats.errors.some((e) => e.sourceId === 'broken' && e.message === 'site unavailable'),
    'and the failure is reported, not swallowed'
  );
});

test('the source that carries the requested episode is offered first', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const shallow = makeSource(
    'shallow',
    { [PRIMARY]: [{ id: 'shallow-id', title: PRIMARY }] },
    log,
    undefined,
    () => [] as Episode[]
  );
  const deep = makeSource('deep', { [PRIMARY]: [{ id: 'deep-id', title: PRIMARY }] }, log);
  const got = await ask([shallow, deep], [], 5);
  assert.equal(got.aliases.length, 2);
  assert.equal(got.aliases[0].sourceId, 'deep', 'the source that has it comes first');
  assert.equal(got.aliases[0].hasRequestedEpisode, true);
  assert.equal(got.aliases[1].hasRequestedEpisode, false);
});

test('a source that numbers its rows wrong maps by position and says so', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const misnumbered = makeSource(
    'gorg',
    { [PRIMARY]: [{ id: 'giant-gorg-eligf', title: PRIMARY }] },
    log,
    undefined,
    (animeId: string) => {
      const out: Episode[] = [];
      for (const n of ints(1, 7)) out.push({ number: n, id: `e-${n}`, title: '' });
      for (const n of ints(9, 26)) out.push({ number: n, id: `e-${n}`, title: '' });
      return out;
    }
  );
  const got = await ask([misnumbered], [], 12);
  assert.equal(got.aliases.length, 1);
  assert.equal(got.aliases[0].mapping, 'position', 'not silently mapped by number');
  assert.equal(got.aliases[0].hasRequestedEpisode, true, 'the 12th row exists, so it is offered');
});

test('the answer is recorded, and the next call asks nothing', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const id = db.addLibraryForTitle(
    ANILIST_ID,
    'first',
    'own-row',
    PRIMARY,
    'c',
    'watching'
  );
  const src = makeSource('one', { [PRIMARY]: [{ id: 'row-1', title: PRIMARY }] }, log);
  const first = await findTitleAliases(
    {
      look: { anilistId: ANILIST_ID, title: PRIMARY },
      libraryId: id,
      sources: [src],
      deps: stub.deps
    }
  );
  assert.equal(first.aliases.length, 1);
  const second = await findTitleAliases(
    {
      look: { anilistId: ANILIST_ID, title: PRIMARY },
      libraryId: id,
      sources: [src],
      deps: stub.deps
    }
  );
  assert.equal(second.stats.cached, true, 'the recorded rows are the cache');
  assert.deepEqual(log.queries, [`one ${PRIMARY} p1`], 'nothing was searched the second time');
  assert.equal(
    second.aliases.length,
    2,
    'the recorded answer is every row the entry owns, including its own'
  );
  assert.deepEqual(
    second.aliases.map((a) => `${a.sourceId} ${a.animeId}`).sort(),
    ['first own-row', 'one row-1'],
    'the same rows, plus the row the entry was added from'
  );
});


test('the shown name is searched while AniList answers, and asked only once', async () => {
  fresh();
  const log = { queries: [] as string[] };
  let anilistDone = false;
  let searchedBeforeCard = false;
  const src = makeSource('early', { [PRIMARY]: [{ id: 'row', title: PRIMARY }] }, log);
  const search = src.search.bind(src);
  src.search = async (q: string, p: number) => {
    if (!anilistDone) searchedBeforeCard = true;
    return await search(q, p);
  };
  let anilistCalls = 0;
  const slowDeps = {
    ...stub.deps,
    fetchImpl: (async (url: string, init: Parameters<NonNullable<typeof stub.deps.fetchImpl>>[1]) => {
      anilistCalls++;
      await new Promise((r) => setTimeout(r, 30));
      anilistDone = true;
      return await stub.deps.fetchImpl!(url, init);
    }) as typeof stub.deps.fetchImpl
  };
  const r = await findTitleAliases({ look: { anilistId: ANILIST_ID, title: PRIMARY }, sources: [src], deps: slowDeps });
  assert.ok(anilistCalls > 0, 'AniList was asked (nothing cached)');
  assert.ok(searchedBeforeCard, 'the search did not wait for AniList');
  assert.deepEqual(log.queries, [`early ${PRIMARY} p1`], 'one search for the shown name');
  assert.equal(r.aliases.length, 1);
});

test('each row is reported as soon as its own source is done', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const fast = makeSource('fast', { [PRIMARY]: [{ id: 'f', title: PRIMARY }] }, log);
  const slowSrc = makeSource('slow', { [PRIMARY]: [{ id: 's', title: PRIMARY }] }, log);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slowSearch = slowSrc.search.bind(slowSrc);
  slowSrc.search = async (q: string, p: number) => {
    await gate;
    return await slowSearch(q, p);
  };
  const heard: string[] = [];
  const done = findTitleAliases({
    look: { anilistId: ANILIST_ID, title: PRIMARY },
    sources: [slowSrc, fast],
    deps: stub.deps,
    onAlias: (a) => {
      heard.push(a.sourceId);
      if (a.sourceId === 'fast') release();
    }
  });
  const r = await done;
  assert.deepEqual(heard, ['fast', 'slow'], 'the fast source was reported before the slow one finished');
  assert.deepEqual(r.aliases.map((a) => a.sourceId), ['slow', 'fast'], 'the final answer keeps the source order');
});

test('a title outside the library is answered from memory the second time', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const src = makeSource('mem', { [PRIMARY]: [{ id: 'row', title: PRIMARY }] }, log);
  const first = await ask([src], [], null);
  const asked = log.queries.length;
  const second = await ask([src], [], null);
  assert.equal(log.queries.length, asked, 'no source was asked again');
  assert.equal(second.stats.cached, true);
  assert.deepEqual(second.aliases.map((a) => a.animeId), first.aliases.map((a) => a.animeId));
  // refresh asks again
  await findTitleAliases({ look: { anilistId: ANILIST_ID, title: PRIMARY }, sources: [src], deps: stub.deps, refresh: true });
  assert.ok(log.queries.length > asked);
});

test('a failed source is not remembered: the next visit asks again', async () => {
  fresh();
  const log = { queries: [] as string[] };
  const bad = makeSource('bad', {}, log, 'HTTP 503');
  await ask([bad], [], null);
  const asked = log.queries.length;
  await ask([bad], [], null);
  assert.ok(log.queries.length > asked);
});
