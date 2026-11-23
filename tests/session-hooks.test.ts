/**
 * Unit tests for the session webRequest dispatcher (
 * core/session-hooks.ts). The run* functions are pure; attach() is tested
 * against a fake session to verify the single-listener wiring.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SessionHooks,
  runBeforeRequest,
  runBeforeSendHeaders,
  runOnHeadersReceived,
  type HookRequestDetails,
  type HookBeforeSendDetails,
  type HookHeadersReceivedDetails,
  type RequestHandler
} from '../core/session-hooks';

const req = (over: Partial<HookRequestDetails> = {}): HookRequestDetails => ({
  id: 1,
  url: 'https://ads.example/tracker.js',
  method: 'GET',
  resourceType: 'script',
  referrer: '',
  ...over
});

test('runBeforeRequest: first cancel wins, later handlers skipped', () => {
  const calls: string[] = [];
  const handlers: RequestHandler[] = [
    { name: 'a', beforeRequest: () => { calls.push('a'); return undefined; } },
    { name: 'b', beforeRequest: () => { calls.push('b'); return { cancel: true }; } },
    { name: 'c', beforeRequest: () => { calls.push('c'); return { cancel: true }; } }
  ];
  assert.deepEqual(runBeforeRequest(handlers, req()), { cancel: true });
  assert.deepEqual(calls, ['a', 'b']);
});

test('runBeforeRequest: redirect wins, non-decisions pass through', () => {
  const handlers: RequestHandler[] = [
    { name: 'a', beforeRequest: () => ({ cancel: false }) },
    { name: 'b', beforeRequest: () => ({ redirectURL: 'https://safe.example/' }) }
  ];
  assert.deepEqual(runBeforeRequest(handlers, req()), {
    redirectURL: 'https://safe.example/'
  });
  assert.equal(runBeforeRequest([{ name: 'a', beforeRequest: () => undefined }], req()), undefined);
  assert.equal(runBeforeRequest([], req()), undefined);
  assert.equal(runBeforeRequest([{ name: 'no-br', name2: true } as RequestHandler], req()), undefined);
});

test('runBeforeRequest: throwing handler is reported and skipped', () => {
  const errors: string[] = [];
  const handlers: RequestHandler[] = [
    { name: 'bad', beforeRequest: () => { throw new Error('boom'); } },
    { name: 'good', beforeRequest: () => ({ cancel: true }) }
  ];
  assert.deepEqual(
    runBeforeRequest(handlers, req(), (name, _e) => errors.push(name)),
    { cancel: true }
  );
  assert.deepEqual(errors, ['bad']);
});

test('runBeforeSendHeaders: merges in order, later handlers win', () => {
  const handlers: RequestHandler[] = [
    {
      name: 'a',
      beforeSendHeaders: () => ({ requestHeaders: { 'User-Agent': 'one', Accept: '*/*' } })
    },
    {
      name: 'b',
      beforeSendHeaders: () => ({ requestHeaders: { Accept: 'text/plain', 'X-Extra': 'yes' } })
    }
  ];
  const d = runBeforeSendHeaders(handlers, { ...req(), requestHeaders: { Host: 'ads.example' } });
  assert.deepEqual(d, {
    requestHeaders: { 'User-Agent': 'one', Accept: 'text/plain', 'X-Extra': 'yes' }
  });
  assert.equal(
    runBeforeSendHeaders([{ name: 'a', beforeSendHeaders: () => undefined }], {
      ...req(),
      requestHeaders: {}
    }),
    undefined
  );
});

test('runBeforeSendHeaders: throwing handler is skipped, merge continues', () => {
  const errors: string[] = [];
  const handlers: RequestHandler[] = [
    { name: 'bad', beforeSendHeaders: () => { throw new Error('boom'); } },
    { name: 'good', beforeSendHeaders: () => ({ requestHeaders: { 'X-Extra': 'yes' } }) }
  ];
  assert.deepEqual(
    runBeforeSendHeaders(handlers, { ...req(), requestHeaders: {} }, (n) => errors.push(n)),
    { requestHeaders: { 'X-Extra': 'yes' } }
  );
  assert.deepEqual(errors, ['bad']);
});

