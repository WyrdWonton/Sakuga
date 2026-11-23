/**
 * Regression tests for the REAL official MyAnimeList API response shape:
 * list items are wrapped in `{ data: [{ node }] }` and covers are
 * `main_picture`. (The first versions of these fixtures used an invented flat
 * shape, so official-API data was silently discarded and Discover fell over
 * with a generic error — that is why this file exists.)
 *
 * the official API is now the SECOND link in every chain
 * (AniList GraphQL is first), so every test here runs with AniList down. These
 * are literals, not captures: the REST API needs a Client ID the build machine
 * does not have. tests/mal-official.live.ts proves the same shape against the
 * live API when a Client ID is configured.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { searchMalAnimes } from '../core/mal/discover';
import { searchMalAnimeOfficial, shortenQuery, type FetchLike } from '../core/mal';
import { resetProviderBreaker } from '../core/net/provider-health';
import { clearAnilistDiscoverCache } from '../core/anilist/discover';
import {
  altTitlesMal,
  coverOf,
  normalizeMal
} from '../core/mal/normalize';
import { clearMalCache, malCacheSet } from '../core/mal/cache';
import { classifyMalMatch } from '../shared/mal-match';
import {
  scheduleVia,
  seasonListUrl,
  seasonVia
} from '../core/mal/discover';
import { CLIENT_ID, chainStub, officialList } from './discover-stub';
import { fixture } from './anilist-stub';

/** AniList answers nothing at all: only the official half can produce entries. */
const ANILIST_DOWN = { status: 503, body: { data: null } };

function fresh(): void {
  db.closeDb();
  db.openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-shape-')));
  clearMalCache();
  clearAnilistDiscoverCache();
}
function finish(): void {
  // closing the temp database drops the disk cache with it; clearing it while
  // the connection is closed would throw.
  db.closeDb();
  clearAnilistDiscoverCache();
}

function node(id: number, withBroadcast = true): Record<string, unknown> {
  return {
    node: {
      id,
      title: `Show ${id}`,
      main_picture: {
        medium: `https://cdn.example/${id}-m.jpg`,
        large: `https://cdn.example/${id}.jpg`
      },
      num_episodes: 12,
      status: 'currently_airing',
      media_type: 'tv',
      ...(withBroadcast
        ? { broadcast: { day_of_the_week: 'saturday', start_time: '23:00' } }
        : {})
    }
  };
}

/** The chain stub's `mal:` wants a plain response body, nodes already wrapped. */
function wrapped(...nodes: Record<string, unknown>[]): { status: number; body: unknown } {
  return { status: 200, body: { data: nodes, paging: {} } };
}

function json(body: unknown): { ok: true; status: 200; json(): Promise<unknown> } {
  return { ok: true, status: 200, json: async () => body };
}

test('coverOf: official main_picture (large, then medium), then a flat images.jpg', () => {
  assert.strictEqual(coverOf({ main_picture: { medium: 'm', large: 'l' } }), 'l');
  assert.strictEqual(coverOf({ main_picture: { medium: 'm' } }), 'm');
  assert.strictEqual(coverOf({ images: { jpg: { image_url: 'j' } } }), 'j');
  assert.strictEqual(coverOf({}), '');
});

test('normalizeMal: official node gets id, title and cover', () => {
  const n = (node(52991) as { node: Record<string, unknown> }).node;
  const a = normalizeMal(n);
  assert.strictEqual(a.malId, 52991);
  assert.strictEqual(a.title, 'Show 52991');
  assert.strictEqual(a.coverUrl, 'https://cdn.example/52991.jpg');
  assert.strictEqual(a.episodes, 12);
});

