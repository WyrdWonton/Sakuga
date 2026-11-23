/**
 * Unit tests for the pure decision functions in core/embed-guard.ts
 *. Importing the module under plain Node is safe: electron values
 * are only used inside installEmbedGuard, which these tests never call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyScheme,
  describeHost,
  isAllowedNavigation,
  getGuardStats,
  type NavContext
} from '../core/embed-guard';

const APP = 'file:///app/dist/renderer/index.html';
const ctx = (over: Partial<NavContext> = {}): NavContext => ({
  isMainFrame: false,
  appUrl: APP,
  ...over
});

test('classifyScheme: common schemes, case-insensitive, whitespace', () => {
  assert.equal(classifyScheme('https://example.com/a'), 'https');
  assert.equal(classifyScheme('http://example.com'), 'http');
  assert.equal(classifyScheme('HTTPS://EXAMPLE.COM/X'), 'https');
  assert.equal(classifyScheme('HtTp://example.com'), 'http');
  assert.equal(classifyScheme('  https://example.com  '), 'https');
  assert.equal(classifyScheme('\t http://example.com\n'), 'http');
  assert.equal(classifyScheme('javascript:alert(1)'), 'javascript');
  assert.equal(classifyScheme('JAVASCRIPT:alert(1)'), 'javascript');
  assert.equal(classifyScheme('data:text/html,<b>x</b>'), 'data');
  assert.equal(classifyScheme('magnet:?xt=urn:btih:0000000000000000000000000000000000000000'), 'magnet');
  assert.equal(classifyScheme('mailto:ads@example.com?subject=ad'), 'mailto');
  assert.equal(classifyScheme('intent://watch#Intent;package=net.example;end'), 'intent');
  assert.equal(classifyScheme('market://details?id=x'), 'market');
  assert.equal(classifyScheme('file:///etc/passwd'), 'file');
  assert.equal(classifyScheme('ws://example.com/socket'), 'ws');
});

test('classifyScheme: invalid inputs', () => {
  assert.equal(classifyScheme(''), 'invalid');
  assert.equal(classifyScheme('   '), 'invalid');
  assert.equal(classifyScheme('not a url'), 'invalid');
  assert.equal(classifyScheme('example.com/path'), 'invalid');
  assert.equal(classifyScheme('//example.com/x'), 'invalid');
});

test('classifyScheme: unicode hosts still parse to their scheme', () => {
  assert.equal(classifyScheme('https://éxample.com/x'), 'https');
  assert.equal(classifyScheme('http://日本語.example/x'), 'http');
});

test('describeHost: hostnames, look-alikes, edge cases', () => {
  assert.equal(describeHost('https://example.com/a?b=c'), 'example.com');
  assert.equal(describeHost('HTTPS://EXAMPLE.COM/'), 'example.com');
  assert.equal(describeHost('https://sub.example.co.uk:8443/p'), 'sub.example.co.uk');
  // userinfo is not the host
  assert.equal(describeHost('https://app.test@evil.com/x'), 'evil.com');
  // unicode host is normalized (punycode) but still valid
  const h = describeHost('https://éxample.com/x');
  assert.ok(h.length > 0 && h !== 'invalid');
  assert.equal(describeHost('https://user:pass@evil.example/'), 'evil.example');
  // hostless schemes
  assert.equal(describeHost('mailto:ads@example.com?subject=ad'), '');
  assert.equal(describeHost('magnet:?xt=urn:btih:0000000000000000000000000000000000000000'), '');
  assert.equal(describeHost('javascript:alert(1)'), '');
  assert.equal(describeHost('not a url'), 'invalid');
  assert.equal(describeHost(''), 'invalid');
});

test('isAllowedNavigation: embed iframe http(s) navigation is allowed', () => {
  assert.deepEqual(isAllowedNavigation('https://vidstream.example/player', ctx()), { allow: true });
  assert.deepEqual(isAllowedNavigation('http://127.0.0.1:8080/next.html', ctx()), { allow: true });
  assert.deepEqual(
    isAllowedNavigation('https://another-host.example/cdn/m3u8', ctx()),
    { allow: true }
  );
});

test('isAllowedNavigation: window.open is always denied as popup', () => {
  const d1 = isAllowedNavigation('https://scam.example/', ctx({ fromWindowOpen: true }));
  assert.equal(d1.allow, false);
  if (!d1.allow) {
    assert.equal(d1.kind, 'popup');
    assert.equal(d1.host, 'scam.example');
  }
  const d2 = isAllowedNavigation('http://127.0.0.1:1/x', ctx({ fromWindowOpen: true }));
  assert.equal(d2.allow, false);
  if (!d2.allow) assert.equal(d2.kind, 'popup');
});

test('isAllowedNavigation: scheme beats popup for non-http window.open', () => {
  const d = isAllowedNavigation(
    'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
    ctx({ fromWindowOpen: true })
  );
  assert.equal(d.allow, false);
  if (!d.allow) assert.equal(d.kind, 'scheme');
});

test('isAllowedNavigation: top frame stays on the app page', () => {
  // same page (query/hash differences ignored)
  assert.deepEqual(isAllowedNavigation(APP, ctx({ isMainFrame: true })), { allow: true });
  assert.deepEqual(isAllowedNavigation(APP + '#/home', ctx({ isMainFrame: true })), { allow: true });
  // anywhere else is top-navigation
  const d = isAllowedNavigation('https://scam.example/x', ctx({ isMainFrame: true }));
  assert.equal(d.allow, false);
  if (!d.allow) {
    assert.equal(d.kind, 'top-navigation');
    assert.equal(d.host, 'scam.example');
  }
  // look-alike: the host is evil.com, not app.test
  const d2 = isAllowedNavigation('https://app.test@evil.com/x', ctx({ isMainFrame: true }));
  assert.equal(d2.allow, false);
  if (!d2.allow) assert.equal(d2.host, 'evil.com');
  // unknown app page: nothing is allowed for the top frame (the file: scheme
  // check fires first)
  const d3 = isAllowedNavigation(APP, ctx({ isMainFrame: true, appUrl: '' }));
  assert.equal(d3.allow, false);
  if (!d3.allow) assert.equal(d3.kind, 'scheme');
});

test('isAllowedNavigation: non-http schemes are blocked in every frame', () => {
  const urls = [
    'javascript:void(0)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'intent://watch#Intent;package=net.example;end',
    'magnet:?xt=urn:btih:0000000000000000000000000000000000000000',
    'mailto:ads@example.com?subject=ad',
    'market://details?id=x'
  ];
  for (const url of urls) {
    for (const c of [ctx(), ctx({ isMainFrame: true }), ctx({ fromWindowOpen: true })]) {
      const d = isAllowedNavigation(url, c);
      assert.equal(d.allow, false, url);
      if (!d.allow) assert.equal(d.kind, 'scheme', url);
    }
  }
});

test('isAllowedNavigation: unparseable URLs are blocked as scheme', () => {
  for (const url of ['', '   ', 'not a url']) {
    const d = isAllowedNavigation(url, ctx());
    assert.equal(d.allow, false, url);
    if (!d.allow) {
      assert.equal(d.kind, 'scheme');
      assert.equal(d.host, 'invalid');
    }
  }
});

test('getGuardStats: fresh process starts clean', () => {
  const stats = getGuardStats();
  assert.deepEqual(stats.counters, {
    popup: 0,
    'top-navigation': 0,
    scheme: 0,
    download: 0,
    permission: 0
  });
  assert.deepEqual(stats.events, []);
});

// ---- lifted + per-host exemption ----
import { isLifted, hostIsExempt, setGuardExemptHosts, getGuardExemptHosts } from '../core/embed-guard';

const popupDenied = { allow: false as const, kind: 'popup' as const, host: 'ad.example.com' };
const navDenied = { allow: false as const, kind: 'top-navigation' as const, host: 'player.example.com' };
const schemeDenied = { allow: false as const, kind: 'scheme' as const, host: '' };

test('isLifted: popup/top-nav lift when blocking is off OR host is exempt', () => {
  assert.equal(isLifted(popupDenied, true, false), false); // blocked, no lift
  assert.equal(isLifted(popupDenied, false, false), true); // global off
  assert.equal(isLifted(navDenied, true, true), true); // host exempt
  assert.equal(isLifted(schemeDenied, false, true), false); // scheme never lifts
  assert.equal(isLifted({ allow: true }, false, false), false);
});

test('hostIsExempt: exact match and subdomains only', () => {
  const s = new Set(['example.com']);
  assert.equal(hostIsExempt('example.com', s), true);
  assert.equal(hostIsExempt('sub.example.com', s), true);
  assert.equal(hostIsExempt('deep.sub.example.com', s), true);
  assert.equal(hostIsExempt('badexample.com', s), false);
  assert.equal(hostIsExempt('example.com.evil.com', s), false);
  assert.equal(hostIsExempt('example.com', new Set()), false);
});

test('setGuardExemptHosts: normalizes, lowercases, drops empties', () => {
  setGuardExemptHosts(['  Example.COM ', '', 'player.example.com']);
  assert.deepEqual(getGuardExemptHosts().sort(), [
    'example.com',
    'player.example.com'
  ]);
  setGuardExemptHosts([]);
  assert.deepEqual(getGuardExemptHosts(), []);
});