test('runOnHeadersReceived: merges, later wins, null clears', () => {
  const base: HookHeadersReceivedDetails = {
    ...req(),
    statusLine: 'HTTP/1.1 200 OK',
    statusCode: 200,
    responseHeaders: { 'Content-Type': ['text/html'], 'X-Original': ['1'] }
  };
  const handlers: RequestHandler[] = [
    { name: 'a', onHeadersReceived: () => ({ responseHeaders: { 'X-A': ['a'] } }) },
    { name: 'b', onHeadersReceived: () => ({ responseHeaders: { 'X-A': ['b'] } }) }
  ];
  assert.deepEqual(runOnHeadersReceived(handlers, base), {
    responseHeaders: { 'X-A': ['b'] }
  });
  const clearing: RequestHandler[] = [
    { name: 'a', onHeadersReceived: () => ({ responseHeaders: { 'X-A': ['a'] } }) },
    { name: 'b', onHeadersReceived: () => ({ responseHeaders: null }) }
  ];
  assert.deepEqual(runOnHeadersReceived(clearing, base), { responseHeaders: null });
  const afterClear: RequestHandler[] = [
    { name: 'a', onHeadersReceived: () => ({ responseHeaders: null }) },
    { name: 'b', onHeadersReceived: () => ({ responseHeaders: { 'X-B': ['b'] } }) }
  ];
  assert.deepEqual(runOnHeadersReceived(afterClear, base), { responseHeaders: { 'X-B': ['b'] } });
  assert.equal(
    runOnHeadersReceived([{ name: 'a', onHeadersReceived: () => undefined }], base),
    undefined
  );
});

test('runOnHeadersReceived: throwing handler is skipped, merge continues', () => {
  const errors: string[] = [];
  const base: HookHeadersReceivedDetails = {
    ...req(),
    statusLine: 'HTTP/1.1 200 OK',
    statusCode: 200,
    responseHeaders: {}
  };
  const handlers: RequestHandler[] = [
    { name: 'bad', onHeadersReceived: () => { throw new Error('boom'); } },
    { name: 'good', onHeadersReceived: () => ({ responseHeaders: { 'X-B': ['b'] } }) }
  ];
  assert.deepEqual(
    runOnHeadersReceived(handlers, base, (n) => errors.push(n)),
    { responseHeaders: { 'X-B': ['b'] } }
  );
  assert.deepEqual(errors, ['bad']);
});

function makeFakeSession() {
  const captured: { br?: Function; bsh?: Function; hr?: Function } = {};
  const session = {
    webRequest: {
      onBeforeRequest: (l: Function) => { captured.br = l; },
      onBeforeSendHeaders: (l: Function) => { captured.bsh = l; },
      onHeadersReceived: (l: Function) => { captured.hr = l; }
    }
  };
  return { session, captured };
}

test('SessionHooks: registers in order and attaches a single listener per event', () => {
  const hooks = new SessionHooks();
  hooks.register({ name: 'first', beforeRequest: () => ({ cancel: true }) });
  hooks.register({ name: 'second', beforeSendHeaders: () => ({ requestHeaders: { A: '1' } }) });
  assert.deepEqual(hooks.registered(), ['first', 'second']);

  const { session, captured } = makeFakeSession();
  hooks.attach(session as never);
  assert.ok(captured.br && captured.bsh && captured.hr);

  // A second attach on the same session must not replace the listeners.
  hooks.attach(session as never);
  const before = captured.br;
  hooks.attach(session as never);
  assert.equal(captured.br, before);

  // Fire a beforeRequest through the captured listener: the first handler
  // cancels, and the callback gets the decision synchronously.
  const decisions: { cancel?: boolean; redirectURL?: string }[] = [];
  (captured.br as Function)({ ...req() }, (r: { cancel?: boolean; redirectURL?: string }) => {
    decisions.push(r);
  });
  assert.deepEqual(decisions, [{ cancel: true }]);
});

