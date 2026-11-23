/**
 * Step 14c: pickServer / classifyServerVariant — pure, offline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from '../shared/extension-api';
import { classifyServerVariant, pickServer, serverBaseName, serverVariant, startQueue } from '../shared/server-pick';

const srv = (name: string): Server => ({
  name,
  id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
});

test('classifyServerVariant: sub, dub, both, neither', () => {
  assert.equal(classifyServerVariant('Sub Streaming'), 'sub');
  assert.equal(classifyServerVariant('DUB'), 'dub');
  assert.equal(classifyServerVariant('Vidstreaming'), null);
  assert.equal(classifyServerVariant('Sub/Dub'), 'sub');
  assert.equal(classifyServerVariant('Dub/Sub'), 'dub');
  // whole words only — "Vidsub" is a server brand, not a subtitle claim.
  assert.equal(classifyServerVariant('Vidsub'), null);
});

test('pickServer: prefers sub when set', () => {
  const servers = [srv('Vidstreaming'), srv('Sub Streaming'), srv('Dub Stream')];
  assert.equal(pickServer(servers, 'sub')?.name, 'Sub Streaming');
});

test('pickServer: prefers dub when set', () => {
  const servers = [srv('Sub Stream'), srv('Vidstreaming'), srv('DUB')];
  assert.equal(pickServer(servers, 'dub')?.name, 'DUB');
});

test('pickServer: falls back to the other variant', () => {
  assert.equal(
    pickServer([srv('Vidstreaming'), srv('Dub Stream')], 'sub')?.name,
    'Dub Stream'
  );
  assert.equal(pickServer([srv('Sub Stream')], 'dub')?.name, 'Sub Stream');
});

test('pickServer: no variant matches — first server wins', () => {
  const servers = [srv('Vidstreaming'), srv('Duck')];
  assert.equal(pickServer(servers, 'sub')?.id, servers[0].id);
  assert.equal(pickServer(servers, 'dub')?.id, servers[0].id);
});

test('pickServer: no preference — first server wins', () => {
  const servers = [srv('Sub Stream'), srv('Vidstreaming')];
  assert.equal(pickServer(servers, 'none')?.id, servers[0].id);
});

test('pickServer: empty list — null', () => {
  assert.equal(pickServer([], 'sub'), null);
  assert.equal(pickServer([], 'none'), null);
});

test('pickServer: keeps the list order within a variant', () => {
  const servers = [srv('Sub A'), srv('Sub B')];
  assert.equal(pickServer(servers, 'sub')?.name, 'Sub A');
});

test('pickServer prefers non-embed servers of the same variant', () => {
  const servers: Server[] = [
    { id: 'vid', name: 'Vidstreaming Sub' },
    { id: 'sub1', name: 'Sub Streaming' },
    { id: 'dub1', name: 'DUB' }
  ];
  // sub wanted: the non-embed sub beats the embed sub.
  assert.equal(pickServer(servers, 'sub', ['vid'])?.id, 'sub1');
  // dub wanted: no embed dub, plain pick.
  assert.equal(pickServer(servers, 'dub', ['vid'])?.id, 'dub1');
  // both subs are embed -> fall back to the embed sub.
  assert.equal(pickServer(servers, 'sub', ['vid', 'sub1'])?.id, 'vid');
  // 'none' skips known embed servers.
  assert.equal(pickServer(servers, 'none', ['vid'])?.id, 'sub1');
  // no embed ids -> original behavior (first matching variant).
  assert.equal(pickServer(servers, 'sub')?.id, 'vid');
  // all embed -> the first server is still returned.
  assert.equal(pickServer(servers, 'none', ['vid', 'sub1', 'dub1'])?.id, 'vid');
});

// ---- whole-word names, stated variants, one start order ----

test('classify: the three sources\' real names', () => {
  assert.equal(classifyServerVariant('HD-1 · Dub'), 'dub');
  assert.equal(classifyServerVariant('H-SUB · Sub'), 'sub');
  assert.equal(classifyServerVariant('Vidstream-2 (dub)'), 'dub');
  assert.equal(classifyServerVariant('Server 2'), null);
  assert.equal(classifyServerVariant('Dubai mirror'), null);
});

test('a stated variant beats the name', () => {
  assert.equal(serverVariant({ name: 'HD-1', variant: 'dub' }), 'dub');
  assert.equal(serverVariant({ name: 'Sub only', variant: 'dub' }), 'dub');
  assert.equal(serverVariant({ name: 'HD-1 · Sub' }), 'sub');
});

test('serverBaseName drops the variant words', () => {
  assert.equal(serverBaseName('HD-1 · Dub'), 'hd-1');
  assert.equal(serverBaseName('HD-1 (sub)'), 'hd-1');
  assert.equal(serverBaseName('Vidstream-2 (dub)'), 'vidstream-2');
});

const ak = (name: string, variant: 'sub' | 'dub'): Server => ({ name, id: name + variant, variant });
// Anikoto's real order: four sub servers, then the same four in dub.
const ANIKOTO = [
  ak('HD-1 (sub)', 'sub'), ak('Vidstream-2 (sub)', 'sub'), ak('Vidstream-1 (sub)', 'sub'), ak('VidPlay (sub)', 'sub'),
  ak('HD-1 (dub)', 'dub'), ak('Vidstream-2 (dub)', 'dub'), ak('Vidstream-1 (dub)', 'dub'), ak('VidPlay (dub)', 'dub')
];

test('Prefer dub reaches dub servers listed after four sub ones, and falls back within dub', () => {
  const q = startQueue(ANIKOTO, { prefs: 'dub' });
  assert.deepEqual(q.map((s) => s.name), ['HD-1 (dub)', 'Vidstream-2 (dub)', 'Vidstream-1 (dub)', 'VidPlay (dub)']);
});

test('the last episode\'s server leads; with a preference, its twin in that variant', () => {
  assert.equal(startQueue(ANIKOTO, { prefs: 'none', lastName: 'VidPlay (dub)' })[0].name, 'VidPlay (dub)');
  assert.equal(startQueue(ANIKOTO, { prefs: 'dub', lastName: 'Vidstream-1 (sub)' })[0].name, 'Vidstream-1 (dub)');
  assert.equal(startQueue(ANIKOTO, { prefs: 'sub', lastName: 'Vidstream-1 (sub)' })[0].name, 'Vidstream-1 (sub)');
});

test('no preference never reorders beyond the last server (ad-free order kept)', () => {
  assert.deepEqual(startQueue(ANIKOTO, { prefs: 'none' }).map((s) => s.name), ANIKOTO.slice(0, 4).map((s) => s.name));
});

test('servers with no variant sit between the preferred and the other variant', () => {
  const list = [ak('A (sub)', 'sub'), { name: 'Plain', id: 'p' }, ak('B (dub)', 'dub')];
  assert.deepEqual(startQueue(list, { prefs: 'dub' }).map((s) => s.name), ['B (dub)', 'Plain', 'A (sub)']);
});
