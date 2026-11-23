/**
 * - the remote-access connection self-test.
 *
 * Everything here runs against FAKE probes: no Tailscale, no network, no
 * Electron. The point of the tests is the diagnosis the UI shows, so the
 * fixtures are the REAL strings from tailscale 1.104 on the dev machine plus
 * the failure shapes that produce the reported white screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runSelfTest,
  parseServeStatus,
  parseTailscaleIp,
  type SelfTestDeps
} from '../core/remote/selftest';
import type { RemoteAddressesInfo } from '../shared/ipc';
import type { RawRejection } from '../core/remote/diagnostics';

/** `tailscale ip -4` on the dev machine (1.104.2). */
const IP_OUT = '100.98.125.37\n';
/** `tailscale serve status` on the dev machine (1.104.2), verbatim. */
const SERVE_OUT =
  'https://cachyos-wonwon.tail73b578.ts.net (tailnet only)\n' +
  '|-- / proxy http://127.0.0.1:47800\n\n';
/** tailscale up but nothing served. */
const SERVE_OFF = "Service serving disabled on node's browser.\n\n";
/** tailscale not installed / not on PATH. */
const MISSING = { missing: true, stdout: '' };

function mkDeps(over: Partial<SelfTestDeps> = {}): SelfTestDeps {
  const base: SelfTestDeps = {
    status: () => ({ running: true, port: 47800, error: null }),
    connected: () => 1,
    mode: () => 'tailscale',
    rejections: () => [],
    addresses: async (): Promise<RemoteAddressesInfo> => ({
      tailscale: ['100.98.125.37'],
      lan: ['192.168.1.20'],
      magicDns: 'cachyos-wonwon.tail73b578.ts.net'
    }),
    probe: async () => ({ status: 200 }),
    run: async (cmd, args) => {
      if (args[0] === 'ip') return { missing: false, stdout: IP_OUT };
      if (args[0] === 'serve') return { missing: false, stdout: SERVE_OUT };
      return MISSING;
    },
    now: () => 1700000000000
  };
  return { ...base, ...over };
}

const check = (r: Awaited<ReturnType<typeof runSelfTest>>, id: string) => {
  const c = r.checks.find((x) => x.id === id);
  assert.ok(c, `check ${id} exists`);
  return c;
};

test('5a: parses the real tailscale serve output', () => {
  assert.equal(parseServeStatus(SERVE_OUT).name, 'cachyos-wonwon.tail73b578.ts.net');
  assert.equal(parseServeStatus(SERVE_OUT).backendPort, 47800);
  assert.deepEqual(parseServeStatus(SERVE_OFF), { name: null, backendPort: null });
  assert.deepEqual(parseServeStatus(''), { name: null, backendPort: null });
  // a serve config that points at https (newer tailscale) still parses
  assert.equal(
    parseServeStatus('https://box.tailnet.ts.net\n|-- / proxy https://127.0.0.1:8443').backendPort,
    8443
  );
  assert.equal(parseTailscaleIp(IP_OUT), '100.98.125.37');
  assert.equal(parseTailscaleIp('100.98.125.37\nfd7a:115c:a1e0::1234\n'), '100.98.125.37');
  assert.equal(parseTailscaleIp('no ip addresses available\n'), null);
  assert.equal(parseTailscaleIp(''), null);
});

test('5a: the healthy machine - every check passes and the URL has NO port', async () => {
  const r = await runSelfTest(mkDeps());
  assert.equal(check(r, 'server').ok, true);
  assert.match(check(r, 'server').detail, /listening on port 47800/);
  assert.match(check(r, 'loopback')!.detail, /127\.0\.0\.1:47800 answered HTTP 200/);
  assert.match(check(r, 'tailnet-interface')!.detail, /100\.98\.125\.37:47800 answered HTTP 200/);
  assert.equal(check(r, 'tailscale-cli')!.ok, true);
  assert.equal(check(r, 'tailscale-serve')!.ok, true);
  assert.equal(r.tailscale?.servePortMismatch, false);
  assert.equal(check(r, 'rejections')!.ok, true);

  // THE FINDING: the serve URL never carries:47800. Port 47800 is
  // where tailscale serve forwards TO; the phone must dial 443 (https).
  const serve = r.urls.find((u) => u.url.startsWith('https://'));
  assert.ok(serve, 'a serve URL is offered');
  assert.equal(serve.url, 'https://cachyos-wonwon.tail73b578.ts.net');
  assert.ok(!serve.url.includes(':47800'), 'the serve URL must not carry the backend port');
  const direct = r.urls.find((u) => u.url.startsWith('http://100.'));
  assert.ok(direct && direct.url === 'http://100.98.125.37:47800', 'direct tailnet URL offered');
});

