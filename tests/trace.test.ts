/**
 * Step 10c: extension call tracing + network/MAL logging.
 * All offline: temp dirs, fake extension modules, fake fetchers.
 */
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Logger } from '../core/log/logger';
import { setNetLogger, logHttp } from '../core/net/trace';
import {
  recordExtensionCall,
  extensionStats,
  resetExtensionStats
} from '../core/extensions/stats';
import { loadExtensions, setExtensionLogger } from '../core/extensions/loader';
import {
  getMalAnimeOfficial,
  searchMalAnimeOfficial,
  setMalLogger,
  type FetchLike
} from '../core/mal/index';
import { openDb, closeDb } from '../db/db';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-10c-'));
const log = new Logger({ dataDir: tmp, flushIntervalMs: 1_000_000 });
setNetLogger(log);
setExtensionLogger(log);
setMalLogger(log);
openDb(tmp);

function writeExt(root: string, folder: string, code: string): void {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  fs.writeFileSync(path.join(root, folder, 'index.js'), code, 'utf8');
}

test('extension stats accumulate calls, errors and timings', () => {
  resetExtensionStats();
  recordExtensionCall('e1', 'search', 120, true);
  recordExtensionCall('e1', 'getStream', 300, true);
  recordExtensionCall('e1', 'getStream', 80, false, 'boom');
  const s = extensionStats().e1;
  assert.equal(s.calls, 3);
  assert.equal(s.errors, 1);
  assert.equal(s.avgMs, 167);
  assert.equal(s.lastError, 'boom');
  assert.ok(s.lastErrorAt && s.lastSuccessAt);
  resetExtensionStats();
  assert.deepEqual(extensionStats(), {});
});

test('logHttp redacts query values and levels by status', () => {
  logHttp({
    method: 'GET',
    url: 'https://api.test/a?token=abcd1234&page=2',
    status: 200,
    ms: 12
  });
  logHttp({ method: 'GET', url: 'https://api.test/b', status: 500, ms: 30 });
  logHttp({ method: 'GET', url: 'https://api.test/c', ms: 5, failure: 'socket hang up' });
  const ring = log.ring();
  const ok = ring.find((e) => e.component === 'net' && e.message.includes('/a'));
  assert.ok(ok && ok.level === 'debug');
  assert.ok(String(ok?.fields?.path).includes('token=***'));
  assert.ok(!String(ok?.fields?.path).includes('abcd1234'));
  assert.ok(
    ring.some(
      (e) => e.component === 'net' && e.level === 'warn' && e.message.includes('/b -> 500')
    )
  );
  assert.ok(
    ring.some(
      (e) =>
        e.component === 'net' && e.level === 'error' && e.message.includes('socket hang up')
    )
  );
});

test('loader traces wrapped extension calls and records stats', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-10c-ext-'));
  writeExt(
    root,
    'ok',
    `
    module.exports = {
      metadata: { id: 'ok', name: 'OK', version: '1', baseUrl: 'https://x.test' },
      async search(q, p) { return [{ title: 'A', url: 'u', cover: 'c', id: '1' }, { title: 'B', url: 'v', cover: 'd', id: '2' }]; },
      async getDetails(id) { return { title: 'A', description: '', cover: 'c', genres: [], status: 'airing' }; },
      async getEpisodes(id) { return [{ number: 1, title: 'E', id: 'e1' }]; },
      async getServers(id) { return [{ name: 'S', id: 's1' }]; },
      async getStream(id) { return { url: 'u', type: 'mp4' }; }
    };
  `
  );
  writeExt(
    root,
    'bad',
    `
    module.exports = {
      metadata: { id: 'bad', name: 'Bad', version: '1', baseUrl: 'https://y.test' },
      async search(q, p) { throw new Error('source down'); },
      async getDetails(id) { return {}; },
      async getEpisodes(id) { return []; },
      async getServers(id) { return []; },
      async getStream(id) { return { url: 'u', type: 'mp4' }; }
    };
  `
  );
  resetExtensionStats();
  const report = loadExtensions(root, 2000);
  assert.equal(report.loaded.length, 2);
  const okExt = report.loaded.find((e) => e.metadata.id === 'ok')!;
  const badExt = report.loaded.find((e) => e.metadata.id === 'bad')!;
  const okRes = (await okExt.search('x', 1)) as unknown;
  assert.ok(Array.isArray(okRes) && (okRes as unknown[]).length === 2);
  const badRes = (await badExt.search('x', 1)) as { error?: boolean; message?: string };
  assert.equal(badRes.error, true);
  assert.equal(badRes.message, 'source down');
  const stats = extensionStats();
  assert.equal(stats.ok.calls, 1);
  assert.equal(stats.bad.calls, 1);
  assert.equal(stats.bad.errors, 1);
  assert.equal(stats.bad.lastError, 'source down');
  const ring = log.ring();
  assert.ok(
    ring.some(
      (e) => e.component === 'ext' && e.level === 'debug' && e.message.includes('ext ok search ok')
    )
  );
  assert.ok(
    ring.some(
      (e) =>
        e.component === 'ext' &&
        e.level === 'error' &&
        e.message.includes('ext bad search failed') &&
        e.message.includes('source down')
    )
  );
  fs.rmSync(root, { recursive: true, force: true });
});

