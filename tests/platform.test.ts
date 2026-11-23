/**
 * Platform path-logic tests. The OS and env are passed in as
 * parameters, so all branches run on any machine.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import {
  baseDataDir,
  dataDir,
  legacyDataDir,
  type PlatformEnv
} from '../core/platform';

function env(
  platform: PlatformEnv['platform'],
  vars: Record<string, string> = {},
  homedir = '/home/user'
): PlatformEnv {
  return { platform, env: vars, homedir };
}

test('linux: XDG_CONFIG_HOME wins, ~/.config fallback', () => {
  assert.equal(
    baseDataDir(env('linux', { XDG_CONFIG_HOME: '/custom/cfg' })),
    '/custom/cfg'
  );
  assert.equal(
    baseDataDir(env('linux', {})),
    path.join('/home/user', '.config')
  );
});

test('darwin: ~/Library/Application Support', () => {
  assert.equal(
    baseDataDir(env('darwin', {})),
    path.join('/home/user', 'Library', 'Application Support')
  );
});

test('win32: %APPDATA% with USERPROFILE fallback', () => {
  assert.equal(
    baseDataDir(env('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })),
    'C:\\Users\\u\\AppData\\Roaming'
  );
  const fallback = baseDataDir(
    env('win32', { USERPROFILE: 'C:\\Users\\u' })
  );
  assert.equal(
    fallback,
    path.join('C:\\Users\\u', 'AppData', 'Roaming')
  );
});

test('dataDir: <base>/Sakuga, SAKUGA_DATA_DIR overrides everywhere', () => {
  assert.equal(
    dataDir(env('linux', { XDG_CONFIG_HOME: '/cfg' })),
    path.join('/cfg', 'Sakuga')
  );
  for (const p of ['linux', 'darwin', 'win32'] as const) {
    assert.equal(
      dataDir(env(p, { SAKUGA_DATA_DIR: '/override/dir' })),
      '/override/dir'
    );
  }
});

test('legacyDataDir: <base>/WonWonAnime', () => {
  assert.equal(
    legacyDataDir(env('linux', {})),
    path.join('/home/user', '.config', 'WonWonAnime')
  );
  assert.equal(
    legacyDataDir(env('win32', { APPDATA: 'C:\\a' })),
    path.join('C:\\a', 'WonWonAnime')
  );
});
