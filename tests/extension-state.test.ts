/**
 * extension enable/disable choices live in the data directory
 * (<dataDir>/extension-state.json), never in the shipped
 * extensions/registry.json, which is read-only at runtime.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  effectiveEnabled,
  readOverrides,
  setExtensionEnabled,
  stateFile
} from '../core/extensions/registry';
import { loadExtensions } from '../core/extensions/loader';

function sha256(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/** Write a minimal loadable extension with the given id. */
function writeExt(dir: string, id: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    [
      'module.exports = {',
      `  metadata: { id: '${id}', name: '${id}', version: '1.0.0', baseUrl: 'https://${id}.test' },`,
      '  async search() { return []; },',
      "  async getDetails() { return { title: 'T', description: '', cover: '', genres: [], status: 's' }; },",
      '  async getEpisodes() { return []; },',
      '  async getServers() { return []; },',
      "  async getStream() { return { url: 'u', type: 'mp4' }; }",
      '};'
    ].join('\n')
  );
}

/** Temp extensions root: loadable mock + plain fixtures and a shipped registry. */
function makeExtRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-'));
  writeExt(path.join(root, 'mock'), 'mock');
  writeExt(path.join(root, 'plain'), 'plain');
  const reg = {
    extensions: [
      { folder: 'mock', enabled: true, name: 'Mock', version: '1.0.0' },
      { folder: 'plain', enabled: true, name: 'Plain', version: '1.0.0' },
      { folder: 'gone', enabled: true, name: 'Gone', version: '1.0.0' }
    ]
  };
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify(reg, null, 2));
  return root;
}

test('toggling writes only to the data dir; shipped registry byte-identical', () => {
  const root = makeExtRoot();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  const regFile = path.join(root, 'registry.json');
  const before = sha256(regFile);
  setExtensionEnabled(dataDir, 'mock', false);
  assert.equal(sha256(regFile), before, 'shipped registry.json must be untouched');
  const state = JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8'));
  assert.deepEqual(state, { mock: false });
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('effective state is the override when present, else the default', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  setExtensionEnabled(dataDir, 'mock', false);
  assert.equal(effectiveEnabled(dataDir, 'mock', true), false, 'override wins');
  assert.equal(effectiveEnabled(dataDir, 'gone', true), true, 'default without override');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('overrides survive a restart (fresh read of the data dir)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  setExtensionEnabled(dataDir, 'mock', false);
  setExtensionEnabled(dataDir, 'reanime', true);
  // Simulated restart: read the state fresh, no in-memory state involved.
  assert.deepEqual(readOverrides(dataDir), { mock: false, reanime: true });
  assert.equal(effectiveEnabled(dataDir, 'mock', true), false);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('missing override file falls back to shipped defaults', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  assert.ok(!fs.existsSync(stateFile(dataDir)));
  assert.deepEqual(readOverrides(dataDir), {});
  assert.equal(effectiveEnabled(dataDir, 'mock', true), true);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('corrupt override file falls back to defaults without crashing', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  fs.writeFileSync(stateFile(dataDir), '{ this is not json');
  assert.deepEqual(readOverrides(dataDir), {});
  assert.equal(effectiveEnabled(dataDir, 'mock', true), true);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('loader honors overrides and never writes the shipped registry', () => {
  const root = makeExtRoot();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-extstate-data-'));
  const regFile = path.join(root, 'registry.json');
  const before = sha256(regFile);

  // the suite runs with SAKUGA_ENABLE_MOCK=1, so the env-gated mock
  // may legitimately load next to 'plain'; assert per-extension and
  // let the count track the gate.
  const mockAllowed = process.env.SAKUGA_ENABLE_MOCK === '1';

  setExtensionEnabled(dataDir, 'plain', false);
  const off = loadExtensions(root, 1000, dataDir);
  assert.ok(
    !off.loaded.some((e) => e.metadata.id === 'plain'),
    'overridden-off extension must not load'
  );
  assert.equal(off.loaded.length, mockAllowed ? 1 : 0, 'only the env-gated mock may load');
  assert.equal(
    off.registry.find((e) => e.folder === 'plain')?.enabled,
    false,
    'report shows effective state'
  );
  assert.equal(
    off.registry.some((e) => e.folder === 'mock'),
    mockAllowed,
    'mock in the report only with SAKUGA_ENABLE_MOCK'
  );

  setExtensionEnabled(dataDir, 'plain', true);
  const on = loadExtensions(root, 1000, dataDir);
  assert.ok(
    on.loaded.some((e) => e.metadata.id === 'plain'),
    'overridden-on extension loads'
  );
  assert.equal(on.loaded.length, mockAllowed ? 2 : 1, 'plain plus the env-gated mock');
  assert.equal(
    on.registry.find((e) => e.folder === 'plain')?.enabled,
    true
  );

  assert.equal(sha256(regFile), before, 'shipped registry byte-identical after loads');
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});
