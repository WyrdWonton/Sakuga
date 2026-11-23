/** a failed start is reported in words with a log file. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { errorHeadline, startupDialogText, writeStartupReport, STARTUP_LOG_NAME } from '../core/startup-guard';

const base = {
  now: () => new Date('2026-11-15T00:00:00Z'),
  versions: { sakuga: '0.5.6', electron: '44.7.0', node: undefined },
  platform: 'win32 x64'
};

test('the report goes to the first writable directory and names the error', () => {
  const written: Record<string, string> = {};
  const err = new Error("Cannot find module '../tests/fixtures/mobile-seed'");
  const file = writeStartupReport(err, {
    ...base,
    dirs: ['/data/logs', '/tmp'],
    mkdir: () => {},
    writeFile: (f, t) => {
      written[f] = t;
    }
  });
  assert.equal(file, path.join('/data/logs', STARTUP_LOG_NAME));
  assert.match(written[file!], /Cannot find module/);
  assert.match(written[file!], /electron 44\.7\.0/);
  assert.doesNotMatch(written[file!], /node undefined/);
});

test('an unwritable data dir falls back to the next directory; none writable -> null', () => {
  const fail = (d: string) => {
    if (d.startsWith('/data')) throw new Error('EACCES');
  };
  const file = writeStartupReport('boom', { ...base, dirs: ['/data/logs', '/tmp'], mkdir: fail, writeFile: () => {} });
  assert.equal(file, path.join('/tmp', STARTUP_LOG_NAME));
  const none = writeStartupReport('boom', {
    ...base,
    dirs: ['/a'],
    mkdir: () => {
      throw new Error('no');
    },
    writeFile: () => {}
  });
  assert.equal(none, null);
});

test('the dialog says what failed and where the details are', () => {
  const t = startupDialogText(new TypeError('x is not a function'), 'C:\\Users\\u\\AppData\\Roaming\\Sakuga\\logs\\startup-error.log');
  assert.match(t, /^TypeError: x is not a function/);
  assert.match(t, /startup-error\.log/);
  assert.match(startupDialogText('boom', null), /could not be saved/);
  assert.ok(errorHeadline('a'.repeat(1000)).length <= 300);
});

test('package.json enters through the guarded boot file', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'dist/core/boot.js');
  const boot = fs.readFileSync(path.join(import.meta.dirname, '..', 'core', 'boot.ts'), 'utf8');
  assert.match(boot, /try \{\s*require\('\.\/main'\);\s*\} catch/);
  // the standard streams are made safe BEFORE main loads (EBADF under a
  // console-less start, measured under wine)
  assert.ok(boot.indexOf("process[name].fd") < boot.indexOf("require('./main')"));
});
