/**
 * the packaging gate follows requires.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error — plain ESM script module, no type declarations
import { checkRequires, requiresOf, packageNameOf } from '../scripts/lib/require-graph.mjs';

function tree(files: Record<string, string>, excluded: (rel: string) => boolean) {
  return {
    files: Object.keys(files).filter((f) => f.endsWith('.js') && !excluded(f)),
    read: (rel: string) => files[rel],
    exists: (rel: string) => rel in files,
    ships: (rel: string) => !excluded(rel),
    dependencies: ['better-sqlite3', '@ghostery/adblocker-electron']
  };
}
const distTestsExcluded = (rel: string) => rel.startsWith('dist/tests/');

test('control: the pre-fix packaged shape (main -> mobile-test -> ../tests/fixtures) fails', () => {
  const t = tree(
    {
      'dist/core/main.js': 'const m = require("./mobile-test");',
      'dist/core/mobile-test.js': 'const s = require("../tests/fixtures/mobile-seed");',
      'dist/tests/fixtures/mobile-seed.js': 'exports.x = 1;'
    },
    distTestsExcluded
  );
  const r = checkRequires(t);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].why, /does not ship it/);
  assert.equal(r.problems[0].file, 'dist/core/mobile-test.js');
});

test('the fixed shape (seed under core/dev, lazy require) passes', () => {
  const t = tree(
    {
      'dist/core/main.js': 'function f(){ const { run } = require("./mobile-test"); }',
      'dist/core/mobile-test.js': 'const s = require("./dev/mobile-seed");',
      'dist/core/dev/mobile-seed.js': 'const db = require("../../db/db"); const fs = require("node:fs");',
      'dist/db/db.js': 'const D = require("better-sqlite3"); const p = require("path");'
    },
    distTestsExcluded
  );
  assert.deepEqual(checkRequires(t).problems, []);
});

test('a missing file, an undeclared package and index/json resolution', () => {
  const t = tree(
    {
      'dist/a.js': 'require("./gone"); require("leftpad"); require("./dir"); require("./data"); require("electron");',
      'dist/dir/index.js': '',
      'dist/data.json': '{}'
    },
    () => false
  );
  const r = checkRequires(t);
  assert.deepEqual(
    r.problems.map((p: { spec: string }) => p.spec).sort(),
    ['./gone', 'leftpad']
  );
});

test('requires mentioned in comments are not requires', () => {
  assert.deepEqual(requiresOf('// require("../tests/x")\n/* require("y") */\nrequire("z");'), ['z']);
  assert.equal(packageNameOf('@scope/pkg/sub'), '@scope/pkg');
  assert.equal(packageNameOf('pkg/sub'), 'pkg');
});
