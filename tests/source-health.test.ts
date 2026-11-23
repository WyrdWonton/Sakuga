/**
 * Step 14a: pure source-health classifier, rolling last-20 window, and the
 * "Test this source" probe. Fully offline: fake extensions, no electron.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySourceHealth,
  extensionStats,
  recordExtensionCall,
  resetExtensionStats,
  sourceHealthReport
} from '../core/extensions/stats';
import { PROBE_QUERY, probeExtension } from '../core/extensions/probe';
import type { LoadedExtension } from '../core/extensions/loader';
import type { AnimeEntry, Result } from '../shared/extension-api';

const HOUR = 3600_000;

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

test('classifySourceHealth: gray without any calls', () => {
  assert.equal(classifySourceHealth([], null, Date.now()), 'gray');
});

test('classifySourceHealth: green at 90%+ with a recent success', () => {
  const recent = [...Array(18).fill(true), false, false]; // 90%
  assert.equal(
    classifySourceHealth(recent, isoAgo(60_000), Date.now()),
    'green'
  );
});

test('classifySourceHealth: yellow between 50% and 90%', () => {
  const now = Date.now();
  const eightyfive = [...Array(17).fill(true), false, false];
  assert.equal(classifySourceHealth(eightyfive, isoAgo(60_000), now), 'yellow');
  const half = [...Array(10).fill(true), ...Array(10).fill(false)];
  assert.equal(classifySourceHealth(half, isoAgo(60_000), now), 'yellow');
});

test('classifySourceHealth: red below 50% or with no success in 24h', () => {
  const now = Date.now();
  const low = [...Array(9).fill(true), ...Array(11).fill(false)]; // 45%
  assert.equal(classifySourceHealth(low, isoAgo(60_000), now), 'red');
  // 100% recent success, but the last success was 25h ago.
  const stale = Array(20).fill(true);
  assert.equal(classifySourceHealth(stale, isoAgo(25 * HOUR), now), 'red');
  // Calls recorded but no success at all.
  const never = Array(20).fill(false);
  assert.equal(classifySourceHealth(never, null, now), 'red');
});

test('rolling window keeps the last 20 outcomes, oldest first', () => {
  resetExtensionStats();
  for (let i = 0; i < 25; i++) {
    recordExtensionCall('win', 'search', 10, i >= 5);
  }
  const s = extensionStats()['win'];
  assert.ok(s, 'stats for win');
  assert.equal(s.calls, 25);
  assert.equal(s.errors, 5);
  assert.equal(s.recent.length, 20);
  assert.equal(
    s.recent.filter(Boolean).length,
    20,
    'only the ok tail remains in the window'
  );
  resetExtensionStats();
});

test('window order is oldest-first and mixed outcomes survive', () => {
  resetExtensionStats();
  const pattern = [true, false, true, false, true];
  for (let i = 0; i < 22; i++) {
    recordExtensionCall('ord', 'search', 5, pattern[i % 5]);
  }
  const s = extensionStats()['ord'];
  const expected: boolean[] = [];
  for (let i = 2; i < 22; i++) expected.push(pattern[i % 5]);
  assert.deepEqual(s.recent, expected);
  resetExtensionStats();
});

test('sourceHealthReport combines the window with the classifier', () => {
  resetExtensionStats();
  recordExtensionCall('ok', 'search', 10, true);
  recordExtensionCall('bad', 'search', 10, false, 'search exploded');
  const rep = sourceHealthReport(Date.now());
  assert.equal(rep['ok'].status, 'green');
  assert.equal(rep['ok'].successRate, 1);
  assert.equal(rep['ok'].calls, 1);
  assert.equal(rep['bad'].status, 'red');
  assert.equal(rep['bad'].successRate, 0);
  assert.equal(rep['bad'].lastError, 'search exploded');
  resetExtensionStats();
});

function fakeExt(over: Partial<Record<string, unknown>> = {}): LoadedExtension {
  return {
    metadata: { id: 'fake', name: 'Fake', version: '1', baseUrl: 'https://x.test' },
    search: async (): Promise<Result<AnimeEntry[]>> => [
      { title: 'T', url: 'u', cover: 'c', id: 'i1' },
      { title: 'U', url: 'u2', cover: 'c', id: 'i2' }
    ],
    getDetails: async () => ({
      title: 'T',
      description: '',
      cover: 'c',
      genres: [],
      status: ''
    }),
    getEpisodes: async () => [],
    getServers: async () => [],
    getStream: async () => ({ url: 'u', type: 'mp4' }),
    ...over
  } as unknown as LoadedExtension;
}

test('probe: search ok counts results, getLatest probed when present', async () => {
  const ext = fakeExt({
    getLatest: async (): Promise<Result<AnimeEntry[]>> => [
      { title: 'L', url: 'u', cover: 'c', id: 'l1' }
    ]
  });
  const r = await probeExtension(ext);
  assert.equal(r.search.ok, true);
  assert.equal(r.search.error, null);
  assert.equal(r.search.count, 2);
  assert.ok(r.search.ms >= 0);
  assert.ok(r.getLatest, 'getLatest leg present');
  assert.equal(r.getLatest.ok, true);
  assert.equal(r.getLatest.count, 1);
});

test('probe: missing getLatest yields a null leg', async () => {
  const r = await probeExtension(fakeExt());
  assert.equal(r.search.ok, true);
  assert.equal(r.getLatest, null);
});

test('probe: search errors are captured with the message', async () => {
  const ext = fakeExt({
    search: async (): Promise<Result<AnimeEntry[]>> => ({
      error: true,
      message: 'search exploded'
    })
  });
  const r = await probeExtension(ext);
  assert.equal(r.search.ok, false);
  assert.match(r.search.error ?? '', /search exploded/);
  assert.equal(r.search.count, null);
});

test('probe: search leg receives the probe query', async () => {
  let seen: string | null = null;
  const ext = fakeExt({
    search: async (q: string): Promise<Result<AnimeEntry[]>> => {
      seen = q;
      return [];
    }
  });
  await probeExtension(ext);
  assert.equal(seen, PROBE_QUERY);
});
