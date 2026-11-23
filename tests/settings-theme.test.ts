/**
 * Settings store: the theme mode default, sanitizing of a
 * corrupt settings.json, and that nothing else in the store changes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSettings, saveSettings } from '../core/settings';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-settings-'));
}

test('themeMode defaults to auto (follow the OS) for a fresh install', () => {
  const dir = tmpDir();
  assert.equal(loadSettings(dir).themeMode, 'auto');
});

test('themeMode round-trips through saveSettings', () => {
  const dir = tmpDir();
  for (const mode of ['dark', 'light', 'auto'] as const) {
    saveSettings(dir, { ...loadSettings(dir), themeMode: mode });
    assert.equal(loadSettings(dir).themeMode, mode);
  }
});

test('a corrupt or hand-edited themeMode falls back to auto on load', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'settings.json');
  for (const bad of ['neon', null, 7, '', {}, 'DARK']) {
    fs.writeFileSync(
      file,
      JSON.stringify({ ...loadSettings(dir), themeMode: bad }),
      'utf8'
    );
    assert.equal(loadSettings(dir).themeMode, 'auto', `${String(bad)} -> auto`);
  }
});

test('sanitizing themeMode does not disturb the other settings', () => {
  const dir = tmpDir();
  saveSettings(dir, {
    ...loadSettings(dir),
    autoplayNext: false,
    accentColor: '#17808f',
    themeMode: 'light'
  });
  fs.writeFileSync(
    file0(dir),
    JSON.stringify({ ...loadSettings(dir), themeMode: 'neon' }),
    'utf8'
  );
  const s = loadSettings(dir);
  assert.equal(s.themeMode, 'auto');
  assert.equal(s.autoplayNext, false);
  assert.equal(s.accentColor, '#17808f');
});

function file0(dir: string): string {
  return path.join(dir, 'settings.json');
}
