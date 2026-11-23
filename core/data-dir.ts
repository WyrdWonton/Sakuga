/**
 * Resolves the app data directory.
 * OS-specific path rules live in core/platform.ts (the only module that
 * knows about them). Overridable with SAKUGA_DATA_DIR for tests/dev.
 *
 * On first launch after the WonWonAnime -> Sakuga rename, the legacy data
 * directory is copied (never moved) to the new location and its sqlite
 * files renamed — see core/migrate.ts. Migration is skipped entirely when
 * SAKUGA_DATA_DIR is set.
 */
import path from 'node:path';
import fs from 'node:fs';
import { currentEnv, dataDir as resolveDataDir } from './platform';
import { migrateLegacyDataDir } from './migrate';

export function dataDir(): string {
  return resolveDataDir(currentEnv());
}

export function ensureDataDir(): string {
  if (!process.env.SAKUGA_DATA_DIR) {
    migrateLegacyDataDir();
  }
  const dir = dataDir();
  fs.mkdirSync(path.join(dir, 'cache'), { recursive: true });
  return dir;
}
