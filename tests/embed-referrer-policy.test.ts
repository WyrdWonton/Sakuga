/** the phone embed sends its origin only when the source asks for a Referer. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { embedReferrerPolicy } from '../shared/embed-referrer';

test('origin only for remote embeds whose stream declares a Referer', () => {
  const withRef = { type: 'embed', headers: { Referer: 'https://anikototv.to/' } };
  assert.equal(embedReferrerPolicy(true, withRef), 'origin');
  assert.equal(embedReferrerPolicy(false, withRef), null, 'desktop is handled by main');
  assert.equal(embedReferrerPolicy(true, { type: 'embed' }), null);
  assert.equal(embedReferrerPolicy(true, { type: 'hls', headers: { Referer: 'x' } }), null);
});

test('the player sets the policy before the embed navigates', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'views', 'player.ts'), 'utf8');
  const policy = src.indexOf('embedReferrerPolicy(remote, stream)');
  assert.ok(policy > 0, 'player uses embedReferrerPolicy');
  assert.ok(policy < src.indexOf('f.src = stream.url'), 'policy is applied before the first src');
});