test('5a: serve forwards to another port -> flagged, and both ports named', async () => {
  // The mis-configuration a user gets after changing the app port: serve
  // still points at the old one, so https://<name>.ts.net serves nothing.
  const r = await runSelfTest(
    mkDeps({ status: () => ({ running: true, port: 47811, error: null }) })
  );
  const c = check(r, 'tailscale-serve');
  assert.equal(c.ok, false);
  assert.match(c.detail, /forwards \/ to port 47800/);
  assert.match(c.detail, /Sakuga listens on 47811/);
  assert.match(c.detail, /tailscale serve --bg 47811/);
  assert.equal(r.tailscale?.servePortMismatch, true);
});

test('5a: the WRONG URL FORM is visible as a mismatch too (README bug)', async () => {
  // The README told users to open https://<name>.ts.net:47800. Nothing speaks
  // TLS on that port (the app is plain HTTP), so the browser fails the
  // handshake and shows a blank page - the reported symptom. The self-test
  // prints only the two forms that can work, never the broken one.
  const r = await runSelfTest(mkDeps());
  for (const u of r.urls) {
    assert.ok(
      !(u.url.startsWith('https://') && /:\d+/.test(u.url)),
      'never suggest an https URL with the app port appended: ' + u.url
    );
    assert.ok(
      !(u.url.startsWith('http://') && u.url.includes('.ts.net')),
      'never suggest plain http on the MagicDNS name (serve owns 443): ' + u.url
    );
  }
});

test('5a: a firewall dropping the tailnet probe fails ONLY the tailnet row', async () => {
  // Case 2: server fine, loopback fine, INPUT on
  // tailscale0 blocked. The two rows separate the causes for the user.
  const r = await runSelfTest(
    mkDeps({
      probe: async (url) => {
        if (url.includes('127.0.0.1')) return { status: 200 };
        throw new Error('timeout');
      }
    })
  );
  assert.equal(check(r, 'loopback')!.ok, true);
  const t = check(r, 'tailnet-interface');
  assert.equal(t.ok, false);
  assert.match(t.detail, /100\.98\.125\.37:47800 unreachable: timeout/);
});

test('5a: an HTTP status below 200 still counts as "the server answered"', async () => {
  // A 403/401 from the address/Host checks proves the bytes arrived; the
  // white screen is then a client-side or rejection problem, not a route
  // problem - and the rejections row says which.
  const r = await runSelfTest(mkDeps({ probe: async () => ({ status: 403 }) }));
  assert.equal(check(r, 'loopback')!.ok, true);
  assert.match(check(r, 'loopback')!.detail, /HTTP 403/);
});

test('5a: remote access off -> probes are skipped, not failed', async () => {
  const r = await runSelfTest(
    mkDeps({ status: () => ({ running: false, port: 0, error: null }) })
  );
  assert.equal(check(r, 'server').ok, false);
  assert.match(check(r, 'server')!.detail, /Remote access is off/);
  for (const id of ['loopback', 'tailnet-interface'] as const) {
    const c = check(r, id);
    assert.equal(c.skipped, true, id + ' skipped');
    assert.equal(c.ok, false);
  }
  assert.deepEqual(r.urls, [], 'no URLs are suggested while off');
});

test('5a: a listen error is reported verbatim in the server row', async () => {
  const r = await runSelfTest(
    mkDeps({
      status: () => ({ running: false, port: 0, error: 'listen EADDRINUSE: 47800 already in use' })
    })
  );
  assert.match(check(r, 'server').detail, /EADDRINUSE/);
});

