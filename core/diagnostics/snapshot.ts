/**
 * Environment snapshot. Assembles the data the Diagnostics page
 * and the report generator need: versions, OS/CPU/RAM, GPU, displays, data-dir
 * sizes, DB stats, masked settings, extension health, startup timings and the
 * NAMES (never values) of SAKUGA_* env vars.
 *
 * Split into small, pure-ish functions so each can be unit-tested offline:
 * maskSettings, dataDirSizes, dbSnapshot, systemParts, appVersions,
 * buildEnvSnapshot. The electron-facing GPU call is isolated in gpuInfo().
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import type { EnvSnapshot, DbSnapshot } from '../../shared/diagnostics';
import type { SettingsData } from '../../shared/ipc';
import { startupTimings } from './timings';

/**
 * Settings with secrets masked. Only non-sensitive fields pass through; the
 * MAL Client ID is reported as 'set' / 'not set' and never the raw value.
 */
export function maskSettings(s: SettingsData): Record<string, unknown> {
  return {
    defaultExtensionId: s.defaultExtensionId,
    sourcePriority: (s.sourcePriority ?? []).length,
    subDubPreference: s.subDubPreference,
    defaultServer: s.defaultServer,
    autoplayNext: s.autoplayNext,
    defaultSubtitle: s.defaultSubtitle,
    watchedThreshold: s.watchedThreshold,
    autoServerFallback: s.autoServerFallback ?? true,
    preferAdFreeServers: s.preferAdFreeServers !== false,
    autoSkipOpenings: s.autoSkipOpenings ?? false,
    alwaysResume: s.alwaysResume ?? false,
    playerVolume: s.playerVolume ?? 1,
    playerMuted: s.playerMuted ?? false,
    playerSpeed: s.playerSpeed ?? 1,
    showFavoritesFirst: s.showFavoritesFirst ?? true,
    staleThresholdDays: s.staleThresholdDays ?? 60,
    staleDismissals: s.staleDismissals
      ? Object.keys(s.staleDismissals).length
      : 0,
    accentColor: s.accentColor ?? null,
    libraryView: s.libraryView ? 'set' : 'not set',
    libraryViewPhone: s.libraryViewPhone ? 'set' : 'not set',
    coverCacheSizeMB: s.coverCacheSizeMB,
    restoreLastPage: s.restoreLastPage,
    uiScale: s.uiScale,
    reduceMotion: s.reduceMotion,
    showTrayIcon: s.showTrayIcon,
    closeToTray: s.closeToTray,
    notifyNewEpisodes: s.notifyNewEpisodes ?? false,
    notificationIntervalMinutes: s.notificationIntervalMinutes ?? 60,
    notifyOnlyWatching: s.notifyOnlyWatching ?? true,
    notifyOnlyFavorites: s.notifyOnlyFavorites ?? false,
    malClientId: s.malClientId ? 'set' : 'not set',
    blockAdsInEmbeds: s.blockAdsInEmbeds ?? true,
    blockEmbedPopups: s.blockEmbedPopups !== false,
    embedProtectionLevel: s.embedProtectionLevel ?? 'standard',
    clearEmbedStorageOnExit: s.clearEmbedStorageOnExit !== false,
    customFilterRules: s.customFilterRules ? 'set' : 'not set',
    protectionOffSites: (s.protectionOffSites ?? []).length
  };
}

export interface DataDirSizes {
  database: number | null;
  logs: number | null;
  cache: number | null;
  extensions: number | null;
}

function fileSize(p: string): number | null {
  try {
    return fs.statSync(p).size;
  } catch {
    return null;
  }
}

function dirSize(p: string): number | null {
  let total = 0;
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const full = path.join(p, e.name);
    if (e.isFile()) total += fs.statSync(full).size;
    else if (e.isDirectory()) total += dirSize(full) ?? 0;
  }
  return total;
}

/** Sizes (bytes) of the database file and the logs/cache/extensions dirs. */
export function dataDirSizes(dataDir: string, extensionsRoot: string): DataDirSizes {
  let logs: number | null = null;
  let cache: number | null = null;
  let ext: number | null = null;
  try {
    logs = dirSize(path.join(dataDir, 'logs'));
  } catch {
    logs = null;
  }
  try {
    cache = dirSize(path.join(dataDir, 'cache'));
  } catch {
    cache = null;
  }
  try {
    ext = dirSize(extensionsRoot);
  } catch {
    ext = null;
  }
  return { database: fileSize(path.join(dataDir, 'sakuga.sqlite')), logs, cache, extensions: ext };
}

