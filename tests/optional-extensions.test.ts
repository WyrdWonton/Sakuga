/**
 * Bundled site extensions must be OPTIONAL (spec 1.2): the app works with
 * only the mock present, even when registry.json still references the
 * absent anikoto/reanime folders.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';

// this harness relies on the mock fixture loading.
process.env.SAKUGA_ENABLE_MOCK = '1';

const MINIMAL_EXT = `
module.exports = {
  metadata: { id: 'mock', name: 'Mock Source', version: '1.0.0', baseUrl: 'https://mock.example' },
  async search() { return []; },
  async getDetails(id) { return { error: true, message: 'nope: ' + id }; },
  async getEpisodes() { return []; },
  async getServers() { return []; },
  async getStream() { return { error: true, message: 'nope' }; }
};
`;

function tmp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `sakuga-opts-${name}-`));
}

test('loader works when bundled site extension folders are absent', () => {
  const root = tmp('root');
  // Only the mock folder exists...
  const mockDir = path.join(root, 'mock');
  fs.mkdirSync(mockDir, { recursive: true });
  fs.writeFileSync(path.join(mockDir, 'index.js'), MINIMAL_EXT);
  // ...but registry.json still lists the missing site extensions.
  fs.writeFileSync(
    path.join(root, 'registry.json'),
    JSON.stringify({
      extensions: [
        { folder: 'mock', enabled: true },
        { folder: 'reanime', enabled: true, name: 'ReAnime.to', version: '1.0.0' },
        { folder: 'anikoto', enabled: true, name: 'Anikoto', version: '1.0.0' }
      ]
    })
  );

  let report;
  assert.doesNotThrow(() => {
    report = loadExtensions(root, 5000);
  });
  // The mock loads fine; the missing ones are simply not loaded.
  const ids = report.loaded.map((e) => e.metadata.id);
  assert.deepEqual(ids, ['mock']);
  assert.equal(Object.keys(report.failures).length, 0);
  // The registry keeps the missing entries (UI can still show/toggle them).
  const folders = report.registry.map((e) => e.folder).sort();
  assert.deepEqual(folders, ['anikoto', 'mock', 'reanime']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('loader works when the extensions root has only site extensions missing', () => {
  const root = tmp('empty');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'registry.json'),
    JSON.stringify({
      extensions: [
        { folder: 'reanime', enabled: true },
        { folder: 'anikoto', enabled: true }
      ]
    })
  );
  let report;
  assert.doesNotThrow(() => {
    report = loadExtensions(root, 5000);
  });
  assert.equal(report.loaded.length, 0);
  assert.equal(Object.keys(report.failures).length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});
