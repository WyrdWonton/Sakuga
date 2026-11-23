/**
 * Storing an extension file (Install from URL, repositories): a file that
 * does not load is removed again; one the user turned off is kept.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installSnapshot, type AppContext } from '../core/ipc';
import { loadExtensions } from '../core/extensions/loader';
import { setExtensionEnabled } from '../core/extensions/registry';
import { readUserRegistry } from '../core/extensions/user-extensions';

const src = (v: string, extra = '') =>
  `module.exports = { metadata: { id: 'snap', name: 'Snap', version: '${v}', baseUrl: 'https://snap.example' }, search: async () => [], getDetails: async () => ({}), getEpisodes: async () => [], getServers: async () => [], getStream: async () => ({ error: true, message: 'x' }) };${extra}`;

function ctxFor(dataDir: string): AppContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-snap-root-'));
  const ctx = { dataDirPath: dataDir, extensionsRoot: root, byId: new Map(), mangaById: new Map(), failures: {}, registry: [] } as unknown as AppContext;
  ctx.applyReport = (r: ReturnType<typeof loadExtensions>) => {
    ctx.byId.clear();
    ctx.mangaById.clear();
    for (const e of r.loaded) ctx.byId.set(e.metadata.id, e);
    for (const e of r.manga) ctx.mangaById.set(e.metadata.id, e);
    ctx.failures = r.failures;
    ctx.registry = r.registry;
  };
  return ctx;
}

test('an update to a turned-off extension is kept (off, not broken)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-snap-'));
  const ctx = ctxFor(dir);
  installSnapshot(ctx, { fileContents: src('1.0.0'), sourceUrl: 'u', rawUrl: 'u' });
  assert.ok(ctx.byId.has('snap'));
  setExtensionEnabled(dir, 'snap', false);
  ctx.applyReport!(loadExtensions(ctx.extensionsRoot, 30000, dir));
  installSnapshot(ctx, { fileContents: src('1.0.1'), sourceUrl: 'u', rawUrl: 'u' });
  assert.equal(readUserRegistry(dir).find((m) => m.id === 'snap')?.version, '1.0.1');
});

test('a file that fails to load is removed again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-snap-'));
  const ctx = ctxFor(dir);
  // loads for the metadata check, then fails the loader's validation (no methods)
  assert.throws(() => installSnapshot(ctx, { fileContents: "module.exports = { metadata: { id: 'snap', name: 'Snap', version: '1' } };", sourceUrl: 'u', rawUrl: 'u' }), /failed to load/);
  assert.equal(readUserRegistry(dir).length, 0);
});