// The official MyAnimeList API is the only REST metadata provider left, so the
// MAL logger now sees `api.myanimelist.net` traffic (AniList is traced by the
// net tracer like any other host).
const MAL_CLIENT_ID = 'cd'.repeat(16);

test('official MAL search traces HTTP, retries and cache hits (fake fetcher)', async () => {
  let calls = 0;
  const fake: FetchLike = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 500, json: async () => ({}) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            node: {
              id: 1,
              title: 'Faketest One',
              main_picture: { large: 'https://cdn.example/1.jpg' }
            }
          }
        ]
      })
    };
  };
  const r1 = await searchMalAnimeOfficial('faketest1', MAL_CLIENT_ID, {
    fetch: fake,
    backoffMs: [1, 1]
  });
  assert.equal(r1!.length, 1);
  const ring1 = log.ring();
  const warn500 = ring1.find(
    (e) =>
      e.component === 'net' &&
      e.level === 'warn' &&
      e.fields?.host === 'api.myanimelist.net'
  );
  assert.ok(warn500);
  assert.equal(warn500?.fields?.retry, 0);
  assert.ok(typeof warn500?.fields?.rateLimitWaitMs === 'number');
  assert.ok(
    ring1.some(
      (e) =>
        e.component === 'net' && e.fields?.status === 200 && e.fields?.retry === 1
    )
  );

  // A second by-id lookup is served from cache — no extra HTTP call.
  let byId = 0;
  const fakeId: FetchLike = async () => {
    byId++;
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 59730, title: 'Cached One', main_picture: { large: 'https://cdn.example/c.jpg' } })
    };
  };
  const first = await getMalAnimeOfficial(59730, MAL_CLIENT_ID, { fetch: fakeId, backoffMs: [1, 1] });
  assert.equal(first!.malId, 59730);
  const before = byId;
  const second = await getMalAnimeOfficial(59730, MAL_CLIENT_ID, { fetch: fakeId, backoffMs: [1, 1] });
  assert.equal(byId, before, 'cache hit costs no request');
  assert.equal(second!.title, 'Cached One');
  assert.ok(
    log.ring().some((e) => e.component === 'mal' && e.message.includes('cache hit anime:v2:59730'))
  );
});

test('logHttp path has a single ? before the query (no ??)', () => {
  logHttp({
    method: 'GET',
    url: 'https://api.test/xx?sfw=true&limit=25&page=1',
    status: 200,
    ms: 1
  });
  const e = log.ring().find((r) => r.component === 'net' && r.message.includes('/xx'));
  const p = String(e?.fields?.path ?? '');
  assert.ok(p.startsWith('/xx?'), 'path was: ' + p);
  assert.ok(!p.includes('??'), 'double ? in path: ' + p);
});

test('cleanup', () => {
  log.close();
  closeDb();
});
