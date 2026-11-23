import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANILIST_ENDPOINT,
  gql,
  testAnilistConnection,
  type AnilistDeps,
  type AnilistFetch
} from '../core/anilist/client';
import { isOpen, noteProviderDown, resetProviderBreaker } from '../core/net/provider-health';

interface StubResponse {
  status: number;
  body?: unknown;
  /** throw instead of answering (network failure) */
  networkError?: boolean;
  /** answer but with an unparseable body */
  badJson?: boolean;
  headers?: Record<string, string>;
  /** never settle until the abort fires */
  hang?: boolean;
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function stub(responses: StubResponse[]) {
  const calls: Call[] = [];
  let i = 0;
  const fetchImpl: AnilistFetch = (url, init) => {
    const r = responses[Math.min(i, responses.length - 1)];
    const body = JSON.parse(init.body);
    calls.push({ url, method: init.method, headers: init.headers, body });
    i++;
    if (r.hang) {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (r.networkError) return Promise.reject(new Error('ECONNREFUSED'));
    return Promise.resolve({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: {
        get: (n: string) => (r.headers?.[n.toLowerCase()] ?? r.headers?.[n] ?? null) as string | null
      },
      json: () =>
        r.badJson
          ? (Promise.reject(new Error('not json')) as unknown as Promise<unknown>)
          : Promise.resolve(r.body)
    });
  };
  return { calls, fetchImpl };
}

/** Deps that never sleep, never throttle and never touch shared state. */
function deps(fetchImpl: AnilistFetch, extra: Partial<AnilistDeps> = {}) {
  const waits: number[] = [];
  const limiterLog: string[] = [];
  const d: AnilistDeps = {
    fetchImpl,
    useBreaker: false,
    backoffMs: 1,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    limiter: {
      wait: async () => {
        limiterLog.push('wait');
      },
      pause: (ms: number) => {
        limiterLog.push(`pause:${ms}`);
      }
    },
    ...extra
  };
  return { d, waits, limiterLog };
}

const OK_BODY = { data: { Media: { id: 5114, idMal: 5114 } } };

test('the document goes out as a JSON POST to the GraphQL endpoint', async () => {
  const { calls, fetchImpl } = stub([{ status: 200, body: OK_BODY }]);
  const { d } = deps(fetchImpl);
  const r = await gql<{ Media: { id: number } }>('query($id:Int){ Media(id:$id){ id } }', { id: 5114 }, d);
  assert.ok(r.ok);
  assert.equal(r.data.Media.id, 5114);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ANILIST_ENDPOINT);
  // GET is a 404 on this host ("Use POST request to access graphql subdomain").
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.equal(calls[0].headers.Accept, 'application/json');
  assert.deepEqual(calls[0].body, {
    query: 'query($id:Int){ Media(id:$id){ id } }',
    variables: { id: 5114 }
  });
});

test('a hung request is aborted, retried once, then reported unreachable', async () => {
  resetProviderBreaker();
  const { calls, fetchImpl } = stub([{ hang: true, status: 0 }]);
  const { d, waits } = deps(fetchImpl, { timeoutMs: 20 });
  const r = await gql('query{ Media(id:1){ id } }', {}, d);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'unavailable');
  assert.equal(calls.length, 2, 'exactly one retry');
  assert.deepEqual(waits, [1]);
});

test('two network failures trip the provider breaker and later calls skip the network', async () => {
  resetProviderBreaker();
  const { calls, fetchImpl } = stub([{ networkError: true, status: 0 }]);
  const { d } = deps(fetchImpl);
  const r = await gql('query{ Media(id:1){ id } }', {}, { ...d, useBreaker: true });
  assert.equal(r.ok, false);
  assert.equal(isOpen('anilist'), true);
  const callsBefore = calls.length;
  const again = await gql('query{ Media(id:1){ id } }', {}, { ...d, useBreaker: true });
  assert.equal(again.ok, false);
  if (again.ok === false) assert.match(again.messages.join(' '), /recently/);
  assert.equal(calls.length, callsBefore, 'no request leaves the process while open');
  resetProviderBreaker();
});

test('a bad query (400) is not retried and does not close the provider', async () => {
  const err = {
    errors: [
      { message: 'Unknown argument "notGenre" on field "media" of type "Page".', status: 400 }
    ],
    data: null
  };
  const { calls, fetchImpl } = stub([{ status: 400, body: err }]);
  const { d } = deps(fetchImpl);
  const r = await gql('query{ Page(page:1){ media(notGenre:"x"){ id } } }', {}, d);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'http');
    assert.equal(r.status, 400);
    assert.match(r.messages.join(' '), /notGenre/);
  }
  assert.equal(calls.length, 1, 'our own document error: retrying cannot help');
  assert.equal(isOpen('anilist'), false);
});

test('a missing media id is an HTTP 404 miss, not an outage', async () => {
  const { calls, fetchImpl } = stub([
    { status: 404, body: { errors: [{ message: 'Not Found.', status: 404 }], data: { Media: null } } }
  ]);
  const { d } = deps(fetchImpl);
  const r = await gql('query($id:Int){ Media(id:$id){ id } }', { id: 111039 }, d);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'http');
    assert.equal(r.status, 404);
    assert.match(r.messages.join(' '), /Not Found/);
  }
  assert.equal(calls.length, 1);
  assert.equal(isOpen('anilist'), false, 'random picks 404 all the time');
});

