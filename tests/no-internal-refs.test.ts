/**
 * Source and documentation are public: no references to material outside the
 * repository (design notes, bug or task numbers, release-step tags, scratch
 * files).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
// sources/ (published to the extensions repository) when it is here
const DIRS = ['core', 'db', 'shared', 'ui', 'extensions', 'scripts', 'tests', 'docs', 'sources'].filter((d) => fs.existsSync(path.join(ROOT, d)));
const FILES = ['README.md'];
const SKIP_DIR = new Set(['fixtures', 'node_modules']);
const SKIP_FILE = new Set(['tests/no-internal-refs.test.ts', 'scripts/write-build-notes.mjs', 'scripts/export-public.mjs']);
const EXT = /\.(ts|js|mjs|cjs|css|html|md)$/;
const PATTERNS: Array<[RegExp, string]> = [
  [/\bBUG-\d+/, 'bug number'],
  [/\bFEAT-\d+/, 'feature number'],
  [/\bv0\.\d+(\.\d+)?\b/, 'release tag'],
  [/\b[vV]0\d{2}(?![\d.])/, 'release tag'],
  [/\bstep \d+[a-z]\b/i, 'step tag'],
  [/(\/\/|\*) ?\d[a-z]: /, 'step tag'],
  [/test\((['`"])\d[a-z]{0,2}[:—-] /, 'step tag'],
  [/(old|current)-specs/, 'spec folder'],
  [/\b(PROGRESS|RESUME|DECISIONS|BUGS)\.md\b/, 'internal notes file'],
  [/prompt\.txt/, 'internal notes file']
];

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIR.has(e.name)) walk(rel, out);
    } else if (EXT.test(e.name) && !SKIP_FILE.has(rel)) out.push(rel);
  }
}

test('no internal references in source, tests or documentation', () => {
  const files = [...FILES];
  for (const d of DIRS) walk(d, files);
  const hits: string[] = [];
  for (const f of files) {
    fs.readFileSync(path.join(ROOT, f), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        for (const [re, what] of PATTERNS) if (re.test(line)) hits.push(`${f}:${i + 1} ${what}: ${line.trim().slice(0, 100)}`);
      });
  }
  assert.deepEqual(hits, []);
});

test('no release tags in file names', () => {
  const files = [...FILES];
  for (const d of DIRS) walk(d, files);
  assert.deepEqual(files.filter((f) => /(^|[/_-])v\d{2,3}[-_.]/i.test(path.basename(f)) || /\bv0\.\d/.test(f)), []);
});