test('search chain: unwraps {data:[{node}]} from the official API', async () => {
  fresh();
  try {
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: (url) => {
        assert.ok(url.startsWith('https://api.myanimelist.net/v2/anime?'), url);
        return { status: 200, body: { data: [node(10), node(11)], paging: {} } };
      }
    });
    const r = await searchMalAnimes('some show', CLIENT_ID, s.deps);
    assert.strictEqual(r.source, 'mal');
    assert.deepStrictEqual(
      r.animes.map((e) => e.malId),
      [10, 11]
    );
    assert.ok(r.animes.every((e) => e.title !== '' && e.coverUrl !== ''));
    assert.ok(r.animes.every((e) => e.anilistId === null), 'MAL never hands out an AniList id');
    // the Client ID travels as the header the API documents, never in the URL
    assert.ok(s.malCalls.every((c) => c.clientId === CLIENT_ID));
    assert.ok(s.malCalls.every((c) => !c.url.includes(CLIENT_ID)));
  } finally {
    finish();
  }
});

test('search chain: AniList answers first, so the official API is never asked', async () => {
  fresh();
  try {
    const s = chainStub({ anilist: { status: 200, body: fixture('search-frigitarian.json') } });
    const r = await searchMalAnimes('frieren', CLIENT_ID, s.deps);
    assert.strictEqual(r.source, 'anilist');
    assert.ok(r.animes.length > 0);
    assert.deepStrictEqual(s.malCalls, [], 'no official call when AniList answers');
  } finally {
    finish();
  }
});

test('search chain: a long query reaches the official API already shortened', async () => {
  fresh();
  try {
    const asked: string[] = [];
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: (url) => {
        asked.push(decodeURIComponent((url.match(/[?&]q=([^&]*)/) ?? [])[1] ?? ''));
        return { status: 200, body: { data: [node(42)], paging: {} } };
      }
    });
    const long =
      'my isekai life: i gained a second character class and became the strongest sage in the world!';
    const r = await searchMalAnimes(long, CLIENT_ID, s.deps);
    assert.strictEqual(r.source, 'mal');
    assert.strictEqual(r.animes[0].malId, 42);
    assert.strictEqual(asked.length, 1, 'the chain pre-cuts, so one request is enough');
    assert.ok(asked[0].length <= 64 && long.startsWith(asked[0]));
  } finally {
    finish();
  }
});

test('the official search alone retries a 400 with the shortened words', async () => {
  fresh();
  try {
    const seen: string[] = [];
    let calls = 0;
    const fetch: FetchLike = async (url: string) => {
      calls++;
      seen.push(decodeURIComponent((url.match(/[?&]q=([^&]*)/) ?? [])[1] ?? ''));
      if (seen[seen.length - 1].length > 64) return { ok: false, status: 400, json: async () => ({}) };
      return json({ data: [node(43)], paging: {} });
    };
    const long =
      'my isekai life: i gained a second character class and became the strongest sage in the world!';
    const found = await searchMalAnimeOfficial(long, CLIENT_ID, { fetch, backoffMs: [0, 0] });
    assert.strictEqual(calls, 2, 'one rejected long query, one shortened retry');
    assert.strictEqual(found![0].malId, 43);
  } finally {
    finish();
  }
});

test('schedule chain: with AniList down the official season list fills the grid', async () => {
  fresh();
  try {
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: () => wrapped(node(1), node(2), node(3, false))
    });
    const r = await scheduleVia(CLIENT_ID, s.deps);
    assert.ok(r);
    assert.strictEqual(r.via, 'mal');
    assert.strictEqual(r.entries.length, 2, 'row without broadcast is dropped');
    assert.ok(r.entries.every((e) => e.title !== '' && e.cover !== ''));
    assert.strictEqual(r.entries[0].day, 'saturday');
  } finally {
    finish();
  }
});

test('season chain: official fallback entries are real (id, title, cover)', async () => {
  fresh();
  try {
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: () => wrapped(node(7), node(8))
    });
    const r = await seasonVia('summer', 2024, CLIENT_ID, s.deps);
    assert.ok(r);
    assert.strictEqual(r.via, 'mal');
    assert.deepStrictEqual(
      r.entries.map((e) => e.malId),
      [7, 8]
    );
    assert.ok(r.entries.every((e) => e.title !== '' && e.coverUrl !== ''));
  } finally {
    finish();
  }
});

