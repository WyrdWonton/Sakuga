/**
 * pure tests for the media header rule validator + matcher +
 * planner (core/media-headers.ts). Table-driven, no Electron, no network.
 *
 * These are the rules that keep 's fix narrow: AnimeHeaven's CDN wants
 * `Sec-Fetch-Site` gone for its own hosts; nothing else may lose a header.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRule,
  validateRules,
  ruleMatchesHost,
  hostnameOf,
  planForRequest,
  planToMutation,
  MAX_RULES
} from '../core/media-headers';

/* ------------------------------------------------------------------ */
/* validateRule - host shape                                           */
/* ------------------------------------------------------------------ */

test('validateRule accepts an exact host and a wildcard host', () => {
  assert.deepEqual(validateRule({ host: 'animeheaven.me', remove: ['sec-fetch-site'] }), {
    host: 'animeheaven.me',
    remove: ['sec-fetch-site']
  });
  assert.deepEqual(validateRule({ host: '*.ANIMEHEAVEN.me', remove: ['Sec-Fetch-Site'] }), {
    host: '*.animeheaven.me',
    remove: ['sec-fetch-site']
  });
  assert.deepEqual(validateRule({ host: 'cdn.example.com', set: { Range: 'bytes=0-' } }), {
    host: 'cdn.example.com',
    set: { Range: 'bytes=0-' }
  });
});

test('validateRule rejects malformed host patterns', () => {
  const bad: unknown[] = [
    null,
    undefined,
    42,
    'animeheaven.me',
    [],
    {},
    { host: '' },
    { host: '   ' },
    { host: 'https://animeheaven.me/' }, // scheme
    { host: 'animeheaven.me/path' }, // path
    { host: 'animeheaven.me:47800' }, // port
    { host: 'user@animeheaven.me' }, // userinfo
    { host: 'anime heaven.me' }, // whitespace
    { host: '..animeheaven.me' },
    { host: 'animeheaven..me' },
    { host: '127.0.0.1' }, // IP literal
    { host: '[::1]' },
    { host: 'com' }, // public suffix / one label
    { host: '.com' },
    { host: '*.com' },
    { host: 'co.uk' }, // registry suffix
    { host: '*.co.uk' },
    { host: 'localhost' },
    { host: '-bad.example.com' },
    { host: 'a*b.example.com' },
    { host: '*.*.example.com' }, // two wildcards
    { host: '*.a.b.c.example.com' }, // > 3 labels after the wildcard
    { host: 'a.b.c.d.e.example.com' } // > 5 labels total
  ];
  for (const r of bad) {
    assert.equal(validateRule(r), null, `should reject ${JSON.stringify(r)}`);
  }
});

test('validateRule rejects malformed header names and oversized header lists', () => {
  assert.equal(validateRule({ host: 'a.example.com', remove: ['bad name'] }), null);
  assert.equal(validateRule({ host: 'a.example.com', remove: ['x'.repeat(100)] }), null);
  assert.equal(validateRule({ host: 'a.example.com', remove: ['Sec-Fetch-Site!'] }), null);
  assert.equal(validateRule({ host: 'a.example.com', remove: ['9header'] }), null);
  assert.equal(validateRule({ host: 'a.example.com', remove: 'sec-fetch-site' }), null);
  assert.equal(validateRule({ host: 'a.example.com', set: 'x=1' }), null);
  assert.equal(validateRule({ host: 'a.example.com', set: { Bad: undefined as never } }), null);
  // CRLF in a value could forge an extra header line
  assert.equal(validateRule({ host: 'a.example.com', set: { Range: 'bytes=0-\r\nX: 1' } }), null);
  const many = Array.from({ length: 17 }, (_, i) => `X-H-${i}`);
  assert.equal(validateRule({ host: 'a.example.com', remove: many }), null);
  const atLimit = Array.from({ length: 16 }, (_, i) => `X-H-${i}`);
  assert.ok(validateRule({ host: 'a.example.com', remove: atLimit }));
});

