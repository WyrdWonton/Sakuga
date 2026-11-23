/**
 * the media-headers handler as main.ts wires it, driven
 * through the real dispatcher (core/session-hooks.ts) against a fake session.
 *
 * What this proves: the request that is about loses exactly one header
 * and keeps every other byte of its header set, and requests to any other host
 * are not touched at all (the listener stays a no-op). It also pins the
 * registration order, because registration order is execution order.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionHooks } from '../core/session-hooks';
import { mediaHeaderMutation } from '../core/extensions/media-header-rules';
import { setMediaHeaderSources, mediaHeadersSettled } from '../core/extensions/media-header-rules';
import type { LoadedExtension } from '../core/extensions/loader';

const ahExt = {
  metadata: { id: 'animeheaven', name: 'AnimeHeaven', version: '1.1.0', baseUrl: 'https://animeheaven.me' },
  search: async () => [],
  getDetails: async () => ({}),
  getEpisodes: async () => [],
  getServers: async () => [],
  getStream: async () => ({}),
  mediaHeaders: async () => [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }]
} as unknown as LoadedExtension;

function makeFakeSession() {
  const captured: Record<string, Function> = {};
  const session = {
    webRequest: {
      onBeforeRequest: (l: Function) => { captured.beforeRequest = l; },
      onBeforeSendHeaders: (l: Function) => { captured.beforeSendHeaders = l; },
      onHeadersReceived: (l: Function) => { captured.headersReceived = l; }
    }
  };
  return { session: session as never, captured };
}

/** Exactly the registration sequence core/main.ts performs. */
function buildHooks(): { hooks: SessionHooks; captured: Record<string, Function> } {
  const hooks = new SessionHooks();
  hooks.register({
    name: 'adblock',
    beforeRequest: (d) => (d.url.includes('/tracker.js') ? { cancel: true } : undefined),
    onHeadersReceived: (d) =>
      d.url.includes('/tracker.js') ? { responseHeaders: null } : undefined
  });
  hooks.register({
    name: 'embed-strict',
    onHeadersReceived: (d) =>
      d.url.includes('/embed') ? { responseHeaders: { 'content-security-policy': ['sandbox'] } } : undefined
  });
  // last, so a removal applied here also wins over any other handler's
  // request-header work.
  hooks.register({ name: 'media-headers', beforeSendHeaders: (d) => mediaHeaderMutation(d.url) });
  const { session, captured } = makeFakeSession();
  hooks.attach(session);
  return { hooks, captured };
}

async function withRules() {
  setMediaHeaderSources([ahExt]);
  await mediaHeadersSettled();
}

const OUTGOING = {
  Host: 'co.animeheaven.me',
  Connection: 'keep-alive',
  'Content-Type': 'text/html;charset=UTF-8',
  Accept: '*/*',
  'Accept-Encoding': 'gzip, deflate, br',
  'Accept-Language': 'en-US',
  Range: 'bytes=0-',
  Referer: 'file:///app/index.html',
  Origin: 'file://',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'no-cors',
  'Sec-Fetch-Dest': 'video',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Sakuga/0.5.3'
};

test('registration order is adblock -> embed-strict -> media-headers', async () => {
  const { hooks } = buildHooks();
  assert.deepEqual(hooks.registered(), ['adblock', 'embed-strict', 'media-headers']);
});

