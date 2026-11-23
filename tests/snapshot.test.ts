import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { openDb, closeDb, LATEST_DB_VERSION } from '../db/db';
import {
  maskSettings,
  dataDirSizes,
  dbSnapshot,
  systemParts,
  appVersions,
  buildEnvSnapshot,
  gpuInfo
} from '../core/diagnostics/snapshot';
import { markStartup, startupTimings } from '../core/diagnostics/timings';
import { resetExtensionStats, recordExtensionCall } from '../core/extensions/stats';
import { collectRendererCapabilities } from '../ui/diagnostics-capabilities';
import type { SettingsData } from '../shared/ipc';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'sakuga-10e-'));

const settings: SettingsData = {
  defaultExtensionId: null,
  restoreLastPage: true,
  subDubPreference: 'none',
  coverCacheSizeMB: 300,
  uiScale: 100,
  reduceMotion: null,
  showTrayIcon: false,
  closeToTray: false,
  defaultServer: '',
  autoplayNext: true,
  defaultSubtitle: 'none',
  watchedThreshold: 70,
  libraryView: { sort: 'title', order: 'asc' } as never,
  accentColor: '#ff0000',
  malClientId: 'ab'.repeat(16),
  blockAdsInEmbeds: true,
  blockEmbedPopups: true,
  embedProtectionLevel: 'standard',
  clearEmbedStorageOnExit: true,
  customFilterRules: '',
  protectionOffSites: []
};

test('maskSettings masks the MAL Client ID', () => {
  const m = maskSettings(settings);
  assert.equal(m.malClientId, 'set');
  assert.equal(m.libraryView, 'set');
  assert.equal(m.autoplayNext, true);
  assert.equal(m.watchedThreshold, 70);
  assert.ok(!JSON.stringify(m).includes('ab'.repeat(16)));
  const none = maskSettings({ ...settings, malClientId: null, libraryView: null });
  assert.equal(none.malClientId, 'not set');
  assert.equal(none.libraryView, 'not set');
});

test('dataDirSizes reports files and missing dirs as null', () => {
  const dir = path.join(tmp, 'sizes');
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sakuga.sqlite'), 'x'.repeat(128));
  fs.writeFileSync(path.join(dir, 'logs', 'a.log'), 'y'.repeat(64));
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  const sizes = dataDirSizes(dir, path.join(dir, 'no-such-ext-root'));
  assert.equal(sizes.database, 128);
  assert.equal(sizes.logs, 64);
  assert.equal(sizes.cache, 0);
  assert.equal(sizes.extensions, null);
});

test('dbSnapshot reports schema version, backups and row counts', () => {
  const db = openDb(tmp);
  const snap = dbSnapshot(db, tmp);
  assert.equal(snap.schemaVersion, LATEST_DB_VERSION);
  assert.equal(typeof snap.migrationBackups, 'number');
  assert.ok(Object.hasOwn(snap.rowCount, 'library'));
  assert.ok(Object.keys(snap.rowCount).length >= 5);
  // A fake migration backup file is counted.
  fs.writeFileSync(path.join(tmp, 'sakuga.sqlite.bak-v3'), 'bak');
  const snap2 = dbSnapshot(db, tmp);
  assert.equal(snap2.migrationBackups, snap.migrationBackups + 1);
  fs.rmSync(path.join(tmp, 'sakuga.sqlite.bak-v3'));
});

test('systemParts + appVersions produce sane values', () => {
  const s = systemParts();
  assert.ok(s.cpu.cores > 0);
  assert.ok(s.memory.totalBytes > 0);
  assert.equal(s.process.pid, process.pid);
  const a = appVersions('Sakuga', '0.2.0');
  assert.equal(a.name, 'Sakuga');
  assert.equal(a.version, '0.2.0');
  assert.equal(a.node, process.versions.node);
});