test('validateRule normalizes: dedupes + lowercases remove names, keeps set casing', () => {
  const v = validateRule({
    host: 'a.example.com',
    remove: ['Sec-Fetch-Site', 'sec-fetch-site', 'Referer']
  });
  assert.deepEqual(v?.remove, ['sec-fetch-site', 'referer']);
  const s = validateRule({ host: 'a.example.com', set: { 'X-Thing': '1' } });
  assert.deepEqual(s?.set, { 'X-Thing': '1' });
});

test('validateRules drops invalid entries without throwing (extensions must never break the network path)', () => {
  const out = validateRules([
    { host: '*.animeheaven.me', remove: ['sec-fetch-site'] },
    null,
    { host: 'com' },
    42,
    { host: 'cdn.example.com', set: { Range: 'bytes=0-' } }
  ]);
  assert.deepEqual(out.map((r) => r.host), ['*.animeheaven.me', 'cdn.example.com']);
  assert.deepEqual(validateRules('not-an-array'), []);
  assert.deepEqual(validateRules(undefined), []);
});

/* ------------------------------------------------------------------ */
/* ruleMatchesHost - the wildcard and its traps                        */
/* the CDN host ROTATES (co./cz./cu./rk. all seen), so the rule */
/* is `*.animeheaven.me`; these cases are what make that safe.         */
/* ------------------------------------------------------------------ */

const WILD = { host: '*.animeheaven.me' };
const BARE = { host: 'animeheaven.me' };
const EXACT = { host: 'rk.animeheaven.me' };

test('ruleMatchesHost: wildcard matches rotating subdomains (rotating hosts)', () => {
  for (const h of ['co.animeheaven.me', 'cz.animeheaven.me', 'cu.animeheaven.me', 'rk.animeheaven.me']) {
    assert.equal(ruleMatchesHost(WILD, h), true, `${h} must match *.animeheaven.me`);
  }
  assert.equal(ruleMatchesHost(WILD, 'deep.inner.animeheaven.me'), true);
  assert.equal(ruleMatchesHost(WILD, 'CO.AnimeHeaven.me'), true, 'case-insensitive');
});

test('ruleMatchesHost: the suffix trap must not match', () => {
  for (const h of [
    'animeheaven.me.attacker.example',
    'animeheaven.me.evil.com',
    'xanimeheaven.me',
    'not-animeheaven.me',
    'animeheaven.me.evil'
  ]) {
    assert.equal(ruleMatchesHost(WILD, h), false, `${h} must NOT match *.animeheaven.me`);
  }
});

test('ruleMatchesHost: a wildcard does not cover the bare domain, an exact rule does', () => {
  assert.equal(ruleMatchesHost(WILD, 'animeheaven.me'), false);
  assert.equal(ruleMatchesHost(BARE, 'animeheaven.me'), true);
  assert.equal(ruleMatchesHost(BARE, 'co.animeheaven.me'), false);
  assert.equal(ruleMatchesHost(EXACT, 'rk.animeheaven.me'), true);
  assert.equal(ruleMatchesHost(EXACT, 'co.animeheaven.me'), false);
});

test('ruleMatchesHost: ports, IPv6 and junk in the host string', () => {
  assert.equal(ruleMatchesHost(WILD, 'rk.animeheaven.me:47800'), true);
  assert.equal(ruleMatchesHost(BARE, 'animeheaven.me:443'), true);
  assert.equal(ruleMatchesHost(WILD, '[::1]'), false);
  assert.equal(ruleMatchesHost(WILD, ''), false);
  assert.equal(ruleMatchesHost(WILD, 'http://rk.animeheaven.me/'), false, 'callers pass a host, not a url');
  assert.equal(ruleMatchesHost({ host: 'garbage' } as never, 'rk.animeheaven.me'), false);
});

test('hostnameOf strips ports and leaves bracketed IPv6 alone', () => {
  assert.equal(hostnameOf('RK.AnimeHeaven.me:443'), 'rk.animeheaven.me');
  assert.equal(hostnameOf('[::1]:47800'), '[::1]');
  assert.equal(hostnameOf(''), '');
});

/* ------------------------------------------------------------------ */
/* planForRequest                                                      */
/* ------------------------------------------------------------------ */

const RULES = [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];

