/**
 * Storage panel helpers: sizes and safe clears for the data
 * folder. Pure fs, no Electron — testable offline against a temp dir.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface MigrationBackupTotals {
  count: number;
  bytes: number;
}

export interface StorageSizes {
  /** Bytes of sakuga.sqlite (null while the file does not exist yet). */
  database: number | null;
  /** Bytes in the logs directory (0 if missing). */
  logs: number;
  /** Bytes in the cover cache directory (0 if missing). */
  coverCache: number;
  /** Bytes in the session (HTTP/metadata) cache directory (0 if missing). */
  metadataCache: number;
  /** Pre-migration database backups kept next to the database file. */
  migrationBackups: MigrationBackupTotals;
}

/** Recursive size of a directory in bytes; 0 when it cannot be read. */
export function dirSize(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      total += dirSize(p);
    } else if (e.isFile()) {
      try {
        total += fs.statSync(p).size;
      } catch {
        /* vanished mid-scan */
      }
    }
  }
  return total;
}

/** Size of a single file in bytes, or null when it does not exist. */
export function fileSize(file: string): number | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

/** sakuga.sqlite.bak-vN plus the -wal/-shm sidecars written next to it. */
const BACKUP_RE = /^sakuga\.sqlite\.bak-v\d+(-wal|-shm)?$/;

/** Names of the migration backup files currently in the data dir. */
export function listMigrationBackups(dataDir: string): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dataDir);
  } catch {
    return [];
  }
  return entries.filter((n) => BACKUP_RE.test(n)).sort();
}

/** Sizes for the storage panel. */
export function storageSizes(
  dataDir: string,
  coverDir: string,
  sessionCacheDir: string
): StorageSizes {
  const backups = listMigrationBackups(dataDir);
  let backupBytes = 0;
  for (const n of backups) {
    backupBytes += fileSize(path.join(dataDir, n)) ?? 0;
  }
  return {
    database: fileSize(path.join(dataDir, 'sakuga.sqlite')),
    logs: dirSize(path.join(dataDir, 'logs')),
    coverCache: dirSize(coverDir),
    metadataCache: dirSize(sessionCacheDir),
    migrationBackups: { count: backups.length, bytes: backupBytes }
  };
}

/** Remove the contents of the logs directory (the directory itself stays). */
export function clearLogs(dataDir: string): number {
  const dir = path.join(dataDir, 'logs');
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const n of entries) {
    try {
      fs.rmSync(path.join(dir, n), { recursive: true, force: true });
      removed += 1;
    } catch {
      /* keep going; report what was actually removed */
    }
  }
  return removed;
}

/** Delete all sakuga.sqlite.bak-v* files (old migration backups). */
export function clearMigrationBackups(dataDir: string): number {
  let removed = 0;
  for (const n of listMigrationBackups(dataDir)) {
    try {
      fs.rmSync(path.join(dataDir, n), { force: true });
      removed += 1;
    } catch {
      /* keep going */
    }
  }
  return removed;
}