test('official season list pages with offset until a short page', async () => {
  fresh();
  try {
    const urls: string[] = [];
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: (url) => {
        urls.push(url);
        const first = !url.includes('offset=');
        const count = first ? 100 : 5;
        const base = first ? 1000 : 2000;
        return {
          status: 200,
          body: { data: Array.from({ length: count }, (_, i) => node(base + i)), paging: {} }
        };
      }
    });
    const r = await scheduleVia(CLIENT_ID, s.deps);
    assert.ok(r);
    assert.strictEqual(r.entries.length, 105);
    const official = urls.filter((u) => u.includes('/anime/season/'));
    assert.strictEqual(official.length, 2);
    assert.ok(official[1].includes('offset=100'));
  } finally {
    finish();
  }
});

test('seasonListUrl: first page URL is unchanged, later pages add offset', () => {
  assert.ok(!seasonListUrl(2026, 'fall').includes('offset'));
  assert.ok(seasonListUrl(2026, 'fall', 100).endsWith('&offset=100'));
});

test('shortenQuery: leaves short titles, cuts long ones at a word boundary', () => {
  assert.strictEqual(shortenQuery('short title'), 'short title');
  const long =
    'my isekai life: i gained a second character class and became the strongest sage in the world!';
  const s = shortenQuery(long);
  assert.ok(s.length <= 64 && s.length >= 3);
  assert.ok(long.startsWith(s));
  assert.ok(!s.endsWith(' '));
});

// ---- alternative titles (the English title is NOT the main MAL title) ------

const OFFICIAL_CLASS = {
  id: 59730,
  title: 'Class de 2-banme ni Kawaii Onna no Ko to Tomodachi ni Natta',
  alternative_titles: {
    synonyms: ['Class no Nibanme ni Kawaii'],
    en: 'I Made Friends with the Second Prettiest Girl in My Class',
    ja: 'クラスで2番目に可愛い女の子と友だちになった'
  },
  main_picture: { medium: 'https://cdn.example/c-m.jpg', large: 'https://cdn.example/c.jpg' },
  num_episodes: 12,
  status: 'currently_airing',
  media_type: 'tv'
};

test('altTitlesMal: reads en, ja and synonyms from the alternative_titles object', () => {
  const alts = altTitlesMal(OFFICIAL_CLASS);
  assert.ok(alts.includes('I Made Friends with the Second Prettiest Girl in My Class'));
  assert.ok(alts.includes('Class no Nibanme ni Kawaii'));
  assert.ok(!alts.includes(OFFICIAL_CLASS.title), 'main title is not repeated');
  assert.deepStrictEqual(altTitlesMal({ title: 'X' }), []);
});

test('classifyMalMatch: an English source title matches via the official alt title', () => {
  const mal = normalizeMal(OFFICIAL_CLASS);
  const r = classifyMalMatch(
    'I Made Friends with the Second Prettiest Girl in My Class',
    [mal]
  );
  assert.strictEqual(r.verdict, 'matched');
  assert.strictEqual(r.mal?.malId, 59730);
});

// ---- cache: a chain-shaped entry is required, empty answers are not kept ---

test('search chain: an older cache entry is never served as chain data', async () => {
  fresh();
  try {
    // what the old code stored: a bare array under the same words
    malCacheSet('v3:search:some show', [{ malId: 1, title: 'Poisoned' }]);
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: () => wrapped(node(77))
    });
    const r = await searchMalAnimes('some show', CLIENT_ID, s.deps);
    assert.strictEqual(r.source, 'mal');
    assert.strictEqual(r.animes[0].malId, 77);
  } finally {
    finish();
  }
});

test('search chain: an empty answer is not cached (the next search asks again)', async () => {
  fresh();
  try {
    let calls = 0;
    const s = chainStub({
      anilist: ANILIST_DOWN,
      mal: () => {
        calls++;
        return { status: 200, body: { data: [], paging: {} } };
      }
    });
    await searchMalAnimes('nothing here', CLIENT_ID, s.deps);
    await searchMalAnimes('nothing here', CLIENT_ID, s.deps);
    assert.strictEqual(calls, 2);
  } finally {
    finish();
  }
});
