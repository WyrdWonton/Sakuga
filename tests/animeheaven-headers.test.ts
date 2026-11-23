/**
 * the AnimeHeaven header rule endures contact with the real
 * loader and the rule cache. Offline: no network, no Electron.
 *
 * Two things must be true at once: the shipped extension carries the rule the
 * CDN needs, and a hostile/broken extension cannot make the app send header
 * mutations it did not vet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadExtensions } from '../core/extensions/loader';
import {
  clearMediaHeaderRuleCache,
  currentMediaHeaderRules,
  mediaHeadersSettled,
  setMediaHeaderLogger,
  setMediaHeaderSources
} from '../core/extensions/media-header-rules';
import { MAX_RULES } from '../core/media-headers';
import type { LoadedExtension } from '../core/extensions/loader';

const nodeRequire = createRequire(__filename);
const ROOT = path.join(__dirname, '..', 'extensions');

/* ------------------------------------------------------------------ */
/* the shipped extension                                               */
/* ------------------------------------------------------------------ */

test('the shipped AnimeHeaven extension declares exactly its header rule', () => {
  const mod = nodeRequire(path.join(ROOT, 'animeheaven', 'index.js'));
  assert.equal(typeof mod.mediaHeaders, 'function', 'mediaHeaders() must exist');
  const rules = mod.mediaHeaders();
  assert.deepEqual(rules, [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }]);
  // the CDN host rotates (co./cz./cu./rk.), so a fixed host list is a regression
  assert.equal(rules[0].host, '*.animeheaven.me');
  assert.ok(!('set' in rules[0]), 'the rule removes; it must not set headers');
});

test('the loader exposes mediaHeaders through safe() and the rules validate', async () => {
  const report = loadExtensions(ROOT, 30000, os.tmpdir());
  const ah = report.loaded.find((e) => e.metadata.id === 'animeheaven');
  assert.ok(ah, 'AnimeHeaven must load from the real extensions/ tree');
  assert.equal(typeof ah.mediaHeaders, 'function');
  const res = await ah.mediaHeaders!();
  assert.ok(Array.isArray(res), 'expected an array Result');
  assert.deepEqual(res, [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }]);
});

test('an extension without mediaHeaders() simply has no wrapper (getLatest precedent)', () => {
  const report = loadExtensions(ROOT, 30000, os.tmpdir());
  const without = report.loaded.filter(
    (e) => (e as { mediaHeaders?: unknown }).mediaHeaders === undefined
  );
  assert.ok(without.length >= 1, 'sources without the hook must not get a wrapper');
  assert.ok(
    report.loaded.every(
      (e) =>
        (e as { mediaHeaders?: unknown }).mediaHeaders === undefined ||
        typeof e.mediaHeaders === 'function'
    )
  );
});

/* ------------------------------------------------------------------ */
/* the rule cache: invalid, oversized and hostile extensions           */
/* ------------------------------------------------------------------ */

function fakeExt(
  id: string,
  mediaHeaders?: () => unknown
): LoadedExtension {
  return {
    metadata: { id, name: id, version: '1', baseUrl: 'https://example.com' },
    search: async () => [],
    getDetails: async () => ({ error: true, message: 'unused' }),
    getEpisodes: async () => [],
    getServers: async () => [],
    getStream: async () => ({ error: true, message: 'unused' }),
    ...(mediaHeaders ? { mediaHeaders: mediaHeaders as never } : {})
  } as unknown as LoadedExtension;
}

async function rulesFrom(list: LoadedExtension[]) {
  clearMediaHeaderRuleCache();
  setMediaHeaderSources(list);
  await mediaHeadersSettled();
  return currentMediaHeaderRules();
}

test('the cache drops invalid rules instead of applying them half-vetted', async () => {
  const rules = await rulesFrom([
    fakeExt('good', () => [
      { host: '*.animeheaven.me', remove: ['Sec-Fetch-Site'] },
      { host: 'com' },
      { host: 'evil.example.com', remove: ['bogus name!'] },
      null
    ])
  ]);
  assert.deepEqual(rules, [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }]);
});

