/**
 * MyAnimeList official-API service — offline tests with a fake fetch.
 * No network: every fetch is injected.
 *
 * Jikan is gone, so this file covers the official REST layer
 * only (`searchMalAnimeOfficial` / `getMalAnimeOfficial` / `testMalConnection`
 * / `getJson`). The AniList-first chains that the app's Discover panes use live
 * in core/mal/discover.ts and are tested in tests/discover-*.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { nextDelayMs } from '../core/mal/rate-limit';
import { normalizeMal } from '../core/mal/normalize';
import {
  getJson,
  getMalAnimeOfficial,
  searchMalAnimeOfficial,
  testMalConnection,
  type FetchLike
} from '../core/mal/index';
import { sanitizeMalClientId } from '../shared/mal';

const NO_BACKOFF: { backoffMs: [number, number] } = { backoffMs: [0, 0] };
const CLIENT_ID = 'ab'.repeat(16);

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-mal-'));
  db.openDb(dir);
}

interface FakeCall {
  url: string;
  headers: Record<string, string>;
}

function makeFake(
  impl: (call: FakeCall, n: number) => { status?: number; body: unknown }
): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: FakeCall = { url, headers: init?.headers ?? {} };
    calls.push(call);
    const r = impl(call, calls.length);
    const status = r.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => r.body
    };
  };
  return { fetch, calls };
}

/** One official v2 anime node (the shape `?fields=` asks for). */
const MAL_ANIME = {
  id: 2,
  title: 'MAL Show',
  alternative_titles: { synonyms: ['MAL Show Alt'] },
  num_episodes: 12,
  status: 'currently_airing',
  media_type: 'tv',
  start_season: { season: 'fall', year: 2026 },
  genres: [{ id: 1, name: 'Drama' }],
  synopsis: 'Another show.',
  mean: 7.9,
  studios: [{ id: 1, name: 'Studio X' }],
  main_picture: { medium: 'https://img.example/b-m.jpg', large: 'https://img.example/b.jpg' }
};

test('rate limiter: nextDelayMs pure function', () => {
  assert.equal(nextDelayMs([], Date.now(), 3, 50), 0);
  const now = 1_000_000;
  // oldest of the 3 second-window stamps frees the slot at now+900
  assert.equal(nextDelayMs([now - 100, now - 50, now - 10], now, 3, 50), 900);
  const minute = Array.from({ length: 50 }, (_, i) => now - 1000 - i * 10);
  assert.ok(nextDelayMs(minute, now, 3, 50) > 0);
});

test('sanitizeMalClientId: accepts only 32 hex chars', () => {
  const okId = 'ab'.repeat(16);
  assert.equal(sanitizeMalClientId(okId), okId);
  assert.equal(sanitizeMalClientId(okId.toUpperCase()), okId);
  assert.equal(sanitizeMalClientId('xyz'), null);
  assert.equal(sanitizeMalClientId('a!'.repeat(16)), null);
  assert.equal(sanitizeMalClientId(null), null);
  assert.equal(sanitizeMalClientId(42), null);
});

test('normalizeMal maps an official node to MalAnime', () => {
  const m = normalizeMal(MAL_ANIME as unknown as Record<string, unknown>);
  assert.equal(m.malId, 2);
  assert.ok(m.title.length > 0);
  assert.ok(['airing', 'finished', 'upcoming', ''].includes(m.status));
  assert.equal(m.episodes, 12);
  assert.equal(m.coverUrl, 'https://img.example/b.jpg');
  assert.deepEqual(m.genres, ['Drama']);
  assert.deepEqual(m.studios, ['Studio X']);
});

test('search: without a Client ID there is nothing to ask (null, zero calls)', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ body: { data: [] } }));
  const res = await searchMalAnimeOfficial('test show', null, { fetch, ...NO_BACKOFF });
  assert.equal(res, null);
  assert.equal(calls.length, 0, 'the official API is never called without credentials');
});

test('search: a Client ID travels as the documented header, never in the URL', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({
    body: { data: [{ node: MAL_ANIME }], paging: {} }
  }));
  const res = await searchMalAnimeOfficial('mal show', CLIENT_ID, { fetch, ...NO_BACKOFF });
  assert.equal(res!.length, 1);
  assert.equal(res![0].malId, 2);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://api.myanimelist.net/v2/anime?'));
  assert.ok(!calls[0].url.includes(CLIENT_ID));
  assert.equal(calls[0].headers['X-MAL-CLIENT-ID'], CLIENT_ID);
});

test('search: retries with backoff on 429', async () => {
  fresh();
  let n = 0;
  const { fetch } = makeFake(() => {
    n += 1;
    return n === 1 ? { status: 429, body: {} } : { status: 200, body: { data: [], paging: {} } };
  });
  const res = await searchMalAnimeOfficial('retry me', CLIENT_ID, { fetch, ...NO_BACKOFF });
  assert.deepEqual(res, []);
  assert.equal(n, 2);
});

test('search: an outage returns null (and null is not turned into an empty result)', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ status: 503, body: {} }));
  const res = await searchMalAnimeOfficial('down down', CLIENT_ID, { fetch, ...NO_BACKOFF });
  assert.equal(res, null);
  assert.ok(calls.length >= 3, '429/5xx and network failures are retried');
  const again = await searchMalAnimeOfficial('down down', CLIENT_ID, { fetch, ...NO_BACKOFF });
  assert.equal(again, null);
  assert.ok(calls.length > 3, 'a failed search is not cached: the next one asks again');
});