test('planForRequest: matching host yields the removal', () => {
  const plan = planForRequest(RULES, 'https://rk.animeheaven.me/v/1.mp4?token=abc');
  assert.deepEqual(plan, { remove: ['sec-fetch-site'], set: {} });
});

test('planForRequest: non-matching URL yields null (no mutation at all)', () => {
  assert.equal(planForRequest(RULES, 'https://example.org/media.mp4'), null);
  assert.equal(planForRequest(RULES, 'https://animeheaven.me.attacker.example/media.mp4'), null);
  assert.equal(planForRequest(RULES, 'not a url'), null, 'URL parse failure -> null');
  assert.equal(planForRequest(RULES, ''), null);
  assert.equal(planForRequest([], 'https://rk.animeheaven.me/v.mp4'), null);
});

test('planForRequest: never applies to file:, data: or blob: requests', () => {
  for (const u of [
    'file:///app/index.html',
    'data:video/mp4;base64,AAAA',
    'blob:file:///1234-5678',
    'chrome-extension://abc/x.js'
  ]) {
    assert.equal(planForRequest([{ host: '*', remove: ['x'] }, ...RULES], u), null, u);
  }
});

test('planForRequest: remove beats set, and the first rule mentioning a name wins', () => {
  const rules = validateRules([
    { host: '*.animeheaven.me', remove: ['referer'], set: { 'sec-fetch-site': 'none' } },
    { host: '*.animeheaven.me', set: { referer: 'https://animeheaven.me/', 'x-extra': '1' } }
  ]);
  const plan = planForRequest(rules, 'https://co.animeheaven.me/v.mp4');
  assert.ok(plan);
  assert.deepEqual(plan.remove, ['referer']);
  assert.deepEqual(plan.set, { 'sec-fetch-site': 'none', 'x-extra': '1' },
    'the second rule may add names it does not fight over, but not override claimed ones');
  // remove wins even when set is asked for by an earlier rule for the same name
  const clash = validateRules([
    { host: '*.animeheaven.me', remove: ['range'] },
    { host: '*.animeheaven.me', set: { Range: 'bytes=0-' } }
  ]);
  const p2 = planForRequest(clash, 'https://co.animeheaven.me/v.mp4');
  assert.deepEqual(p2?.remove, ['range']);
  assert.deepEqual(p2?.set, {});
});

test('planForRequest: rules past the cap are dropped and logged once per pass', () => {
  const many = Array.from({ length: MAX_RULES + 3 }, (_, i) => ({
    host: `h${i}.example.com`,
    remove: ['x-a']
  }));
  const logs: string[] = [];
  const plan = planForRequest(many, `https://h${many.length - 1}.example.com/v.mp4`, { log: (m) => logs.push(m) });
  assert.equal(plan, null, 'the last rule is outside the cap, so nothing applies');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /only the first \d+ are consulted/);
  // the cap is configurable so the behaviour is testable without 9 fake hosts
  const within = planForRequest(many, `https://h0.example.com/v.mp4`, { log: (m) => logs.push(m) });
  assert.deepEqual(within?.remove, ['x-a']);
});

test('planForRequest: host with a port still matches', () => {
  assert.deepEqual(planForRequest(RULES, 'https://rk.animeheaven.me:443/v.mp4')?.remove, ['sec-fetch-site']);
});

/* ------------------------------------------------------------------ */
/* planToMutation - the bridge to core/session-hooks.ts                */
/* ------------------------------------------------------------------ */

test('planToMutation: emits explicit remove/set, never a partial full map', () => {
  const m = planToMutation({ remove: ['sec-fetch-site'], set: { 'x-a': '1' } });
  assert.deepEqual(m, { removeHeaders: ['sec-fetch-site'], set: { 'x-a': '1' } });
  assert.equal(planToMutation(null), undefined);
  assert.equal(planToMutation({ remove: [], set: {} }), undefined);
  assert.deepEqual(planToMutation({ remove: ['x'], set: {} }), { removeHeaders: ['x'] });
  // the point of the shape: a caller can never accidentally send `{requestHeaders: {}}`
  assert.ok(!('requestHeaders' in (planToMutation({ remove: ['x'], set: {} }) as object)));
});