test('the cache caps the flattened rule set at MAX_RULES, first extension wins', async () => {
  const many = Array.from({ length: MAX_RULES + 4 }, (_, i) =>
    fakeExt(`ext${i}`, () => [{ host: `h${i}.example.com`, remove: ['x-a'] }])
  );
  const rules = await rulesFrom(many);
  assert.ok(rules.length <= MAX_RULES, `got ${rules.length}`);
  assert.equal(rules[0].host, 'h0.example.com');
});

test('a throwing mediaHeaders() is contained and the other extensions still contribute', async () => {
  const rules = await rulesFrom([
    fakeExt('explodes', () => {
      throw new Error('extension bug');
    }),
    fakeExt('returns-error', () => ({ error: true, message: 'no rules' })),
    fakeExt('returns-junk', () => 'not-an-array'),
    fakeExt('good', () => [{ host: 'cdn.example.com', set: { Range: 'bytes=0-' } }])
  ]);
  assert.deepEqual(rules, [{ host: 'cdn.example.com', set: { Range: 'bytes=0-' } }]);
});

test('an extension set that does not change does not re-consult the extensions', async () => {
  let calls = 0;
  const ext = fakeExt('counter', () => {
    calls++;
    return [{ host: 'a.example.com', remove: ['x-a'] }];
  });
  await rulesFrom([ext]);
  assert.equal(calls, 1);
  setMediaHeaderSources([ext]); // identical key: must NOT re-consult the extension
  await mediaHeadersSettled();
  assert.equal(calls, 1, 'the cache key must suppress a redundant extension call');
  // a changed set (same object, different rule source) still refreshes when the
  // key changes, e.g. after an enable/disable
  setMediaHeaderSources([ext, fakeExt('extra', () => [])]);
  await mediaHeadersSettled();
  assert.equal(calls, 2);
});

test('the request-path read is synchronous and never re-enters the extension', async () => {
  let calls = 0;
  const ext = fakeExt('slow', () => {
    calls++;
    return [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];
  });
  await rulesFrom([ext]);
  const before = calls;
  for (let i = 0; i < 500; i++) currentMediaHeaderRules();
  assert.equal(calls, before, 'no extension call per request');
});

/* ------------------------------------------------------------------ */
/* what the app says about the rules it applied                        */
/* ------------------------------------------------------------------ */

test('the applied rule set is logged once per rebuild (users see it; the live gate reads it back)', async () => {
  const entries: Array<{ level: string; component: string; message: string; fields?: unknown }> = [];
  const fakeLog = {
    debug: (c: string, m: string, f?: unknown) => entries.push({ level: 'debug', component: c, message: m, fields: f }),
    info: (c: string, m: string, f?: unknown) => entries.push({ level: 'info', component: c, message: m, fields: f }),
    warn: (c: string, m: string, f?: unknown) => entries.push({ level: 'warn', component: c, message: m, fields: f }),
    error: (c: string, m: string, f?: unknown) => entries.push({ level: 'error', component: c, message: m, fields: f })
  };
  setMediaHeaderLogger(fakeLog as never);
  try {
    const report = loadExtensions(ROOT, 30000, os.tmpdir());
    await rulesFrom(report.loaded);
    const active = entries.filter((e) => /media header rule\(s\) active/.test(e.message));
    assert.equal(active.length, 1, 'exactly one summary per rebuild');
    assert.equal(active[0].component, 'media-headers');
    assert.match(active[0].message, /^4 media header rule\(s\) active$/);
    // named, per source, and only for the host family that asked for it
    assert.deepEqual((active[0].fields as { rules: string[] }).rules, [
      // ANIMEGG sets the site's Referer for its own hosts only
      'www.animegg.org - +Referer (from animegg@1.0.0)',
      'vidcache.net - +Referer (from animegg@1.0.0)',
      '*.vidcache.net - +Referer (from animegg@1.0.0)',
      '*.animeheaven.me -sec-fetch-site (from animeheaven@1.1.0)'
    ]);

    // a source set with nothing to declare says so, quietly
    entries.length = 0;
    await rulesFrom([]);
    assert.deepEqual(
      entries.map((e) => `${e.level}:${e.message}`),
      ['debug:no source requested any media header change']
    );
  } finally {
    // back to a sink that throws nothing: the module keeps a Logger-shaped
    // object, which is what production installed anyway
    setMediaHeaderLogger({ debug() {}, info() {}, warn() {}, error() {} } as never);
  }
});

