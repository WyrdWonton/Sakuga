/**
 * regression: SAKUGA_DATA_DIR isolation.
 * A run with a temporary SAKUGA_DATA_DIR must read/write NOTHING outside it:
 * no legacy-dir migration copy-in, no database outside it, and no writes to
 * the "real" config location (simulated here with HOME/XDG_CONFIG_HOME).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir, ensureDataDir } from '../core/data-dir';
import { migrateLegacyDataDir } from '../core/migrate';
import * as db from '../db/db';

const ENV_KEYS = ['SAKUGA_DATA_DIR', 'HOME', 'XDG_CONFIG_HOME'] as const;

function withEnv(vars: Record<string, string>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const [k, v] of Object.entries(vars)) process.env[k] = v;
  try {
    fn();
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k]!;
    }
  }
}

function listRecursive(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

test('SAKUGA_DATA_DIR run — migration skipped, fake real location untouched', () => {
  const fakeReal = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-fakereal-'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-isolated-'));
  // A legacy dir WITH a real-looking database, exactly like this machine has.
  const legacy = path.join(fakeReal, 'WonWonAnime');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'wonwon.sqlite'), 'legacy-db');
  const legacyBefore = listRecursive(fakeReal);

  withEnv({ SAKUGA_DATA_DIR: temp, HOME: fakeReal, XDG_CONFIG_HOME: fakeReal }, () => {
    // The two unconditional entry points (main.ts module scope; ensureDataDir).
    migrateLegacyDataDir();
    const dir = ensureDataDir();
    assert.equal(dir, temp);
    assert.equal(dataDir(), temp);
    // The legacy copy must NOT have been made into the temp dir.
    assert.ok(
      !fs.existsSync(path.join(temp, 'sakuga.sqlite')),
      'legacy database was copied into the temp data dir'
    );
    // ...and nothing new may have been written to the fake real location.
    const after = listRecursive(fakeReal);
    assert.deepEqual(after, legacyBefore, 'files appeared outside SAKUGA_DATA_DIR');
  });
});

test('openDb refuses a database outside SAKUGA_DATA_DIR', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-isolated-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-outside-'));
  withEnv({ SAKUGA_DATA_DIR: temp }, () => {
    assert.throws(() => db.openDb(outside), /outside SAKUGA_DATA_DIR/);
    // The legitimate path still works and lands inside the temp dir.
    db.openDb(temp);
    assert.ok(fs.existsSync(path.join(temp, 'sakuga.sqlite')));
    db.closeDb();
  });
});
