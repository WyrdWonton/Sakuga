/**
 * Secret scanner (spec 1.3): fails if the project contains a MyAnimeList
 * Client ID (32 hex chars next to client/X-MAL-CLIENT-ID/MAL_) or any
 * 64-char hex string (SHA-256-shaped). Scans all text files except
 * node_modules, dist, release, .git and package-lock.json.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'release', '.git']);
const EXCLUDE_FILES = new Set(['package-lock.json']);
const MAX_BYTES = 1_000_000;

const RE_32HEX = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/i;
const RE_64HEX = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i;
const RE_CONTEXT = /client|x-mal-client-id|mal_/i;

function walk(dir: string, out: string[]): void {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!EXCLUDE_DIRS.has(e.name)) walk(path.join(dir, e.name), out);
    } else if (e.isFile()) {
      out.push(path.join(dir, e.name));
    }
  }
}

function isProbablyText(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

test('no secrets in project text files', () => {
  const files: string[] = [];
  walk(ROOT, files);
  const violations: string[] = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    if (EXCLUDE_FILES.has(path.basename(file))) continue;
    let buf: Buffer;
    try {
      if (fs.statSync(file).size > MAX_BYTES) continue;
      buf = fs.readFileSync(file);
    } catch {
      continue;
    }
    if (!isProbablyText(buf)) continue;
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (RE_64HEX.test(line)) {
        violations.push(`${rel}:${i + 1}: 64-char hex string`);
      }
      if (RE_CONTEXT.test(line) && RE_32HEX.test(line)) {
        violations.push(
          `${rel}:${i + 1}: 32-char hex string near client/MAL identifier`
        );
      }
    });
  }
  assert.equal(
    violations.join('\n'),
    '',
    `Potential secrets found:\n${violations.join('\n')}`
  );
});