test('5a: tailscale absent -> reported as "not detected", never as an error', async () => {
  const r = await runSelfTest(mkDeps({ run: async () => MISSING }));
  const c = check(r, 'tailscale-cli');
  assert.equal(c.skipped, true);
  assert.match(c.detail, /not detected/);
  assert.equal(r.tailscale?.present, false);
  // the direct URL is still offered from the interface list, because a
  // machine can be on the tailnet without the CLI being on PATH
  assert.ok(r.urls.some((u) => u.url === 'http://100.98.125.37:47800'));
});

test('5a: serve not configured -> the direct URL is the answer', async () => {
  const r = await runSelfTest(
    mkDeps({ run: async (_c, args) => (args[0] === 'serve' ? { missing: false, stdout: SERVE_OFF } : { missing: false, stdout: IP_OUT }) })
  );
  const c = check(r, 'tailscale-serve');
  assert.equal(c.skipped, true);
  assert.match(c.detail, /no tailscale serve configuration/);
  assert.equal(r.urls.length, 1);
  assert.equal(r.urls[0].url, 'http://100.98.125.37:47800');
});

test('5a: no tailnet address (tailscale down) -> the probe row says so', async () => {
  const r = await runSelfTest(
    mkDeps({
      addresses: async () => ({ tailscale: [], lan: ['192.168.1.20'], magicDns: null }),
      run: async (_c, args) =>
        args[0] === 'ip' ? { missing: false, stdout: 'no ip addresses available\n' } : { missing: false, stdout: SERVE_OFF }
    })
  );
  const t = check(r, 'tailnet-interface');
  assert.equal(t.skipped, true);
  assert.match(t.detail, /is tailscale up\?/);
  assert.equal(check(r, 'tailscale-cli')!.ok, false);
});

test('5a: rejected traffic is surfaced with masked addresses only', async () => {
  const rej: RawRejection[] = [
    { reason: 'not-a-tailnet-address', ip: '::ffff:203.0.113.7', at: 1 },
    { reason: 'host-not-allowed', ip: '::ffff:100.98.125.99', at: 2 }
  ];
  const r = await runSelfTest(mkDeps({ rejections: () => rej }));
  const c = check(r, 'rejections');
  assert.equal(c.ok, false);
  assert.match(c.detail, /2 rejected/);
  const joined = JSON.stringify(r.rejections);
  // Same redaction as the diagnostics report: a public client keeps its /24
  // (so "this came from outside the tailnet" stays readable) but loses the
  // last octet; a tailnet client (100.64/10) keeps only the range.
  assert.ok(!joined.includes('203.0.113.7'), 'public client address must be masked');
  assert.ok(joined.includes('203.0.113.x'), 'the public /24 stays readable');
  assert.ok(!joined.includes('100.98.125.99'), 'tailnet client address must be masked');
  assert.ok(joined.includes('100.98.x.x'), 'the tailnet range stays recognisable');
});

test('5a: the result never carries a secret shape', async () => {
  const r = await runSelfTest(mkDeps());
  const s = JSON.stringify(r);
  // pairing codes look like XXXX-XXXX and device tokens are long hex/base64;
  // the self-test has no reason to ever contain either.
  assert.ok(!/\b[0-9A-Z]{4}-[0-9A-Z]{4}\b/.test(s), 'no pairing-code-shaped string: ' + s);
  assert.ok(!/tokens?["']?\s*:/i.test(s), 'no token field');
  assert.ok(!/secret|passcode|pin\b/i.test(s), 'no secret field');
});

test('5c: the self-test channel is desktop-only and its name is registered', async () => {
  // policy: deny (a paired phone must never probe this machine's network)
  const { classify } = await import('../core/remote/policy');
  assert.equal(classify('remote:selftest'), 'deny');
  // bridge parity: the name IS declared (like remote:status) so the preload
  // surface is generated from one list; the deny rule is the enforcement.
  const ch = await import('../shared/bridge-channels');
  const names = Object.values(ch.BRIDGE_INVOKE ?? {});
  assert.ok(names.includes('remote:selftest'), 'bridge-channels declares the name');
});
