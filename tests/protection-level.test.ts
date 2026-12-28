/**
 * Unit tests for the pure protection-level helpers and the
 * per-server protection DB accessors. Hermetic: temp dirs only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isProtectionLevel,
  isServerProtectionChoice,
  otherLevel,
  effectiveProtectionLevel,
  isRemoteProtectionChoice,
  effectiveRemoteProtection,
  REMOTE_EMBED_SANDBOX
} from '../shared/protection-level';
import * as db from '../db/db';

test('isProtectionLevel / isServerProtectionChoice: type guards', () => {
  assert.equal(isProtectionLevel('standard'), true);
  assert.equal(isProtectionLevel('strict'), true);
  assert.equal(isProtectionLevel('off'), false);
  assert.equal(isProtectionLevel(null), false);
  assert.equal(isProtectionLevel('STRICT'), false);
  assert.equal(isServerProtectionChoice('off'), true);
  assert.equal(isServerProtectionChoice('standard'), true);
  assert.equal(isServerProtectionChoice('bogus'), false);
});

test('otherLevel: flips standard<->strict', () => {
  assert.equal(otherLevel('standard'), 'strict');
  assert.equal(otherLevel('strict'), 'standard');
});

test('effectiveProtectionLevel: off > per-server choice > setting', () => {
  // Host in the "protection off" list always wins.
  assert.equal(
    effectiveProtectionLevel(true, 'strict', 'standard'),
    'off'
  );
  // Otherwise the per-server choice wins when valid.
  assert.equal(effectiveProtectionLevel(false, 'strict', 'standard'), 'strict');
  assert.equal(effectiveProtectionLevel(false, 'standard', 'strict'), 'standard');
  // An invalid/absent choice falls back to the setting.
  assert.equal(effectiveProtectionLevel(false, null, 'strict'), 'strict');
  assert.equal(effectiveProtectionLevel(false, 'bogus', 'strict'), 'strict');
  assert.equal(effectiveProtectionLevel(false, null, 'standard'), 'standard');
  // A garbage setting defaults to standard.
  assert.equal(effectiveProtectionLevel(false, null, null), 'standard');
  assert.equal(effectiveProtectionLevel(false, 'bogus', 42), 'standard');
});

test('server_protection: set/get round-trip and overwrite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-prot-'));
  db.openDb(dir);
  const key = 'src1::vidstreaming';
  assert.equal(db.getServerProtection(key), null);
  db.setServerProtection(key, 'strict');
  assert.equal(db.getServerProtection(key), 'strict');
  db.setServerProtection(key, 'standard');
  assert.equal(db.getServerProtection(key), 'standard');
  // A different key is independent.
  assert.equal(db.getServerProtection('src1::duck'), null);
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('remote protection helpers (2f): guards, sandbox list, effective default', () => {
  assert.equal(isRemoteProtectionChoice('sandboxed'), true);
  assert.equal(isRemoteProtectionChoice('off'), true);
  assert.equal(isRemoteProtectionChoice('standard'), false);
  assert.equal(isRemoteProtectionChoice('STRICT'), false);
  assert.equal(isRemoteProtectionChoice(null), false);
  assert.equal(effectiveRemoteProtection(null), 'sandboxed');
  assert.equal(effectiveRemoteProtection('off'), 'off');
  assert.equal(effectiveRemoteProtection('bogus'), 'sandboxed');
  assert.equal(
    REMOTE_EMBED_SANDBOX,
    'allow-scripts allow-same-origin allow-forms allow-presentation'
  );
  assert.ok(!REMOTE_EMBED_SANDBOX.includes('allow-popups'));
  assert.ok(!REMOTE_EMBED_SANDBOX.includes('allow-top-navigation'));
  assert.ok(!REMOTE_EMBED_SANDBOX.includes('allow-modals'));
  assert.ok(!REMOTE_EMBED_SANDBOX.includes('allow-downloads'));
});

test('server_protection_remote: set/get/list round-trip (2f)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-prot-remote-'));
  db.openDb(dir);
  assert.equal(db.getServerProtectionRemote('a::b'), null);
  db.setServerProtectionRemote('a::b', 'off');
  assert.equal(db.getServerProtectionRemote('a::b'), 'off');
  // Desktop table untouched by the remote choice, and vice versa.
  assert.equal(db.getServerProtection('a::b'), null);
  db.setServerProtection('a::b', 'strict');
  assert.equal(db.getServerProtectionRemote('a::b'), 'off');
  const rows = db.listServerProtectionRemote();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serverKey, 'a::b');
  assert.equal(rows[0].level, 'off');
  db.setServerProtectionRemote('a::b', 'sandboxed');
  assert.equal(db.getServerProtectionRemote('a::b'), 'sandboxed');
  assert.equal(db.listServerProtectionRemote().length, 1);
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('migration 20: server_protection_remote table exists on a fresh db (2f)', () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'sakuga-prot-remote-mig-')
  );
  db.openDb(dir);
  assert.equal(db.LATEST_DB_VERSION, 33); // bumped with migration 33 (title variants)
  const t = db
    .getDb()
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'server_protection_remote'"
    )
    .get() as { name: string } | undefined;
  assert.ok(t, 'server_protection_remote table missing');
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});