test('gpuInfo returns null when the app throws', async () => {
  const g = await gpuInfo({
    getGPUInfo: () => {
      throw new Error('no gpu');
    }
  });
  assert.equal(g, null);
  const g2 = await gpuInfo({});
  assert.deepEqual(g2, { info: {}, features: {} });
});

test('buildEnvSnapshot assembles a full, secret-free snapshot', async () => {
  process.env.SAKUGA_TEST_FLAG = '1';
  delete process.env.SAKUGA_SECRET_VALUE;
  process.env.SAKUGA_DATA_DIR = tmp;
  markStartup('ready');
  markStartup('db');
  markStartup('extensions');
  markStartup('window');
  const db = openDb(tmp);
  resetExtensionStats();
  recordExtensionCall('ok', 'search', 42, true);
  const snap = await buildEnvSnapshot({
    app: appVersions('Sakuga', '0.2.0'),
    os: systemParts().os,
    cpu: systemParts().cpu,
    memory: systemParts().memory,
    process: systemParts().process,
    systemUptimeSec: systemParts().systemUptimeSec,
    gpu: { info: { gpuModel: 'test' }, features: {} },
    displays: [{ width: 1920, height: 1080, scaleFactor: 2 }],
    dataDir: tmp,
    extensionsRoot: path.join(tmp, 'extensions'),
    db: dbSnapshot(db, tmp),
    settings,
    extensions: [
      {
        id: 'ok',
        name: 'Ok',
        version: '1.0.0',
        source: 'bundled',
        enabled: true,
        loaded: true,
        calls: 1,
        errors: 0,
        avgMs: 42,
        lastError: null,
        lastErrorAt: null,
        lastSuccessAt: null
      }
    ]
  });
  assert.equal(snap.app.name, 'Sakuga');
  assert.equal(snap.dataDir.path, tmp);
  assert.ok(snap.dataDir.db);
  assert.equal(snap.dataDir.db.schemaVersion, LATEST_DB_VERSION);
  assert.equal(snap.settings.malClientId, 'set');
  assert.ok(!JSON.stringify(snap).includes('ab'.repeat(16)));
  assert.deepEqual(
    snap.envVarNames,
    Object.keys(process.env)
      .filter((k) => k.startsWith('SAKUGA_'))
      .sort()
  );
  assert.ok(snap.envVarNames.includes('SAKUGA_TEST_FLAG'));
  assert.ok(snap.startup && snap.startup.window !== undefined);
  assert.ok(snap.startup.ready! <= snap.startup.window);
  delete process.env.SAKUGA_TEST_FLAG;
  delete process.env.SAKUGA_DATA_DIR;
});

test('startupTimings returns a milestone map', () => {
  const t = startupTimings();
  assert.equal(typeof t, 'object');
  assert.ok(t.window !== undefined);
  assert.ok(t.ready !== undefined);
});

test('renderer capabilities are null-safe outside a browser', () => {
  const caps = collectRendererCapabilities();
  // No MediaSource/document in node: mediaSource null, flags false.
  assert.equal(caps.mediaSource, null);
  assert.equal(caps.nativeHls, false);
  assert.equal(caps.pictureInPicture, false);
  assert.ok(Number.isInteger(caps.hardwareConcurrency) && caps.hardwareConcurrency >= 0);
  assert.ok(caps.onLine === null || typeof caps.onLine === 'boolean');
});

test('renderer capabilities read MediaSource when present', () => {
  (globalThis as Record<string, unknown>).MediaSource = {
    isTypeSupported: (t: string) => t.includes('vp9')
  };
  try {
    const caps = collectRendererCapabilities();
    assert.ok(caps.mediaSource);
    assert.equal(caps.mediaSource.vp9, true);
    assert.equal(caps.mediaSource.h264, false);
  } finally {
    delete (globalThis as Record<string, unknown>).MediaSource;
  }
});

test('cleanup', () => {
  closeDb();
  rmSync(tmp, { recursive: true, force: true });
});