test('SessionHooks: allow-through when no handler decides', () => {
  const hooks = new SessionHooks();
  hooks.register({ name: 'noop', beforeRequest: () => undefined });
  const { session, captured } = makeFakeSession();
  hooks.attach(session as never);
  const decisions: { cancel?: boolean; redirectURL?: string }[] = [];
  (captured.br as Function)({ ...req() }, (r: { cancel?: boolean; redirectURL?: string }) => {
    decisions.push(r);
  });
  assert.deepEqual(decisions, [{}]);
});

/* ------------------------------------------------------------------ */
/* explicit set/removeHeaders (infrastructure) */
/* ------------------------------------------------------------------ */

const sendDetails = (headers: Record<string, string>): HookBeforeSendDetails => ({
  ...req({ url: 'https://co.animeheaven.me/media/1.mp4', resourceType: 'media' }),
  requestHeaders: headers
});

const MEDIA_HEADERS = {
  Host: 'co.animeheaven.me',
  'sec-fetch-site': 'cross-site',
  Range: 'bytes=0-',
  Referer: 'file:///app/index.html'
};

test('runBeforeSendHeaders: no handler mutates -> decision is undefined (listener stays a no-op)', () => {
  const d = runBeforeSendHeaders(
    [
      { name: 'a', beforeSendHeaders: () => undefined },
      { name: 'b', beforeRequest: () => undefined } // no beforeSendHeaders at all
    ],
    sendDetails(MEDIA_HEADERS)
  );
  assert.equal(d, undefined);
});

test('runBeforeSendHeaders: removeHeaders is case-insensitive against the incoming key casing', () => {
  for (const incoming of ['sec-fetch-site', 'Sec-Fetch-Site', 'SEC-FETCH-SITE']) {
    const d = runBeforeSendHeaders(
      [{ name: 'media', beforeSendHeaders: () => ({ removeHeaders: ['Sec-Fetch-Site'] }) }],
      sendDetails({ ...MEDIA_HEADERS, [incoming]: 'cross-site' })
    );
    assert.ok(d?.requestHeaders);
    assert.ok(
      !Object.keys(d.requestHeaders).some((k) => k.toLowerCase() === 'sec-fetch-site'),
      `${incoming} should have been removed`
    );
  }
});

test('runBeforeSendHeaders: COMPLETENESS - the anti-footgun assertion', () => {
  // Electron replaces the whole outgoing header set with the returned map, so a
  // handler that wants one header gone must not have to restate (or lose) the
  // others. Every incoming header except the removed one must survive.
  const d = runBeforeSendHeaders(
    [{ name: 'media', beforeSendHeaders: () => ({ removeHeaders: ['sec-fetch-site'] }) }],
    sendDetails(MEDIA_HEADERS)
  );
  assert.ok(d?.requestHeaders);
  const expected = Object.entries(MEDIA_HEADERS).filter(([k]) => k !== 'sec-fetch-site');
  assert.deepEqual(Object.entries(d.requestHeaders).sort(), expected.sort());
});

test('runBeforeSendHeaders: set overrides one header and cannot duplicate it under another casing', () => {
  const d = runBeforeSendHeaders(
    [{ name: 'h', beforeSendHeaders: () => ({ set: { 'Range': 'bytes=100-' } }) }],
    sendDetails(MEDIA_HEADERS)
  );
  assert.ok(d?.requestHeaders);
  assert.equal(d.requestHeaders.Range, 'bytes=100-');
  assert.deepEqual(
    Object.keys(d.requestHeaders).filter((k) => k.toLowerCase() === 'range'),
    ['Range'],
    'the same header must not appear twice with different casing'
  );
  assert.equal(d.requestHeaders['sec-fetch-site'], 'cross-site', 'untouched headers survive');
});

