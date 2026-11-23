/** app updates from GitHub Releases — where it is offered, and its words. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { errorWords, unsupportedReason } from '../core/updater';

test('offered in the Windows install and the AppImage, not from source or a non-AppImage Linux copy', () => {
  assert.equal(unsupportedReason({}, 'win32', true), '');
  assert.equal(unsupportedReason({ APPIMAGE: '/x/Sakuga.AppImage' }, 'linux', true), '');
  assert.match(unsupportedReason({}, 'linux', true), /AppImage/);
  assert.match(unsupportedReason({}, 'win32', false), /from source/);
  assert.equal(unsupportedReason({ SAKUGA_UPDATE_URL: 'http://127.0.0.1:1/' }, 'linux', false), '', 'a test feed');
});

test('errors in plain words', () => {
  assert.equal(errorWords(new Error('HttpError: 404 Not Found ... latest.yml')), 'No release is published yet.');
  assert.match(errorWords(new Error('net::ERR_INTERNET_DISCONNECTED')), /Could not reach GitHub/);
  assert.match(errorWords(new Error('sha512 checksum mismatch')), /checksum/);
});

test('releases come from the WyrdWonton/Sakuga GitHub releases only; the installer is per-user', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.deepEqual(pkg.build.publish, [{ provider: 'github', owner: 'WyrdWonton', repo: 'Sakuga', releaseType: 'release' }]);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.nsis.allowElevation, false);
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false, 'uninstalling never deletes the library');
});

test('phones cannot drive the computer’s updates', () => {
  const policy = fs.readFileSync(path.join(import.meta.dirname, '..', 'core', 'remote', 'policy.ts'), 'utf8');
  for (const c of ['update:status', 'update:check', 'update:download', 'update:install']) assert.match(policy, new RegExp(`'${c}': 'deny'`));
});
