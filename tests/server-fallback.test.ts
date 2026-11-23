/**
 * Tests for the pure server-fallback ordering.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { orderServerAttempts, orderServersForDisplay } from '../shared/server-fallback';
import type { Server } from '../shared/extension-api';

function srv(id: string, name?: string): Server {
  return { id, name: name ?? id };
}

test('last good server first, then preferred, then listed order', () => {
  const servers = [srv('a'), srv('b'), srv('c'), srv('d')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: 'c',
    preferredServerName: 'b',
    embedServerIds: []
  });
  assert.deepEqual(out.map((s) => s.id), ['c', 'b', 'a', 'd']);
});

test('embed servers come last when non-embeds exist', () => {
  const servers = [srv('e1', 'Embed-1'), srv('a'), srv('e2', 'Embed-2'), srv('b')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: null,
    preferredServerName: '',
    embedServerIds: ['e1', 'e2']
  });
  assert.deepEqual(out.map((s) => s.id), ['a', 'b', 'e1', 'e2']);
});

test('embed servers keep normal order when they are the only ones', () => {
  const servers = [srv('e1'), srv('e2'), srv('e3')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: 'e3',
    preferredServerName: 'e2',
    embedServerIds: ['e1', 'e2', 'e3']
  });
  assert.deepEqual(out.map((s) => s.id), ['e3', 'e2', 'e1']);
});

test('unknown last good id and preferred name are ignored', () => {
  const servers = [srv('a'), srv('b')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: 'gone',
    preferredServerName: 'Nope',
    embedServerIds: []
  });
  assert.deepEqual(out.map((s) => s.id), ['a', 'b']);
});

test('caps at maxAttempts (default 4)', () => {
  const servers = [srv('a'), srv('b'), srv('c'), srv('d'), srv('e'), srv('f')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: null,
    preferredServerName: '',
    embedServerIds: []
  });
  assert.equal(out.length, 4);
  assert.deepEqual(out.map((s) => s.id), ['a', 'b', 'c', 'd']);
});

test('explicit maxAttempts and oversized values', () => {
  const servers = [srv('a'), srv('b'), srv('c')];
  const small = orderServerAttempts({
    servers,
    lastGoodServerId: 'c',
    preferredServerName: 'b',
    embedServerIds: [],
    maxAttempts: 2
  });
  assert.deepEqual(small.map((s) => s.id), ['c', 'b']);
  const big = orderServerAttempts({
    servers,
    lastGoodServerId: null,
    preferredServerName: '',
    embedServerIds: [],
    maxAttempts: 99
  });
  assert.equal(big.length, 3);
});

test('empty server list returns empty order', () => {
  assert.deepEqual(
    orderServerAttempts({
      servers: [],
      lastGoodServerId: 'x',
      preferredServerName: '',
      embedServerIds: []
    }),
    []
  );
});

test('last good and preferred pointing at the same server keeps one slot', () => {
  const servers = [srv('a'), srv('b'), srv('c')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: 'b',
    preferredServerName: 'b',
    embedServerIds: []
  });
  assert.deepEqual(out.map((s) => s.id), ['b', 'a', 'c']);
});

test('does not mutate the input list', () => {
  const servers = [srv('a'), srv('b'), srv('c')];
  const copy = [...servers];
  orderServerAttempts({
    servers,
    lastGoodServerId: 'c',
    preferredServerName: 'b',
    embedServerIds: []
  });
  assert.deepEqual(servers, copy);
});

test('preferAdFree false keeps embed servers in listed order', () => {
  const servers = [srv('e1', 'Embed-1'), srv('a'), srv('e2', 'Embed-2'), srv('b')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: null,
    preferredServerName: '',
    embedServerIds: ['e1', 'e2'],
    preferAdFree: false
  });
  assert.deepEqual(out.map((s) => s.id), ['e1', 'a', 'e2', 'b']);
});

test('preferAdFree omitted defaults to on (embeds last)', () => {
  const servers = [srv('e1', 'Embed-1'), srv('a'), srv('e2', 'Embed-2'), srv('b')];
  const out = orderServerAttempts({
    servers,
    lastGoodServerId: null,
    preferredServerName: '',
    embedServerIds: ['e1', 'e2']
  });
  assert.deepEqual(out.map((s) => s.id), ['a', 'b', 'e1', 'e2']);
});

test('orderServersForDisplay moves known embeds back only when on', () => {
  const servers = [srv('e1', 'Embed-1'), srv('a'), srv('e2', 'Embed-2'), srv('b')];
  assert.deepEqual(
    orderServersForDisplay(servers, ['e1', 'e2'], true).map((s) => s.id),
    ['a', 'b', 'e1', 'e2']
  );
  assert.deepEqual(
    orderServersForDisplay(servers, ['e1', 'e2'], false).map((s) => s.id),
    ['e1', 'a', 'e2', 'b']
  );
  // Unknown ids are simply ignored.
  assert.deepEqual(
    orderServersForDisplay(servers, ['zzz'], true).map((s) => s.id),
    ['e1', 'a', 'e2', 'b']
  );
  // The input array is not mutated.
  const copy = servers.map((s) => s.id);
  orderServersForDisplay(servers, ['e1', 'e2'], true);
  assert.deepEqual(servers.map((s) => s.id), copy);
});
