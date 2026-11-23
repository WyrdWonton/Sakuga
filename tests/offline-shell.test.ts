/** the installed phone app's file list and its service worker. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { offlineManifest, staticCacheControl } from '../core/remote/server';

test('the file list names every app file (not maps, not the worker) and its version follows changes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-shell-'));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'index.html'), '<html>');
  fs.writeFileSync(path.join(root, 'assets', 'a.js'), 'x');
  fs.writeFileSync(path.join(root, 'assets', 'a.js.map'), '{}');
  fs.writeFileSync(path.join(root, 'sw.js'), '//');
  const a = offlineManifest(root);
  assert.deepEqual(a.files, ['/assets/a.js', '/index.html']);
  fs.writeFileSync(path.join(root, 'assets', 'a.js'), 'xy');
  assert.notEqual(offlineManifest(root).version, a.version);
});

test('the worker and the page are never cached by the browser itself', () => {
  assert.equal(staticCacheControl('/sw.js'), 'no-cache');
  assert.equal(staticCacheControl('/index.html'), 'no-cache');
});

test('the worker leaves the API, streams and downloads to the network, and keeps its version apart', () => {
  const sw = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'public', 'sw.js'), 'utf8');
  for (const p of ['/api/', '/proxy/', '/local/', '/cover/']) assert.ok(sw.includes(`'${p}'`), p);
  assert.match(sw, /const META = 'sakuga-meta'/, 'the version record is not under the prefix the cleanup deletes');
});
