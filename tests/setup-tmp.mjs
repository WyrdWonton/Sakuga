/**
 * remove the scratch folders a test process makes.
 *
 * Tests create throwaway data folders with fs.mkdtempSync(os.tmpdir() +
 * '/sakuga-...') and most never removed them; thousands piled up in /tmp
 * (which is RAM on the development machine) until it was full. Loaded with
 * `--import` before every test file: it records each sakuga-* folder made
 * under the temp dir and deletes it when the test process exits. A test that
 * removes its own folder first loses nothing (force: true).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const made = new Set();
const tmp = path.resolve(os.tmpdir());
const original = fs.mkdtempSync;

fs.mkdtempSync = function patchedMkdtempSync(prefix, options) {
  const dir = original.call(fs, prefix, options);
  const full = path.resolve(String(dir));
  if (path.dirname(full) === tmp && path.basename(full).startsWith('sakuga-')) made.add(full);
  return dir;
};
syncBuiltinESMExports();

process.on('exit', () => {
  for (const d of made) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* already gone */
    }
  }
});
