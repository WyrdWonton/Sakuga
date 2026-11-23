/**
 * resolver integration into the stream call.
 *
 * Hermetic: no Electron, no network, no data dir. Tests the pure decision +
 * mapping helpers (core/resolver/integration.ts), the ids-only surface of
 * stream:get (source assertion, the same style as remote-policy.test.ts),
 * and the remote channel policy for the new stream:cancel channel.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  shouldResolveEmbed,
  streamKey,
  toFallbackStream,
  toResolvedStream
} from '../core/resolver/integration';
import { classify } from '../core/remote/policy';
import type { Stream } from '../shared/extension-api';

test('3a: shouldResolveEmbed decision matrix', () => {
  // non-embed results never resolve (they already play natively)
  assert.equal(shouldResolveEmbed('hls', 'always', true, false), false);
  assert.equal(shouldResolveEmbed('mp4', 'always', false, false), false);
  // off / unset = never
  assert.equal(shouldResolveEmbed('embed', 'off', true, false), false);
  assert.equal(shouldResolveEmbed('embed', undefined, true, false), false);
  // auto = remote clients only
  assert.equal(shouldResolveEmbed('embed', 'auto', false, false), false);
  assert.equal(shouldResolveEmbed('embed', 'auto', true, false), true);
  // always = everyone
  assert.equal(shouldResolveEmbed('embed', 'always', false, false), true);
  assert.equal(shouldResolveEmbed('embed', 'always', true, false), true);
  // a remembered failure short-circuits to the iframe fallback
  assert.equal(shouldResolveEmbed('embed', 'always', true, true), false);
  assert.equal(shouldResolveEmbed('embed', 'auto', true, true), false);
});

test('4b: per-server override wins over scope + failure memory (off still wins)', () => {
  // force resolver: works even on a desktop auto scope, and overrides a
  // remembered failure (the user explicitly wants this server resolved)
  assert.equal(shouldResolveEmbed('embed', 'auto', false, false, true), true);
  assert.equal(shouldResolveEmbed('embed', 'auto', false, true, true), true);
  assert.equal(shouldResolveEmbed('embed', 'always', true, true, true), true);
  // force iframe: beats 'always' and a missing failure
  assert.equal(shouldResolveEmbed('embed', 'always', false, false, false), false);
  assert.equal(shouldResolveEmbed('embed', 'always', true, false, false), false);
  // null/undefined = follow the global setting exactly
  assert.equal(shouldResolveEmbed('embed', 'always', false, false, null), true);
  assert.equal(shouldResolveEmbed('embed', 'auto', false, false, null), false);
  assert.equal(shouldResolveEmbed('embed', 'auto', true, false), true);
  // a global "off" disables the resolver even when the override forces on
  assert.equal(shouldResolveEmbed('embed', 'off', true, false, true), false);
});

test('3a: streamKey is ids only, never a URL', () => {
  assert.equal(streamKey('anikoto', 'server-1'), 'anikoto::server-1');
  assert.equal(streamKey('reanime', 's2'), 'reanime::s2');
});

test('3a: toResolvedStream marks resolved and keeps the embed url', () => {
  const s = toResolvedStream(
    {
      kind: 'hls',
      url: 'https://media.example/m/master.m3u8',
      headers: { 'User-Agent': 'sakuga-test' },
      subtitles: [{ label: 'en', url: 'https://media.example/subs/en.vtt' }],
      capturedMs: 1234
    },
    'https://embed.example/v.html'
  );
  assert.equal(s.type, 'hls');
  assert.equal(s.url, 'https://media.example/m/master.m3u8');
  assert.equal(s.resolved, true);
  assert.equal(s.embedUrl, 'https://embed.example/v.html');
  assert.equal(s.resolverFailed, undefined);
  assert.deepEqual(s.subtitles, [
    { lang: 'en', label: 'en', url: 'https://media.example/subs/en.vtt' }
  ]);
});

test('3a: toFallbackStream keeps the embed url and records the reason', () => {
  const embed: Stream = { url: 'https://embed.example/v.html', type: 'embed' };
  const out = toFallbackStream(embed, 'timeout');
  assert.equal(out.type, 'embed');
  assert.equal(out.url, 'https://embed.example/v.html');
  assert.equal(out.resolverFailed, 'timeout');
  assert.equal(out.resolved, undefined);
  // the original object is not mutated
  assert.equal(embed.resolverFailed, undefined);
});

test('3a: stream:get takes ids only (no URL argument exists)', () => {
  // The handler in core/ipc.ts must keep the ids-only signature
  // (extensionId, serverId) and validate both before doing anything else.
  const src = fs.readFileSync(path.join(__dirname, '../core/ipc.ts'), 'utf8');
  const m = src.match(
    /ipcMain\.handle\(\s*'anime:stream',\s*async \(_e, extensionId: string, serverId: string\): Promise<Stream>[\s\S]*?\n  \);\n/
  );
  assert.ok(m, 'anime:stream handler with the ids-only signature not found');
  const body = m[0];
  assert.ok(
    body.includes('stream:get takes ids only'),
    'ids-only guard missing from the anime:stream handler'
  );
  // the guard runs before any extension call
  const guardAt = body.indexOf('stream:get takes ids only');
  const getStreamAt = body.indexOf('.getStream(');
  assert.ok(
    guardAt !== -1 && guardAt < getStreamAt,
    'ids-only guard must run before getStream()'
  );
});

test('3a: stream:cancel is remote-allowed and stream:get stays allow', () => {
  // phones must be able to cancel an in-flight resolve; the stream call
  // itself stays allow (it only ever takes ids).
  assert.equal(classify('stream:cancel'), 'allow');
  assert.equal(classify('anime:stream'), 'allow');
});