test('search: fewer than three characters never reaches the API', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ body: { data: [] } }));
  assert.equal(await searchMalAnimeOfficial('ab', CLIENT_ID, { fetch, ...NO_BACKOFF }), null);
  assert.equal(calls.length, 0);
});

test('testMalConnection: no Client ID is reported as such, without a request', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ body: {} }));
  const r = await testMalConnection(null, { fetch, ...NO_BACKOFF });
  assert.equal(r.ok, false);
  assert.equal(r.source, 'mal');
  assert.match(r.error ?? '', /no Client ID set/);
  assert.equal(calls.length, 0);
});

test('testMalConnection: invalid ID format reported without any request', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ body: [] }));
  const bad = await testMalConnection('not-a-valid-id', { fetch, ...NO_BACKOFF });
  assert.equal(bad.ok, false);
  assert.equal(bad.source, 'mal');
  assert.match(bad.error ?? '', /invalid Client ID format/);
  assert.equal(calls.length, 0);
});

test('testMalConnection: success carries provider + latency', async () => {
  fresh();
  const okFake = makeFake(() => ({ body: { data: [], paging: {} } }));
  const ok = await testMalConnection(CLIENT_ID, { fetch: okFake.fetch, ...NO_BACKOFF });
  assert.equal(ok.ok, true);
  assert.equal(ok.source, 'mal');
  assert.equal(typeof ok.ms, 'number');
  assert.ok((ok.ms ?? -1) >= 0);
  const call = okFake.calls.find((c) => c.url.startsWith('https://api.myanimelist.net'));
  assert.ok(call, 'the official endpoint is the one probed');
  assert.equal(call!.headers['X-MAL-CLIENT-ID'], CLIENT_ID);
  assert.ok(okFake.calls.length === 1, 'the probe asks once');
});

test('testMalConnection: failure distinguishes timeout from offline', async () => {
  fresh();
  // Instant reject: offline, not a timeout.
  const offline: FetchLike = async () => {
    throw new Error('fetch failed');
  };
  const off = await testMalConnection(CLIENT_ID, { fetch: offline, ...NO_BACKOFF });
  assert.equal(off.ok, false);
  assert.match(off.error ?? '', /unreachable or offline/);
  // A fetch that only dies when the abort signal fires: a timeout.
  const timing: FetchLike = async (url, init) => {
    const signal = init?.signal;
    if (signal) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => resolve(), 30);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      });
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const timed = await testMalConnection(CLIENT_ID, {
    fetch: timing,
    backoffMs: [0, 0],
    timeoutMs: 5
  });
  assert.equal(timed.ok, false);
  assert.match(timed.error ?? '', /timed out/);
});

test('by id: official lookup, cached; an invalid id never reaches the API', async () => {
  fresh();
  const { fetch, calls } = makeFake(() => ({ body: MAL_ANIME }));
  const deps = { fetch, ...NO_BACKOFF };
  const a = await getMalAnimeOfficial(2, CLIENT_ID, deps);
  assert.ok(a !== null);
  assert.equal(a!.malId, 2);
  assert.equal(a!.title, 'MAL Show');
  await getMalAnimeOfficial(2, CLIENT_ID, deps);
  assert.equal(calls.length, 1, 'the second lookup is a cache hit');
  assert.ok(calls[0].url.startsWith('https://api.myanimelist.net/v2/anime/2?fields='));
  assert.equal(await getMalAnimeOfficial(0, CLIENT_ID, deps), null);
  assert.equal(await getMalAnimeOfficial(2, null, deps), null);
});

test('by id: a parsed node without a usable id is not treated as a result', async () => {
  fresh();
  const { fetch } = makeFake(() => ({ body: { id: 'banana', title: 'No id' } }));
  assert.equal(await getMalAnimeOfficial(5, CLIENT_ID, { fetch, ...NO_BACKOFF }), null);
});

test('by id: a cached row survives a provider outage', async () => {
  fresh();
  const { fetch } = makeFake(() => ({ body: MAL_ANIME }));
  const a = await getMalAnimeOfficial(2, CLIENT_ID, { fetch, ...NO_BACKOFF });
  const dead: FetchLike = async () => {
    throw new Error('network error');
  };
  assert.deepStrictEqual(
    await getMalAnimeOfficial(2, CLIENT_ID, { fetch: dead, ...NO_BACKOFF }),
    a
  );
});

test('getJson: network errors are retried (not just 429/5xx)', async () => {
  fresh();
  let n = 0;
  const fake: FetchLike = async () => {
    n += 1;
    if (n < 3) throw new Error('socket hang up');
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  };
  const out = await getJson(
    'https://api.myanimelist.net/v2/anime?q=x&limit=1',
    { 'X-MAL-CLIENT-ID': CLIENT_ID },
    { fetch: fake, ...NO_BACKOFF }
  );
  assert.equal(n, 3); // two network errors, then success
  assert.deepEqual(out, { data: [] });
});

test('getJson: a hung request is aborted by the timeout then retried', async () => {
  fresh();
  let n = 0;
  const fake: FetchLike = async (_url, init) => {
    n += 1;
    if (n >= 3) return { ok: true, status: 200, json: async () => ({ data: [] }) };
    const s = init?.signal;
    if (!s) throw new Error('no signal passed to fetch');
    await new Promise<void>((_r, rej) =>
      s.addEventListener('abort', () => rej(new Error('aborted')))
    );
    throw new Error('unreachable');
  };
  const out = await getJson('https://api.myanimelist.net/v2/anime/season/2026/winter', {}, {
    fetch: fake,
    ...NO_BACKOFF,
    timeoutMs: 15
  });
  assert.equal(n, 3); // two timeouts, then success
  assert.deepEqual(out, { data: [] });
});