test('200 with errors[] is a graph failure (partial answers are not served)', async () => {
  const { calls, fetchImpl } = stub([
    { status: 200, body: { data: { Page: { media: [] } }, errors: [{ message: 'something partial' }] } }
  ]);
  const { d } = deps(fetchImpl);
  const r = await gql('query{ Page(page:1){ media{ id } } }', {}, d);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'graph');
    assert.equal(r.status, 200);
    assert.deepEqual(r.messages, ['something partial']);
  }
  assert.equal(calls.length, 1);
  assert.equal(isOpen('anilist'), false);
});

test('200 with no data, and a body that is not JSON, both come back as failures', async () => {
  const a = stub([{ status: 200, body: { data: null } }]);
  const ra = await gql('query{ Media(id:1){ id } }', {}, deps(a.fetchImpl).d);
  assert.equal(ra.ok, false);
  if (!ra.ok) assert.equal(ra.reason, 'graph');

  const b = stub([{ status: 200, badJson: true }]);
  const rb = await gql('query{ Media(id:1){ id } }', {}, deps(b.fetchImpl).d);
  assert.equal(rb.ok, false);
  if (!rb.ok) assert.equal(rb.reason, 'graph');
});

test('429 waits for Retry-After, pauses the shared window, and retries once', async () => {
  const { calls, fetchImpl } = stub([
    { status: 429, headers: { 'retry-after': '3' }, body: { errors: [{ message: 'AniRateLimitExceeded: 1' }], data: null } },
    { status: 200, body: OK_BODY }
  ]);
  const { d, waits, limiterLog } = deps(fetchImpl);
  const r = await gql('query{ Media(id:1){ id } }', {}, d);
  assert.ok(r.ok, 'the retry succeeds');
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [3000]);
  // The pause is global: other callers must not walk into the same 429.
  assert.deepEqual(limiterLog, ['wait', 'pause:3000', 'wait']);
});

test('a huge Retry-After is capped and the fallback default applies when absent', async () => {
  const a = stub([
    { status: 429, headers: { 'retry-after': '120' }, body: { data: null } },
    { status: 200, body: OK_BODY }
  ]);
  const da = deps(a.fetchImpl);
  await gql('q', {}, da.d);
  assert.deepEqual(da.waits, [20_000], 'capped at retryAfterCapMs');

  const b = stub([{ status: 429, body: { data: null } }, { status: 200, body: OK_BODY }]);
  const db = deps(b.fetchImpl);
  await gql('q', {}, db.d);
  assert.deepEqual(db.waits, [2000], 'no header -> default 2 s');
});

test('a second 429 in a row is a failure, not an endless retry loop', async () => {
  const { calls, fetchImpl } = stub([{ status: 429, body: { data: null } }]);
  const { d, limiterLog } = deps(fetchImpl);
  const r = await gql('q', {}, d);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'http');
    assert.equal(r.status, 429);
  }
  assert.equal(calls.length, 2);
  assert.equal(limiterLog.filter((x) => x.startsWith('pause:')).length, 1);
});

test('a 5xx is retried once and then counts as provider trouble', async () => {
  resetProviderBreaker();
  const { calls, fetchImpl } = stub([{ status: 503, body: { data: null } }]);
  const { d } = deps(fetchImpl);
  const r = await gql('q', {}, { ...d, useBreaker: true });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, 'http');
    assert.equal(r.status, 503);
  }
  assert.equal(calls.length, 2);
  assert.equal(isOpen('anilist'), true);
  resetProviderBreaker();
});

test('after the breaker window passes, AniList answers again normally', async () => {
  resetProviderBreaker();
  noteProviderDown('anilist', 1);
  await new Promise((r) => setTimeout(r, 5));
  const { calls, fetchImpl } = stub([{ status: 200, body: OK_BODY }]);
  const { d } = deps(fetchImpl);
  const r = await gql('q', {}, { ...d, useBreaker: true });
  assert.ok(r.ok);
  assert.equal(calls.length, 1);
  assert.equal(isOpen('anilist'), false);
  resetProviderBreaker();
});

test('every attempt passes through the shared limiter', async () => {
  const { fetchImpl } = stub([{ status: 429, body: { data: null } }, { status: 429, body: { data: null } }]);
  const { d, limiterLog } = deps(fetchImpl);
  await gql('q', {}, d);
  assert.deepEqual(limiterLog, ['wait', 'pause:2000', 'wait']);
});

test('the connection probe reports latency and the id it reached', async () => {
  const { fetchImpl } = stub([{ status: 200, body: { data: { Media: { id: 5114, idMal: 5114 } } } }]);
  const { d } = deps(fetchImpl);
  const r = await testAnilistConnection(d);
  assert.equal(r.ok, true);
  assert.equal(r.id, 5114);
  assert.ok(typeof r.ms === 'number');
});

test('the connection probe turns a failure into readable text', async () => {
  const { fetchImpl } = stub([{ networkError: true, status: 0 }]);
  const { d } = deps(fetchImpl);
  const r = await testAnilistConnection(d);
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /network error/);
});
