/** an embed gets the Referer its source declared, and nothing more. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EmbedReferers,
  allowedEmbedReferer,
  embedRefererMutation,
  EMBED_REFERER_MAX,
  EMBED_REFERER_TTL_MS
} from '../core/embed-referer';

const EMBED = 'https://megaplay.buzz/stream/s-2/107257/sub?s=tcdn';
const BASE = 'https://anikototv.to';

test('only the source’s own host family may be claimed, reduced to its origin', () => {
  assert.equal(allowedEmbedReferer('https://anikototv.to/watch/x', BASE), 'https://anikototv.to/');
  assert.equal(allowedEmbedReferer('https://www.example.tv/', 'https://www.example.tv'), 'https://www.example.tv/');
  assert.equal(allowedEmbedReferer('https://example.tv/', 'https://www.example.tv'), 'https://example.tv/');
  assert.equal(allowedEmbedReferer('https://google.com/', BASE), null);
  assert.equal(allowedEmbedReferer('https://anikototv.to.evil.net/', BASE), null);
  assert.equal(allowedEmbedReferer('file:///etc/passwd', BASE), null);
  assert.equal(allowedEmbedReferer(undefined, BASE), null);
});

test('the declared Referer is set on that exact frame document when none was sent', () => {
  const s = new EmbedReferers();
  assert.ok(s.remember(EMBED, 'https://anikototv.to/', BASE));
  assert.deepEqual(embedRefererMutation({ url: EMBED, resourceType: 'subFrame', requestHeaders: {} }, s), {
    set: { Referer: 'https://anikototv.to/' }
  });
  assert.deepEqual(embedRefererMutation({ url: EMBED, resourceType: 'mainFrame', requestHeaders: {} }, s), {
    set: { Referer: 'https://anikototv.to/' }
  });
});

test('never for other URLs, sub-resources, or requests that already carry a Referer', () => {
  const s = new EmbedReferers();
  s.remember(EMBED, 'https://anikototv.to/', BASE);
  assert.equal(embedRefererMutation({ url: EMBED + '&x=1', resourceType: 'subFrame', requestHeaders: {} }, s), undefined);
  assert.equal(embedRefererMutation({ url: EMBED, resourceType: 'script', requestHeaders: {} }, s), undefined);
  assert.equal(embedRefererMutation({ url: EMBED, resourceType: 'xhr', requestHeaders: {} }, s), undefined);
  assert.equal(
    embedRefererMutation({ url: EMBED, resourceType: 'subFrame', requestHeaders: { referer: 'http://192.168.1.2:47800/' } }, s),
    undefined
  );
});

test('a rejected Referer is not remembered', () => {
  const s = new EmbedReferers();
  assert.equal(s.remember(EMBED, 'https://google.com/', BASE), false);
  assert.equal(s.size(), 0);
});

test('entries expire and the store is bounded', () => {
  let t = 0;
  const s = new EmbedReferers(() => t);
  s.remember(EMBED, 'https://anikototv.to/', BASE);
  t = EMBED_REFERER_TTL_MS + 1;
  assert.equal(s.refererFor(EMBED), undefined);
  for (let i = 0; i < EMBED_REFERER_MAX + 10; i++) s.remember(`https://megaplay.buzz/e/${i}`, BASE + '/', BASE);
  assert.equal(s.size(), EMBED_REFERER_MAX);
  assert.equal(s.refererFor('https://megaplay.buzz/e/0'), undefined, 'oldest dropped');
  assert.ok(s.refererFor(`https://megaplay.buzz/e/${EMBED_REFERER_MAX + 9}`));
});