test('runBeforeSendHeaders: within one handler, removeHeaders wins over set for the same name', () => {
  const d = runBeforeSendHeaders(
    [
      {
        name: 'h',
        beforeSendHeaders: () => ({ set: { 'sec-fetch-site': 'none' }, removeHeaders: ['Sec-Fetch-Site'] })
      }
    ],
    sendDetails(MEDIA_HEADERS)
  );
  assert.ok(d?.requestHeaders);
  assert.ok(!Object.keys(d.requestHeaders).some((k) => k.toLowerCase() === 'sec-fetch-site'));
});

test('runBeforeSendHeaders: two handlers - registration order decides the winner', () => {
  const h1: RequestHandler = { name: 'first', beforeSendHeaders: () => ({ set: { 'X-K': '1' } }) };
  const h2: RequestHandler = { name: 'second', beforeSendHeaders: () => ({ set: { 'X-K': '2' } }) };
  assert.equal(runBeforeSendHeaders([h1, h2], sendDetails({}))?.requestHeaders?.['X-K'], '2');
  assert.equal(runBeforeSendHeaders([h2, h1], sendDetails({}))?.requestHeaders?.['X-K'], '1');
});

test('runBeforeSendHeaders: a throwing handler is reported, skipped, and the other mutation still applies', () => {
  const errors: string[] = [];
  const d = runBeforeSendHeaders(
    [
      { name: 'bad', beforeSendHeaders: () => { throw new Error('extension exploded'); } },
      { name: 'good', beforeSendHeaders: () => ({ removeHeaders: ['sec-fetch-site'] }) }
    ],
    sendDetails(MEDIA_HEADERS),
    (n) => errors.push(n)
  );
  assert.deepEqual(errors, ['bad']);
  assert.ok(d?.requestHeaders);
  assert.ok(!Object.keys(d.requestHeaders).some((k) => k.toLowerCase() === 'sec-fetch-site'));
  assert.equal(d.requestHeaders.Host, 'co.animeheaven.me');
});

test('runBeforeSendHeaders: legacy full-map replacement is unchanged when no copy-based handler runs', () => {
  // Same expectation as the older test above: the legacy map is the whole
  // outgoing set, Host included not. Kept deliberately - old behaviour pinned.
  const d = runBeforeSendHeaders(
    [{ name: 'legacy', beforeSendHeaders: () => ({ requestHeaders: { 'X-Only': '1' } }) }],
    sendDetails(MEDIA_HEADERS)
  );
  assert.deepEqual(d, { requestHeaders: { 'X-Only': '1' } });
});

test('runBeforeSendHeaders: once a copy-based handler runs, a legacy map becomes an override, not a wipe', () => {
  const d = runBeforeSendHeaders(
    [
      { name: 'copy', beforeSendHeaders: () => ({ removeHeaders: ['sec-fetch-site'] }) },
      { name: 'legacy', beforeSendHeaders: () => ({ requestHeaders: { Range: 'bytes=5-' } }) }
    ],
    sendDetails(MEDIA_HEADERS)
  );
  assert.ok(d?.requestHeaders);
  assert.equal(d.requestHeaders.Host, 'co.animeheaven.me', 'headers are not silently lost');
  assert.equal(d.requestHeaders.Range, 'bytes=5-', 'the legacy handler still wins per name');
  assert.ok(!Object.keys(d.requestHeaders).some((k) => k.toLowerCase() === 'sec-fetch-site'));
});

test('runBeforeSendHeaders: malformed mutation shapes are ignored, not crashed on', () => {
  const d = runBeforeSendHeaders(
    [
      { name: 'junk1', beforeSendHeaders: () => ({ removeHeaders: 'not-an-array' as never }) },
      { name: 'junk2', beforeSendHeaders: () => ({ removeHeaders: [null, 42, ''] as never }) },
      { name: 'ok', beforeSendHeaders: () => ({ removeHeaders: ['referer'] }) }
    ],
    sendDetails(MEDIA_HEADERS)
  );
  assert.ok(d?.requestHeaders);
  assert.ok(!('referer' in d.requestHeaders));
  assert.equal(d.requestHeaders.Host, 'co.animeheaven.me');
});
