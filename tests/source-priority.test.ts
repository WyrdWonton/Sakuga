/**
 * Step 14b: source/server priority — pure ordering helpers plus the
 * learned server-name storage (v15 migration + DB round-trip).
 * Offline, temp dirs only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  mergeLearnedNames,
  orderSourceIds,
  rankSources,
  sanitizeSourcePriority,
  sortServersByPriority
} from '../shared/source-priority';
import {
  learnServerNames,
  serverNamePriority,
  setServerNamePriority
} from '../core/server-names';
import type { Server } from '../shared/extension-api';

function fresh(): void {
  db.closeDb();
  db.openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-prio-')));
}

function finish(): void {
  db.closeDb();
}

const srv = (name: string, id: string): Server => ({ name, id });

test('orderSourceIds: default first, then priority, then the rest', () => {
  assert.deepEqual(
    orderSourceIds(['a', 'b', 'c', 'd'], ['c', 'a'], 'b'),
    ['b', 'c', 'a', 'd']
  );
});

test('rankSources: stable ranks, unknown sources absent', () => {
  const r = rankSources(['c', 'a'], 'b');
  assert.equal(r.get('b'), 0);
  assert.equal(r.get('c'), 1);
  assert.equal(r.get('a'), 2);
  assert.equal(r.has('zzz'), false);
});

test('mergeLearnedNames: keeps order, appends new, dedupes', () => {
  assert.deepEqual(mergeLearnedNames(['A', 'B'], ['B', 'C', 'A', 'D']), [
    'A',
    'B',
    'C',
    'D'
  ]);
  assert.deepEqual(mergeLearnedNames([], []), []);
});

test('sortServersByPriority: known names first (stable), unknowns keep order', () => {
  const servers = [
    srv('Duck', '1'),
    srv('Vidstreaming', '2'),
    srv('Foo', '3'),
    srv('Duck', '4')
  ];
  assert.deepEqual(
    sortServersByPriority(servers, ['Vidstreaming', 'Duck']),
    [servers[1], servers[0], servers[3], servers[2]]
  );
  assert.deepEqual(sortServersByPriority(servers, []), servers);
});

test('sanitizeSourcePriority: trims, dedupes, drops non-strings, caps', () => {
  assert.deepEqual(
    sanitizeSourcePriority([' a ', 'a', 5, 'b', null, 'a']),
    ['a', 'b']
  );
  assert.deepEqual(sanitizeSourcePriority('nope'), []);
  const many = Array.from({ length: 300 }, (_, i) => `s${i}`);
  assert.equal(sanitizeSourcePriority(many).length, 100);
});

test('server_names migration exists and learn/get/set round-trip', () => {
  fresh();
  try {
    const info = db
      .getDb()
      .prepare('PRAGMA table_info(server_names)')
      .all() as { name: string }[];
    assert.ok(
      info.some((c) => c.name === 'position'),
      'position column exists'
    );
    learnServerNames(['Alpha', 'Beta']);
    assert.deepEqual(serverNamePriority(), ['Alpha', 'Beta']);
    learnServerNames(['Beta', 'Gamma']);
    assert.deepEqual(serverNamePriority(), ['Alpha', 'Beta', 'Gamma']);
    setServerNamePriority(['Gamma', 'Alpha', 'Beta', 'Gamma']);
    assert.deepEqual(serverNamePriority(), ['Gamma', 'Alpha', 'Beta']);
    learnServerNames(['delta']);
    assert.deepEqual(serverNamePriority(), ['Gamma', 'Alpha', 'Beta', 'delta']);
  } finally {
    finish();
  }
});
