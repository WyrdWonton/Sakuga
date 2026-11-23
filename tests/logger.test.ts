/**
 * Logger core tests. Temp dirs only, no network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Logger } from '../core/log/logger';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-log-'));
}

function logDirOf(dir: string): string {
  return path.join(dir, 'logs');
}

function readEntries(dir: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const files = fs
    .readdirSync(logDirOf(dir))
    .filter((n) => /^sakuga-\d{8}(-\d+)?\.log$/.test(n))
    .sort();
  for (const n of files) {
    const text = fs.readFileSync(path.join(logDirOf(dir), n), 'utf8');
    for (const line of text.split('\n')) {
      if (line.trim()) out.push(JSON.parse(line) as Record<string, unknown>);
    }
  }
  return out;
}

test('writes JSONL entries with all fields, redacted', async () => {
  const dir = tmp();
  const ID = 'ab'.repeat(16);
  const log = new Logger({ dataDir: dir, malClientId: ID, flushIntervalMs: 100000 });
  log.info('main', `booted with client ${ID}`, { count: 2, note: 'ok' });
  log.warn('ipc', 'slow call', { ms: 2100 });
  log.error('net', 'request failed');
  await log.flush();
  log.close();
  const entries = readEntries(dir);
  assert.equal(entries.length, 3);
  const e = entries[0];
  assert.equal(e.level, 'info');
  assert.equal(e.component, 'main');
  assert.ok(!String(e.message).includes(ID), 'client id redacted in message');
  assert.ok(typeof e.ts === 'string' && !Number.isNaN(Date.parse(e.ts as string)));
  assert.equal((e.fields as { count: number }).count, 2);
  const files = fs.readdirSync(logDirOf(dir));
  assert.ok(
    files.length === 1 && /^sakuga-\d{8}(-\d+)?\.log$/.test(files[0]),
    'date-named file'
  );
});

test('ring buffer keeps only the last ringSize entries', async () => {
  const dir = tmp();
  const log = new Logger({ dataDir: dir, ringSize: 100, flushIntervalMs: 100000 });
  for (let i = 0; i < 250; i++) log.info('main', `msg ${i}`);
  await log.flush();
  log.close();
  const ring = log.ring();
  assert.equal(ring.length, 100);
  assert.equal(ring[0].message, 'msg 150');
  assert.equal(ring[99].message, 'msg 249');
});

test('rotates at maxFileBytes and enforces maxFiles', async () => {
  const dir = tmp();
  const log = new Logger({
    dataDir: dir,
    maxFileBytes: 1000,
    maxFiles: 3,
    ringSize: 5000,
    flushIntervalMs: 100000
  });
  const line = 'x'.repeat(80);
  for (let i = 0; i < 60; i++) log.info('main', line);
  await log.flush();
  log.close();
  const files = fs.readdirSync(logDirOf(dir));
  assert.ok(files.length >= 2, 'file was partitioned');
  assert.equal(files.length, 3, 'maxFiles enforced');
  assert.ok(readEntries(dir).length >= 18, 'recent entries survive rotation');
});

test('minLevel filters lower levels', async () => {
  const dir = tmp();
  const log = new Logger({ dataDir: dir, minLevel: 'warn', flushIntervalMs: 100000 });
  log.debug('main', 'd');
  log.info('main', 'i');
  log.warn('main', 'w');
  log.error('main', 'e');
  await log.flush();
  log.close();
  const entries = readEntries(dir);
  assert.deepEqual(
    entries.map((e) => e.level),
    ['warn', 'error']
  );
});

test('close() flushes buffered lines synchronously', () => {
  const dir = tmp();
  const log = new Logger({ dataDir: dir, flushIntervalMs: 100000 });
  log.info('main', 'before close');
  log.close();
  const entries = readEntries(dir);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].message, 'before close');
});

test('setClientSecret updates redaction for later entries', async () => {
  const dir = tmp();
  const ID = 'cd'.repeat(16);
  const log = new Logger({ dataDir: dir, flushIntervalMs: 100000 });
  log.info('mal', `id ${ID}`);
  log.setClientSecret(ID);
  log.info('mal', `id ${ID} after update`);
  await log.flush();
  log.close();
  const entries = readEntries(dir);
  assert.ok(String(entries[0].message).includes(ID), 'before update: visible');
  assert.ok(!String(entries[1].message).includes(ID), 'after update: redacted');
});
