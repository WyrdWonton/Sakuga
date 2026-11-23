/**
 * LIVE-network tests for the optional getLatest() extension method.
 * These hit the real sites and are NOT part of `npm test` (which must stay
 * offline-safe). Run them with:  npm run test:live
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadExtensions } from '../../core/extensions/loader';
import path from 'node:path';

function getExt(id: string) {
  const root = path.join(__dirname, '..', '..', 'extensions');
  const report = loadExtensions(root, 30000);
  const ext = report.loaded.find((e) => e.metadata.id === id);
  if (!ext) {
    throw new Error(id + ' not loaded: ' + JSON.stringify(report.failures));
  }
  return ext;
}

function assertEntries(arr: unknown, min: number): any[] {
  const a = arr as any;
  assert.equal(a.error, undefined, `unexpected error: ${a.message}`);
  assert.ok(Array.isArray(a) && a.length >= min, `expected >= ${min} entries`);
  for (const e of a) {
    assert.ok(typeof e.title === 'string' && e.title.length > 0, 'title');
    assert.ok(typeof e.id === 'string' && e.id.length > 0, 'id');
    assert.ok(
      typeof e.url === 'string' && e.url.startsWith('https://'),
      'url must be an absolute https link'
    );
    assert.ok(
      typeof e.cover === 'string' && e.cover.startsWith('https://'),
      'cover must be an absolute https url'
    );
  }
  return a;
}

test('anikoto getLatest: page 1 is a full page of entries; page 2 advances', async () => {
  const ext = getExt('anikoto');
  assert.equal(typeof ext.getLatest, 'function');
  const p1 = assertEntries(await ext.getLatest!(1), 6);
  const p2 = assertEntries(await ext.getLatest!(2), 6);
  const ids1 = new Set(p1.map((e) => e.id));
  assert.ok(
    p2.some((e) => !ids1.has(e.id)),
    'page 2 should introduce at least one entry not on page 1'
  );
});

test('anikoto getLatest entry resolves through details + episodes (id wiring)', async () => {
  const ext = getExt('anikoto');
  const p1 = assertEntries(await ext.getLatest!(1), 1);
  const e = p1[0];
  const d = await ext.getDetails(e.id);
  assert.equal(
    (d as any).error,
    undefined,
    `details for latest entry: ${(d as any).message}`
  );
  assert.ok((d as any).title.length > 0);
  const eps = await ext.getEpisodes(e.id);
  assert.equal(
    (eps as any).error,
    undefined,
    `episodes for latest entry: ${(eps as any).message}`
  );
  assert.ok((eps as any[]).length > 0, 'expected at least one episode');
});

test('reanime getLatest: new-on-site page; page 2 is empty (single page)', async () => {
  const ext = getExt('reanime');
  assert.equal(typeof ext.getLatest, 'function');
  const p1 = assertEntries(await ext.getLatest!(1), 6);
  assert.equal(new Set(p1.map((e) => e.id)).size, p1.length, 'ids must be unique');
  const p2 = await ext.getLatest!(2);
  assert.deepEqual(p2, []);
});

test('reanime getLatest entry resolves through details (id wiring)', async () => {
  const ext = getExt('reanime');
  const p1 = assertEntries(await ext.getLatest!(1), 1);
  const e = p1[0];
  assert.ok(e.url.startsWith('https://reanime.to/anime/'), 'url shape');
  const d = await ext.getDetails(e.id);
  assert.equal(
    (d as any).error,
    undefined,
    `details for latest entry: ${(d as any).message}`
  );
  assert.ok((d as any).title.length > 0);
});