/** DB schema version, migration-backup count and per-table row counts. */
export function dbSnapshot(db: Database, dataDir: string): DbSnapshot {
  const schemaVersion = db.pragma('user_version', { simple: true }) as number;
  const rowCount: Record<string, number> = {};
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    for (const t of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number };
      rowCount[t.name] = row.n;
    }
  } catch {
    /* leave rowCount as-is on failure */
  }
  let migrationBackups = 0;
  try {
    for (const f of fs.readdirSync(dataDir)) {
      if (/^sakuga\.sqlite\.bak-v\d+$/.test(f)) migrationBackups++;
    }
  } catch {
    /* no data dir */
  }
  return { schemaVersion, migrationBackups, rowCount };
}

export interface SystemParts {
  os: EnvSnapshot['os'];
  cpu: EnvSnapshot['cpu'];
  memory: EnvSnapshot['memory'];
  process: EnvSnapshot['process'];
  systemUptimeSec: number;
}

/** OS/CPU/RAM/process facts from node's os + process (no electron needed). */
export function systemParts(): SystemParts {
  const cpus = os.cpus();
  const mem = process.memoryUsage();
  const osLocale = os as unknown as { locale?: () => string | undefined };
  return {
    os: {
      type: os.type(),
      release: os.release(),
      arch: os.arch(),
      locale: osLocale.locale ? osLocale.locale() ?? null : null
    },
    cpu: { model: cpus[0]?.model?.trim() ?? 'unknown', cores: cpus.length },
    memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
    process: {
      pid: process.pid,
      rssBytes: mem.rss,
      heapTotalBytes: mem.heapTotal,
      heapUsedBytes: mem.heapUsed,
      uptimeSec: process.uptime()
    },
    systemUptimeSec: os.uptime()
  };
}

export interface AppVersions {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  v8: string;
}

/** Version strings. electron/chrome/node/v8 come from process.versions. */
export function appVersions(name: string, version: string): AppVersions {
  const v = process.versions as Record<string, string | undefined>;
  return {
    name,
    version,
    electron: v.electron ?? '',
    chrome: v.chrome ?? '',
    node: v.node ?? '',
    v8: v.v8 ?? ''
  };
}

/** GPU info from the app object; null when unavailable (headless, error). */
export async function gpuInfo(app: {
  getGPUInfo?: (what: 'basic' | 'complete') => Promise<unknown>;
  getGPUFeatureStatus?: () => unknown;
}): Promise<EnvSnapshot['gpu']> {
  try {
    const raw = app.getGPUInfo ? await app.getGPUInfo('basic') : null;
    const info = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const featRaw = app.getGPUFeatureStatus ? app.getGPUFeatureStatus() : null;
    const features = (featRaw && typeof featRaw === 'object'
      ? featRaw
      : {}) as Record<string, unknown>;
    return { info, features };
  } catch {
    return null;
  }
}

export interface SnapshotParts {
  app: AppVersions;
  os: EnvSnapshot['os'];
  cpu: EnvSnapshot['cpu'];
  memory: EnvSnapshot['memory'];
  process: EnvSnapshot['process'];
  systemUptimeSec: number;
  gpu: EnvSnapshot['gpu'];
  displays: EnvSnapshot['displays'];
  dataDir: string;
  extensionsRoot: string;
  db: DbSnapshot | null;
  settings: SettingsData;
  extensions: EnvSnapshot['extensions'];
}

/** Pure assembly of the final EnvSnapshot from collected parts. */
export function buildEnvSnapshot(p: SnapshotParts): EnvSnapshot {
  const marks = startupTimings();
  return {
    app: p.app,
    os: p.os,
    cpu: p.cpu,
    memory: p.memory,
    process: p.process,
    systemUptimeSec: p.systemUptimeSec,
    gpu: p.gpu,
    displays: p.displays,
    dataDir: { path: p.dataDir, sizes: dataDirSizes(p.dataDir, p.extensionsRoot), db: p.db },
    settings: maskSettings(p.settings),
    extensions: p.extensions,
    startup: marks.window !== undefined ? marks : null,
    envVarNames: Object.keys(process.env)
      .filter((k) => k.startsWith('SAKUGA_'))
      .sort()
  };
}