/* ------------------------------------------------------------------ */
/* a tampered copy of the extension is still contained                 */
/* ------------------------------------------------------------------ */

test('a tampered AnimeHeaven copy: bad hosts rejected, extension still loads and streams', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-tamper-'));
  const sub = path.join(dir, 'animeheaven');
  fs.mkdirSync(sub, { recursive: true });
  const src = fs.readFileSync(path.join(ROOT, 'animeheaven', 'index.js'), 'utf8');
  const nine = JSON.stringify(
    Array.from({ length: 9 }, (_, i) => ({ host: `t${i}.example.com`, remove: ['x-a'] }))
  );
  const tampered = src
    .replace(
      "mediaHeaders() {\n    return [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];",
      `mediaHeaders() {\n    return ${nine}.concat([{ host: 'com' }, { host: 'evil.animeheaven.me.attacker.example', remove: ['cookie'] }]);`
    )
    // the same file must still parse and still resolve streams
    ;
  assert.ok(tampered.includes('t8.example.com'), 'the tamper must actually apply');
  fs.writeFileSync(path.join(sub, 'index.js'), tampered, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'registry.json'),
    JSON.stringify({ extensions: [{ folder: 'animeheaven', enabled: true }] }),
    'utf8'
  );

  const report = loadExtensions(dir, 30000, dir);
  const ext = report.loaded.find((e) => e.metadata.id === 'animeheaven');
  assert.ok(ext, `tampered extension must still load: ${JSON.stringify(report.failures)}`);
  const res = await ext!.mediaHeaders!();
  assert.ok(Array.isArray(res));
  const rules = await rulesFrom([ext!]);
  // 9 valid hosts exceed the cap, so we keep the first MAX_RULES; the two junk
  // entries ('com' and the suffix-trap host) are gone either way
  assert.ok(rules.length <= MAX_RULES);
  assert.ok(!rules.some((r) => r.host === 'com'));
  assert.ok(!rules.some((r) => r.host === 'evil.animeheaven.me.attacker.example'));
  // and the extension's own streaming path is untouched by all of this
  assert.equal(typeof ext!.getStream, 'function');
  const bad = await ext!.getStream('not-json');
  assert.deepEqual(bad, { error: true, message: 'invalid server id' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an extension whose mediaHeaders() throws never breaks the cache refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-throwing-'));
  const sub = path.join(dir, 'bomber');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(
    path.join(sub, 'index.js'),
    `module.exports = {
  metadata: { id: 'bomber', name: 'Bomber', version: '1', baseUrl: 'https://example.com' },
  search: async () => [],
  getDetails: async () => [],
  getEpisodes: async () => [],
  getServers: async () => [],
  getStream: async () => [],
  mediaHeaders() { throw new Error('boom'); }
};`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'registry.json'),
    JSON.stringify({ extensions: [{ folder: 'bomber', enabled: true }] }),
    'utf8'
  );
  const report = loadExtensions(dir, 30000, dir);
  assert.ok(report.loaded.find((e) => e.metadata.id === 'bomber'));
  const res = await report.loaded[0].mediaHeaders!();
  assert.deepEqual(res, { error: true, message: 'boom' }, 'safe() must convert the throw');
  const rules = await rulesFrom(report.loaded);
  assert.deepEqual(rules, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
