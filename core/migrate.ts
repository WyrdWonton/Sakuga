/**
 * One-time data migration for the WonWonAnime -> Sakuga rename.
 *
 * Invoked at the very top of core/main.ts (before Electron creates the new
 * userData dir) and again as a backstop from ensureDataDir() — both calls
 * are idempotent — and always runs BEFORE the database is opened. Skipped
 * entirely when SAKUGA_DATA_DIR is set (test/dev override).
 *
 * Rules:
 *  - The old dir (~/.config/WonWonAnime) must exist and contain
 *    wonwon.sqlite; otherwise there is nothing to migrate.
 *  - If the new dir (~/.config/Sakuga) already contains sakuga.sqlite
 *    (already migrated, or a new install in use), nothing is copied or
 *    changed.
 *  - Otherwise the whole old dir is COPIED to the new location without
 *    clobbering files that are already there (Electron may have created the
 *    userData dir first; that is still a first launch for the app data).
 *    The old dir is never moved, modified, or deleted — it stays as a
 *    backup. Inside the NEW dir, wonwon.sqlite -> sakuga.sqlite (plus
 *    -wal/-shm sidecars); if both names end up present, sakuga.sqlite is
 *    kept and the other file left alone.
 *  - Any failure -> log a clear message and continue with a fresh (empty)
 *    Sakuga database; the old dir is never touched on failure either.
 */
import fs from 'node:fs';
import path from 'node:path';
import { currentEnv, dataDir as defaultDataDir, legacyDataDir } from './platform';

export interface MigrateOptions {
  /** Legacy data dir. Default: <config>/WonWonAnime */
  oldDir?: string;
  /** New data dir. Default: <config>/Sakuga */
  newDir?: string;
}

export function migrateLegacyDataDir(opts: MigrateOptions = {}): void {
  // with SAKUGA_DATA_DIR set this is a test/dev run — the override is
  // a scratch location, and copying the legacy dir into it (or from it)
  // destroys isolation. Skip; explicit oldDir/newDir (unit tests) are kept.
  if (!opts.oldDir && !opts.newDir && process.env.SAKUGA_DATA_DIR) return;
  const p = currentEnv();
  const oldDir = opts.oldDir ?? legacyDataDir(p);
  const newDir = opts.newDir ?? defaultDataDir(p);

  const oldSq = path.join(oldDir, 'wonwon.sqlite');
  const newSq = path.join(newDir, 'sakuga.sqlite');
  if (!fs.existsSync(oldDir) || !fs.existsSync(oldSq)) return; // nothing
  if (fs.existsSync(newSq)) return; // already migrated / fresh new install

  try {
    // cpSync's default is to skip (not clobber) files that already exist
    // in the destination, which is exactly what we want here.
    fs.cpSync(oldDir, newDir, { recursive: true });
    const copiedOldSq = path.join(newDir, 'wonwon.sqlite');
    if (fs.existsSync(copiedOldSq) && !fs.existsSync(newSq)) {
      fs.renameSync(copiedOldSq, newSq);
      for (const sidecar of ['-wal', '-shm']) {
        if (fs.existsSync(copiedOldSq + sidecar)) {
          fs.renameSync(copiedOldSq + sidecar, newSq + sidecar);
        }
      }
    }
    // else: both names present after copy -> keep sakuga.sqlite, leave
    // the other file alone (rule 8).
  } catch (e) {
    console.error(
      `[sakuga] data migration from ${oldDir} failed: ${
        e instanceof Error ? e.message : String(e)
      }. Continuing with a fresh database; the old directory was left untouched.`
    );
    // No cleanup of an existing new dir: whatever is there (Electron caches,
    // partially copied settings) is kept; openDb() starts a fresh
    // sakuga.sqlite and the old dir remains the backup.
  }
}