test('the AnimeHeaven media request loses Sec-Fetch-Site and keeps every other header', async () => {
  await withRules();
  const { captured } = buildHooks();
  let decision: Record<string, unknown> | undefined;
  captured.beforeSendHeaders(
    {
      id: 1,
      url: 'https://co.animeheaven.me/v/1341.mp4?k=abc',
      method: 'GET',
      resourceType: 'media',
      referrer: 'file:///app/index.html',
      requestHeaders: { ...OUTGOING }
    },
    (r: Record<string, unknown>) => { decision = r; }
  );
  assert.ok(decision, 'a decision object must be returned');
  const sent = (decision as { requestHeaders: Record<string, string> }).requestHeaders;
  assert.ok(sent, 'the decision must carry requestHeaders');
  const surviving = Object.entries(OUTGOING).filter(([k]) => k !== 'Sec-Fetch-Site');
  assert.deepEqual(Object.entries(sent).sort(), surviving.sort(), 'exactly one header may differ');
  assert.ok(!Object.keys(sent).some((k) => k.toLowerCase() === 'sec-fetch-site'));
  // the sibling Sec-Fetch headers are NOT collateral damage
  assert.equal(sent['Sec-Fetch-Mode'], 'no-cors');
  assert.equal(sent['Sec-Fetch-Dest'], 'video');
});

test('a request to any other host is byte-identical (listener callback gets {})', async () => {
  await withRules();
  const { captured } = buildHooks();
  let decision: Record<string, unknown> | undefined;
  captured.beforeSendHeaders(
    {
      id: 2,
      url: 'https://example.org/media.mp4',
      method: 'GET',
      resourceType: 'media',
      referrer: '',
      requestHeaders: { ...OUTGOING, Host: 'example.org' }
    },
    (r: Record<string, unknown>) => { decision = r; }
  );
  assert.deepEqual(decision, {}, 'no mutation may be returned for an unrelated host');
});

test('the suffix trap host keeps its headers', async () => {
  await withRules();
  const { captured } = buildHooks();
  let decision: Record<string, unknown> | undefined;
  captured.beforeSendHeaders(
    {
      id: 3,
      url: 'https://animeheaven.me.attacker.example/media.mp4',
      method: 'GET',
      resourceType: 'media',
      referrer: '',
      requestHeaders: { ...OUTGOING, Host: 'animeheaven.me.attacker.example' }
    },
    (r: Record<string, unknown>) => { decision = r; }
  );
  assert.deepEqual(decision, {});
});

test('with no rules cached the listener is inert for every request', async () => {
  setMediaHeaderSources([]);
  await mediaHeadersSettled();
  const { captured } = buildHooks();
  let decision: Record<string, unknown> | undefined;
  captured.beforeSendHeaders(
    {
      id: 4,
      url: 'https://rk.animeheaven.me/v.mp4',
      method: 'GET',
      resourceType: 'media',
      referrer: '',
      requestHeaders: { ...OUTGOING }
    },
    (r: Record<string, unknown>) => { decision = r; }
  );
  assert.deepEqual(decision, {});
});

test('the media-headers handler does not disturb adblock or embed-strict decisions', async () => {
  await withRules();
  const { captured } = buildHooks();
  let cancel: Record<string, unknown> | undefined;
  captured.beforeRequest(
    { id: 5, url: 'https://co.animeheaven.me/tracker.js', method: 'GET', resourceType: 'script', referrer: '' },
    (r: Record<string, unknown>) => { cancel = r; }
  );
  assert.deepEqual(cancel, { cancel: true }, 'adblock still cancels');

  let headers: Record<string, unknown> | undefined;
  captured.headersReceived(
    {
      id: 6,
      url: 'https://co.animeheaven.me/embed/1',
      method: 'GET',
      resourceType: 'document',
      referrer: '',
      statusLine: 'HTTP/1.1 200 OK',
      statusCode: 200,
      responseHeaders: { 'content-type': ['text/html'] }
    },
    (r: Record<string, unknown>) => { headers = r; }
  );
  assert.deepEqual(headers, {
    responseHeaders: { 'content-security-policy': ['sandbox'] }
  });
});

test('a file:// page request in the same session is never matched by a host rule', async () => {
  await withRules();
  const { captured } = buildHooks();
  let decision: Record<string, unknown> | undefined;
  captured.beforeSendHeaders(
    {
      id: 7,
      url: 'file:///app/index.html',
      method: 'GET',
      resourceType: 'document',
      referrer: '',
      requestHeaders: {}
    },
    (r: Record<string, unknown>) => { decision = r; }
  );
  assert.deepEqual(decision, {});
});
