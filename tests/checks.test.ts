import test from 'node:test';
import assert from 'node:assert/strict';
import { runNetworkChecks, lastNetworkChecks, resetNetworkChecks } from '../core/diagnostics/checks';
import type { LoadedExtension } from '../core/extensions/loader';
import type { FetchOptions, FetchResult } from '../core/net/fetcher';
import type { NetworkCheckResult } from '../shared/diagnostics';
import { noteProviderDown, resetProviderBreaker } from '../core/net/provider-health';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeExt(id: string, opts: { latest?: boolean; fail?: string; slowMs?: number } = {}): LoadedExtension {
  const e: Record<string, unknown> = {
    metadata: { id, name: id, version: '1.0.0' },
    search: async () => {
      if (opts.slowMs) await sleep(opts.slowMs);
      if (opts.fail) return { error: true, message: opts.fail };
      return [{ id: 'a1', title: 'One' }];
    },
    getDetails: async () => ({ error: true, message: 'n/a' }),
    getEpisodes: async () => [{ error: true, message: 'n/a' }],
    getServers: async () => [{ error: true, message: 'n/a' }],
    getStream: async () => ({ error: true, message: 'n/a' })
  };
  if (opts.latest) {
    e.getLatest = async () => {
      if (opts.slowMs) await sleep(opts.slowMs);
      if (opts.fail) return { error: true, message: opts.fail };
      return [{ id: 'a1', title: 'One' }, { id: 'a2', title: 'Two' }, { id: 'a3', title: 'Three' }];
    };
  }
  return e as unknown as LoadedExtension;
}

function fakeFetch(
  respond: (url: string, opts: FetchOptions) => Partial<FetchResult> | Error
): (url: string, opts?: FetchOptions) => Promise<FetchResult> {
  const calls: Array<{ url: string; opts: FetchOptions }> = [];
  const fn = async (url: string, opts: FetchOptions = {}): Promise<FetchResult> => {
    calls.push({ url, opts });
    const r = respond(url, opts);
    if (r instanceof Error) throw r;
    return { status: 200, headers: {}, body: '', ...r };
  };
  (fn as unknown as { calls: typeof calls }).calls = calls;
  return fn;
}

const clientId = 'ab'.repeat(16);

test('extension checks: getLatest preferred, search fallback, errors and timeout', async () => {
  resetNetworkChecks();
  const fetch = fakeFetch(() => ({ body: '{"data":[]}' }));
  const results = await runNetworkChecks({
    extensions: [
      fakeExt('latest-ok', { latest: true }),
      fakeExt('search-ok'),
      fakeExt('bad', { latest: true, fail: 'source down' }),
      fakeExt('slow', { slowMs: 300 })
    ],
    malClientId: null,
    fetch,
    timeoutMs: 100
  });
  const byName = Object.fromEntries(results.map((r) => [r.name, r]));
  assert.equal(byName['latest-ok'].ok, true);
  assert.equal(byName['latest-ok'].count, 3);
  assert.equal(byName['search-ok'].ok, true);
  assert.equal(byName['search-ok'].count, 1);
  assert.equal(byName.bad.ok, false);
  assert.equal(byName.bad.error, 'source down');
  assert.equal(byName.slow.ok, false);
  assert.match(byName.slow.error ?? '', /timed out/);
  // MAL is skipped without a Client ID; AniList always runs (no credentials).
  assert.ok(!results.some((r) => r.name === 'mal'));
  assert.ok(results.some((r) => r.name === 'anilist'));
  assert.ok(lastNetworkChecks() === results);
});

test('anilist and MAL checks report status, count and errors', async () => {
  const fetch = fakeFetch((url) => {
    if (url.startsWith('https://graphql.anilist.co'))
      return { body: '{"data":{"Media":{"id":5114,"idMal":5114}}}' };
    if (url.startsWith('https://api.myanimelist.net'))
      return { status: 503, body: 'busy' };
    return { body: '{}' };
  });
  const results = await runNetworkChecks({
    extensions: [],
    malClientId: clientId,
    fetch,
    timeoutMs: 1000
  });
  const anilist = results.find((r) => r.name === 'anilist');
  const mal = results.find((r) => r.name === 'mal');
  assert.ok(anilist && anilist.ok && anilist.status === 200 && anilist.count === 1);
  assert.ok(mal && !mal.ok && mal.status === 503);
  assert.match(mal.error ?? '', /HTTP 503/);
  // MAL request carries the Client ID header only.
  const calls = (fetch as unknown as { calls: Array<{ url: string; opts: FetchOptions }> }).calls;
  const malCall = calls.find((c) => c.url.startsWith('https://api.myanimelist.net'));
  assert.equal(malCall?.opts.headers?.['X-MAL-CLIENT-ID'], clientId);
  assert.ok(!JSON.stringify(results).includes(clientId));
  // AniList is a GraphQL POST: a query body, JSON content type, no credentials.
  const alCall = calls.find((c) => c.url.startsWith('https://graphql.anilist.co'));
  assert.ok(alCall);
  assert.equal(alCall!.opts.method, 'POST');
  assert.match(alCall!.opts.body ?? '', /Media\(id/);
  assert.ok(!JSON.stringify(alCall!.opts.headers ?? {}).includes(clientId));
});

test('checks run in parallel, not sequentially', async () => {
  const fetch = fakeFetch(() => ({ body: '{"data":[]}' }));
  const exts = [0, 1, 2].map((i) => fakeExt(`slow-${i}`, { slowMs: 150 }));
  const t0 = Date.now();
  const results = await runNetworkChecks({
    extensions: exts,
    malClientId: null,
    fetch,
    timeoutMs: 5000
  });
  const total = Date.now() - t0;
  const extResults = results.filter((r) => r.kind === 'extension');
  assert.equal(extResults.length, 3);
  assert.ok(extResults.every((r) => r.ms >= 100));
  assert.ok(total < 400, `expected parallel run, took ${total} ms`);
  resetNetworkChecks();
  assert.equal(lastNetworkChecks(), null);
});

test('provider rows are labelled, and the breaker state is shown next to the probe', async () => {
  resetNetworkChecks();
  const fetch = fakeFetch((url) =>
    url.includes('graphql.anilist.co')
      ? { body: '{"data":{"Media":{"id":1}}}' }
      : { body: '{"data":[]}' }
  );
  const results = await runNetworkChecks({
    extensions: [],
    malClientId: clientId,
    fetch,
    timeoutMs: 3000
  });
  const anilist = results.find((r) => r.name === 'anilist')!;
  const mal = results.find((r) => r.name === 'mal')!;
  assert.equal(anilist.label, 'AniList (default provider)');
  assert.equal(mal.label, 'MyAnimeList official API');
  // Nothing failed, so no provider is being skipped.
  assert.equal(anilist.breakerDownUntil, undefined);
  assert.equal(mal.breakerDownUntil, undefined);

  noteProviderDown('anilist', 60_000);
  try {
    const second = await runNetworkChecks({
      extensions: [],
      malClientId: clientId,
      fetch,
      timeoutMs: 3000
    });
    const a2 = second.find((r) => r.name === 'anilist')!;
    // The probe itself still passes — the app just refuses to use it for a while.
    assert.equal(a2.ok, true);
    assert.ok(a2.breakerDownUntil! > Date.now() + 30_000);
    assert.equal(second.find((r) => r.name === 'mal')!.breakerDownUntil, undefined);
  } finally {
    resetProviderBreaker('anilist');
  }
});
