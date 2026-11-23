/**
 * pure helpers for the Settings > Remote access panel.
 * Address classification (Tailscale 100.64/10 vs LAN private ranges),
 * MagicDNS parsing, preferred-address selection, pairing countdown.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTailscaleIpv4,
  isLanIpv4,
  classifyRemoteAddresses,
  magicDnsFromTailscaleStatus,
  preferredRemoteAddress,
  pairingCountdown
} from '../shared/remote-addr';

test('1g: isTailscaleIpv4 covers 100.64.0.0/10 and only that', () => {
  for (const ok of ['100.64.0.1', '100.99.1.1', '100.127.255.254']) {
    assert.equal(isTailscaleIpv4(ok), true, ok);
  }
  for (const no of [
    '100.63.255.255',
    '100.128.0.1',
    '99.64.0.1',
    '101.64.0.1',
    '8.8.8.8',
    '100.64.0',
    'not-an-ip',
    '',
    '2001:db8::1'
  ]) {
    assert.equal(isTailscaleIpv4(no), false, no);
  }
});

test('1g: isLanIpv4 covers 10/8, 172.16/12, 192.168/16 and only those', () => {
  for (const ok of [
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.255.255'
  ]) {
    assert.equal(isLanIpv4(ok), true, ok);
  }
  for (const no of [
    '11.0.0.1',
    '9.255.255.255',
    '172.15.255.255',
    '172.32.0.1',
    '192.169.0.1',
    '192.167.255.255',
    '100.64.0.1',
    '127.0.0.1',
    '8.8.8.8',
    '',
    'abc'
  ]) {
    assert.equal(isLanIpv4(no), false, no);
  }
});

test('1g: classifyRemoteAddresses splits, dedupes, sorts, ignores IPv6/loopback/undefined', () => {
  const out = classifyRemoteAddresses({
    lo: [{ address: '127.0.0.1', family: 'IPv4' }],
    en0: [
      { address: '192.168.1.20', family: 'IPv4' },
      { address: 'fe80::1', family: 'IPv6' }
    ],
    en1: [
      { address: '10.0.0.5', family: 'IPv4' },
      { address: '192.168.1.20', family: 'IPv4' } // duplicate
    ],
    tailscale0: [{ address: '100.64.10.5', family: 'IPv4' }],
    broken: undefined // Dictionary values may be undefined
  });
  assert.deepEqual(out, {
    tailscale: ['100.64.10.5'],
    lan: ['10.0.0.5', '192.168.1.20']
  });
});

test('1g: classifyRemoteAddresses with no family defaults to numeric check', () => {
  // No family at all: classification still works off the dotted-quad form;
  // IPv6 strings are rejected by the parser.
  const out = classifyRemoteAddresses({
    x: [{ address: '192.168.0.9' }, { address: '2001:db8::9' }]
  });
  assert.deepEqual(out, { tailscale: [], lan: ['192.168.0.9'] });
});

test('1g: classifyRemoteAddresses of empty input is empty', () => {
  assert.deepEqual(classifyRemoteAddresses({}), { tailscale: [], lan: [] });
});

test('1g: magicDnsFromTailscaleStatus parses Self.DNSName', () => {
  const text = JSON.stringify({
    BackendState: 'Running',
    Self: { DNSName: 'sakuga-abc12.ts.net.', Hostname: 'sakuga' }
  });
  assert.equal(magicDnsFromTailscaleStatus(text), 'sakuga-abc12.ts.net');
});

test('1g: magicDnsFromTailscaleStatus is null on malformed input', () => {
  for (const bad of [
    'not json',
    '',
    'null',
    '[1,2]',
    '{}',
    '{"Self":{}}',
    '{"Self":{"DNSName":123}}',
    '{"Self":{"DNSName":""}}'
  ]) {
    assert.equal(magicDnsFromTailscaleStatus(bad), null, bad);
  }
});

test('1g: preferredRemoteAddress prefers Tailscale, then LAN, else null', () => {
  assert.equal(
    preferredRemoteAddress({ tailscale: ['100.64.1.1', '100.64.9.9'], lan: ['10.0.0.1'] }),
    '100.64.1.1'
  );
  assert.equal(
    preferredRemoteAddress({ tailscale: [], lan: ['10.0.0.1', '192.168.1.2'] }),
    '10.0.0.1'
  );
  assert.equal(preferredRemoteAddress({ tailscale: [], lan: [] }), null);
});

test('1g: pairingCountdown formats mm:ss and clamps at 0:00', () => {
  const now = 1_700_000_000_000;
  assert.equal(pairingCountdown(now + 299_999, now), '5:00');
  assert.equal(pairingCountdown(now + 59_000, now), '0:59');
  assert.equal(pairingCountdown(now + 3_600_000, now), '60:00');
  assert.equal(pairingCountdown(now + 1_000, now), '0:01');
  assert.equal(pairingCountdown(now, now), '0:00');
  assert.equal(pairingCountdown(now - 100_000, now), '0:00');
});
