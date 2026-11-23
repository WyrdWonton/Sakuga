/**
 * Extension loader tests: discovery, validation, error isolation,
 * timeouts, and registry management.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';
import { setExtensionEnabled } from '../core/extensions/registry';

function writeExt(
  root: string,
  folder: string,
  code: string
): void {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  fs.writeFileSync(
    path.join(root, folder, 'index.js'),
    code,
    'utf8'
  );
}

test('loads a valid extension and reports metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  writeExt(
    root,
    'good',
    `
    module.exports = {
      metadata: { id: 'good', name: 'Good', version: '1', baseUrl: 'https://x.test' },
      async search(q, p) { return [{ title: 'T', url: 'u', cover: 'c', id: 'i' }]; },
      async getDetails(id) { return { title: 'T', description: 'd', cover: 'c', genres: [], status: 's' }; },
      async getEpisodes(id) { return [{ number: 1, title: 'E', id: 'e1' }]; },
      async getServers(id) { return [{ name: 'S', id: 's1' }]; },
      async getStream(id) { return { url: 'u', type: 'mp4' }; }
    };
    `
  );
  const report = loadExtensions(root, 1000);
  assert.equal(Object.keys(report.failures).length, 0, JSON.stringify(report.failures));
  assert.equal(report.loaded.length, 1);
  assert.equal(report.loaded[0].metadata.id, 'good');
  assert.equal(report.registry.length, 1);
  // the loader must never create or write registry.json
  assert.ok(!fs.existsSync(path.join(root, 'registry.json')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('broken extension does not crash loader; recorded as failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  writeExt(root, 'boom', `throw new Error('kaboom at load time');`);
  writeExt(
    root,
    'invalid',
    `module.exports = { metadata: { id: 'invalid', name: 'I' } }; // missing methods + baseUrl`
  );
  const report = loadExtensions(root, 1000);
  assert.equal(report.loaded.length, 0);
  assert.ok(report.failures['boom'], 'boom should be a failure');
  assert.ok(
    /kaboom|invalid extension/.test(report.failures['boom'] + report.failures['invalid']),
    JSON.stringify(report.failures)
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('extension methods never reject; errors become Result objects', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  writeExt(
    root,
    'thrower',
    `
    module.exports = {
      metadata: { id: 'thrower', name: 'T', version: '1', baseUrl: 'https://x.test' },
      async search() { throw new Error('search blew up'); },
      async getDetails(id) { return { error: true, message: 'nope: ' + id }; },
      async getEpisodes(id) { return []; },
      async getServers(id) { return []; },
      async getStream(id) { return { url: 'u', type: 'mp4' }; }
    };
    `
  );
  const report = loadExtensions(root, 2000);
  const ext = report.loaded.find((e) => e.metadata.id === 'thrower')!;
  const s = await ext.search('x', 1);
  assert.equal(s.error, true);
  assert.match((s as { message: string }).message, /search blew up/);
  const d = await ext.getDetails('abc');
  assert.equal(d.error, true);
  assert.match((d as { message: string }).message, /nope: abc/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('slow extension call is cut off by timeout', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  writeExt(
    root,
    'slow',
    `
    module.exports = {
      metadata: { id: 'slow', name: 'S', version: '1', baseUrl: 'https://x.test' },
      async search() { await new Promise(r => setTimeout(r, 5000)); return []; },
      async getDetails(id) { return { title: 'T', description: '', cover: '', genres: [], status: '' }; },
      async getEpisodes(id) { return []; },
      async getServers(id) { return []; },
      async getStream(id) { return { url: 'u', type: 'mp4' }; }
    };
    `
  );
  const report = loadExtensions(root, 300); // 300ms timeout
  const ext = report.loaded[0];
  const t0 = Date.now();
  const res = await ext.search('x', 1);
  const dt = Date.now() - t0;
  assert.equal(res.error, true);
  assert.match((res as { message: string }).message, /timed out/);
  assert.ok(dt < 2500, `took ${dt}ms, expected ~300ms`);
  fs.rmSync(root, { recursive: true, force: true });
});

test('disabled extensions are skipped but kept in registry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  writeExt(
    root,
    'off',
    `
    module.exports = {
      metadata: { id: 'off', name: 'Off', version: '1', baseUrl: 'https://x.test' },
      async search() { return []; }, async getDetails() { throw 0; },
      async getEpisodes() { return []; }, async getServers() { return []; },
      async getStream() { return { url: 'u', type: 'mp4' }; }
    };
    `
  );
  // user disables via the data-dir override, not the repo file
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-data-'));
  setExtensionEnabled(dataDir, 'off', false);
  const report2 = loadExtensions(root, 1000, dataDir);
  assert.equal(report2.loaded.length, 0);
  assert.equal(report2.registry.length, 1);
  assert.equal(report2.registry[0].enabled, false);
  assert.ok(!fs.existsSync(path.join(root, 'registry.json')));
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('non-extension folders are ignored', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  fs.mkdirSync(path.join(root, 'notes'));
  fs.writeFileSync(path.join(root, 'notes', 'readme.txt'), 'hi');
  const report = loadExtensions(root, 1000);
  assert.equal(report.loaded.length, 0);
  assert.equal(report.registry.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('getLatest is optional: absent extensions still load, present ones get a safe wrapper', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-test-'));
  const base = `
    metadata: { id: '__ID__', name: 'N', version: '1', baseUrl: 'https://x.test' },
    async search() { return []; },
    async getDetails() { return { title: 'T', description: '', cover: '', genres: [], status: '' }; },
    async getEpisodes() { return []; },
    async getServers() { return []; },
    async getStream() { return { url: 'u', type: 'mp4' }; }
  `;
  // extension WITHOUT getLatest — must still load, getLatest stays undefined
  writeExt(
    root,
    'nolatest',
    `module.exports = { ${base.replace('__ID__', 'nolatest')} };`
  );
  // extension WITH getLatest that throws — wrapper must convert to error Result
  writeExt(
    root,
    'withlatest',
    `module.exports = { ${base.replace('__ID__', 'withlatest')},
      async getLatest() { throw new Error('latest exploded'); } };`
  );
  const report = loadExtensions(root, 1000);
  assert.equal(Object.keys(report.failures).length, 0, JSON.stringify(report.failures));
  const no = report.loaded.find((e) => e.metadata.id === 'nolatest');
  const withIt = report.loaded.find((e) => e.metadata.id === 'withlatest');
  assert.ok(no, 'extension without getLatest must still load');
  assert.equal(no!.getLatest, undefined);
  assert.ok(withIt, 'extension with getLatest must load');
  assert.equal(typeof withIt!.getLatest, 'function');
  const res = await withIt!.getLatest!(1);
  assert.equal(res.error, true);
  assert.match((res as any).message, /latest exploded/);
  fs.rmSync(root, { recursive: true, force: true });
});

// updating a user extension = remove + install again; the new code
// must load without a restart (Node caches modules by path).
test('a reinstalled user extension loads its new code, not the cached old one', () => {
  const fsx = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const p = require('node:path') as typeof import('node:path');
  const { loadExtensions: load } = require('../core/extensions/loader');
  const data = fsx.mkdtempSync(p.join(os.tmpdir(), 'sakuga-reinstall-'));
  const bundled = fsx.mkdtempSync(p.join(os.tmpdir(), 'sakuga-bundled-'));
  const dir = p.join(data, 'extensions', 'demo');
  fsx.mkdirSync(dir, { recursive: true });
  fsx.writeFileSync(p.join(data, 'user-extensions.json'), JSON.stringify([{ id: 'demo', name: 'Demo', version: '1', sourceUrl: 'https://x/', rawUrl: 'https://x/', sha256: 'a', installedAt: 'now' }]));
  const src = (v: string) => `module.exports={metadata:{id:'demo',name:'Demo',version:'${v}',baseUrl:'https://x'},async search(){return []},async getDetails(){return {}},async getEpisodes(){return []},async getServers(){return []},async getStream(){return {}}};`;
  fsx.writeFileSync(p.join(dir, 'index.js'), src('1'));
  const a = load(bundled, 1000, data).loaded.find((e: { metadata: { id: string } }) => e.metadata.id === 'demo');
  fsx.writeFileSync(p.join(dir, 'index.js'), src('2'));
  const b = load(bundled, 1000, data).loaded.find((e: { metadata: { id: string } }) => e.metadata.id === 'demo');
  assert.equal(a?.metadata.version, '1');
  assert.equal(b?.metadata.version, '2');
});

test('SAKUGA_EXTENSIONS_DIR loads a development folder ahead of an installed copy', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-ext-root-'));
  const dev = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-ext-dev-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-ext-data-'));
  const src = (v: string) => `module.exports = { metadata: { id: 'devsrc', name: 'Dev ${v}', version: '${v}', baseUrl: 'https://x.example' }, search: async () => [], getDetails: async () => ({}), getEpisodes: async () => [], getServers: async () => [], getStream: async () => ({ error: true, message: 'x' }) };`;
  fs.mkdirSync(path.join(dev, 'devsrc'));
  fs.writeFileSync(path.join(dev, 'devsrc', 'index.js'), src('2.0.0'));
  fs.mkdirSync(path.join(data, 'extensions', 'devsrc'), { recursive: true });
  fs.writeFileSync(path.join(data, 'extensions', 'devsrc', 'index.js'), src('1.0.0'));
  fs.writeFileSync(path.join(data, 'user-extensions.json'), JSON.stringify([{ id: 'devsrc', name: 'Dev', version: '1.0.0', sourceUrl: '', rawUrl: '', sha256: '', size: 1, installedAt: 1 }]));
  const prev = process.env.SAKUGA_EXTENSIONS_DIR;
  process.env.SAKUGA_EXTENSIONS_DIR = dev;
  try {
    const report = loadExtensions(root, 30000, data);
    const got = report.loaded.filter((e) => e.metadata.id === 'devsrc');
    assert.equal(got.length, 1);
    assert.equal(got[0].metadata.version, '2.0.0');
  } finally {
    if (prev === undefined) delete process.env.SAKUGA_EXTENSIONS_DIR;
    else process.env.SAKUGA_EXTENSIONS_DIR = prev;
  }
});
