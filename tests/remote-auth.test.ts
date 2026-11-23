/**
 * pairing and device tokens (hermetic, offline).
 * Covers: pairing single-use + expiry, brute-force lockout (per-IP and total
 * invalidation), hash-only token storage, device cap + revocation, HTTP
 * handlePair flow with cookie flags, verify() token extraction, helpers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import {
  RemoteAuthService,
  MAX_DEVICES,
  REMOTE_COOKIE,
  constantTimeEqual,
  isSecureRequest,
  labelFromUserAgent,
  sha256Hex,
  type DeviceInfo
} from '../core/remote/auth';
import {
  countRemoteDevices,
  findRemoteDeviceByTokenHash,
  insertRemoteDevice
} from '../db/remote-devices';

const T0 = 1_700_000_000_000;
const noopLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

type PairResult = ReturnType<RemoteAuthService['tryPair']>;

function makeSvc(): { svc: RemoteAuthService; clock: { t: number } } {
  db.closeDb(); // in case an earlier test failed before its close
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-remote-auth-'));
  db.openDb(dir);
  const clock = { t: T0 };
  const svc = new RemoteAuthService(noopLogger, () => clock.t);
  return { svc, clock };
}

function pairOk(r: PairResult): { token: string; device: DeviceInfo } {
  if (!r.ok) assert.fail(`expected pairing success, got ${r.status}: ${r.message}`);
  return r;
}

function pairErr(r: PairResult, want: number): void {
  assert.ok(!r.ok, `expected failure ${want}, got success`);
  assert.equal(r.status, want);
}

function fakeRes(): {
  state: { status: number; headers: Record<string, string>; body: string };
  res: Parameters<RemoteAuthService['handlePair']>[1];
} {
  const state: { status: number; headers: Record<string, string>; body: string } = {
    status: 0,
    headers: {},
    body: ''
  };
  const res: Parameters<RemoteAuthService['handlePair']>[1] = {
    writeHead(status: number, headers: Record<string, string>) {
      state.status = status;
      state.headers = headers;
    },
    end(body: string) {
      state.body = body ?? '';
    }
  } as never;
  return { state, res };
}

function fakeReq(
  opts: { ip?: string; encrypted?: boolean; headers?: Record<string, string> } = {}
): Parameters<RemoteAuthService['verify']>[0] {
  return {
    socket: {
      remoteAddress: opts.ip ?? '127.0.0.1',
      encrypted: opts.encrypted ?? false
    },
    headers:
      opts.headers ?? {
        'user-agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1'
      }
  } as never;
}

test('1c: pairing is single use, expires after 5 minutes', () => {
  const { svc, clock } = makeSvc();
  const p = svc.createPairing();
  assert.match(p.code, /^\d{6}$/, 'code is 6 digits');
  assert.equal(p.secret.length, 64, 'secret is 32 random bytes hex');
  assert.ok(p.expiresAt > clock.t);

  // correct code pairs; the same code is consumed after success
  const first = pairOk(svc.tryPair({ value: p.code, ip: '10.0.0.1' }));
  pairErr(svc.tryPair({ value: p.code, ip: '10.0.0.2' }), 401);
  void first;

  // the one-time secret also pairs a device
  const p2 = svc.createPairing();
  pairOk(svc.tryPair({ value: p2.secret, ip: '10.0.0.3' }));

  // wrong value never logs, always 401
  const p3 = svc.createPairing();
  pairErr(svc.tryPair({ value: '000000', ip: '10.0.0.4' }), 401);

  // expiry: advance the clock past the TTL
  clock.t = p3.expiresAt + 1;
  assert.equal(svc.activePairing(), null);
  pairErr(svc.tryPair({ value: p3.code, ip: '10.0.0.5' }), 401);
  db.closeDb();
});

test('1c: per-IP brute-force lockout, other IPs unaffected', () => {
  const { svc } = makeSvc();
  const p = svc.createPairing();
  const ip = '10.1.1.1';
  for (let i = 0; i < 5; i++) {
    pairErr(svc.tryPair({ value: '000000', ip }), 401);
  }
  // 6th attempt from the same IP is blocked even with the right code
  pairErr(svc.tryPair({ value: p.code, ip }), 429);
  // a different IP can still pair with the (still active) code
  pairOk(svc.tryPair({ value: p.code, ip: '10.1.1.2' }));
  db.closeDb();
});

test('1c: 10 total failures invalidate the active pairing', () => {
  const { svc } = makeSvc();
  const p = svc.createPairing();
  for (let i = 0; i < 5; i++) pairErr(svc.tryPair({ value: '000000', ip: '10.2.0.1' }), 401);
  for (let i = 0; i < 5; i++) pairErr(svc.tryPair({ value: '000000', ip: '10.2.0.2' }), 401);
  assert.equal(svc.activePairing(), null, 'pairing invalidated after 10 total failures');
  pairErr(svc.tryPair({ value: p.code, ip: '10.2.0.3' }), 401);
  db.closeDb();
});

test('1c: tokens stored as SHA-256 only; checkToken touches last_seen', () => {
  const { svc, clock } = makeSvc();
  const p = svc.createPairing();
  const { token } = pairOk(
    svc.tryPair({ value: p.code, label: 'Phone', ip: '10.0.0.1' })
  );
  assert.equal(token.length, 64);

  // the raw token is NOT a key in the store; its hash is
  assert.equal(findRemoteDeviceByTokenHash(token), null);
  const row = findRemoteDeviceByTokenHash(sha256Hex(token));
  assert.ok(row, 'row found by token hash');
  assert.equal(row!.tokenHash, sha256Hex(token));
  assert.equal(row!.label, 'Phone');
  assert.equal(row!.revoked, false);
  assert.equal(countRemoteDevices(), 1);

  // verify via checkToken, then last_seen advances
  const ok = svc.checkToken(token);
  if (!ok.ok) assert.fail('valid token must verify');
  assert.equal(ok.device.id, row!.id);
  clock.t += 12345;
  svc.checkToken(token);
  const seen = db
    .getDb()
    .prepare('SELECT last_seen_at FROM remote_devices WHERE id = ?')
    .get(row!.id) as { last_seen_at: number };
  assert.equal(seen.last_seen_at, clock.t);

  const bad = svc.checkToken('f'.repeat(64));
  if (bad.ok) assert.fail('unknown token must not verify');
  assert.equal(bad.status, 401);
  const empty = svc.checkToken('');
  if (empty.ok) assert.fail('empty token must not verify');
  assert.equal(empty.status, 401);
  db.closeDb();
});

test('1c: device cap, revoke one frees a slot, revocation is immediate', () => {
  const { svc, clock } = makeSvc();
  for (let i = 0; i < MAX_DEVICES; i++) {
    insertRemoteDevice({
      id: `id-${i}`,
      label: `dev-${i}`,
      tokenHash: sha256Hex(`tok-${i}`),
      createdAt: clock.t,
      lastSeenAt: clock.t
    });
  }
  const p = svc.createPairing();
  pairErr(svc.tryPair({ value: p.code, ip: '10.0.0.1' }), 409);

  // revoking one device frees a slot (the 409 attempt consumed the code: fresh one)
  svc.revokeDevice('id-0');
  const pNew = svc.createPairing();
  pairOk(svc.tryPair({ value: pNew.code, ip: '10.0.0.1' }));

  // pair another, then revoke exactly it -> its token stops verifying at once
  svc.revokeDevice('id-1');
  const p2 = svc.createPairing();
  const victim = pairOk(
    svc.tryPair({ value: p2.code, label: 'Victim', ip: '10.0.0.2' })
  );
  svc.revokeDevice(victim.device.id);
  let chk = svc.checkToken(victim.token);
  if (chk.ok) assert.fail('revoked token must not verify');
  assert.match(chk.message, /revoked/i);

  // revoke all -> nothing verifies, list is empty
  const p3 = svc.createPairing();
  const other = pairOk(
    svc.tryPair({ value: p3.code, label: 'Other', ip: '10.0.0.3' })
  );
  svc.revokeAllDevices();
  chk = svc.checkToken(other.token);
  if (chk.ok) assert.fail('revoked-all token must not verify');
  assert.equal(countRemoteDevices(), 0);
  assert.equal(svc.devices().length, 0);
  db.closeDb();
});

test('1c: handlePair HTTP flow, cookie flags, Secure only over HTTPS', async () => {
  const { svc } = makeSvc();
  const p = svc.createPairing();

  // plain loopback HTTP: cookie without Secure
  let { state, res } = fakeRes();
  await svc.handlePair(
    fakeReq(),
    res,
    JSON.stringify({ value: p.code, label: 'My Phone' })
  );
  assert.equal(state.status, 200);
  const body = JSON.parse(state.body) as { ok: boolean; token: string; device: DeviceInfo };
  assert.equal(body.ok, true);
  assert.equal(body.device.label, 'My Phone');
  let cookie = state.headers['Set-Cookie'];
  assert.ok(cookie.startsWith(`${REMOTE_COOKIE}=${body.token}`));
  assert.ok(cookie.includes('Path=/'));
  assert.ok(cookie.includes('HttpOnly'));
  assert.ok(cookie.includes('SameSite=Strict'));
  assert.ok(cookie.includes('Max-Age=31536000'));
  assert.ok(!/;\s*Secure\b/.test(cookie), 'no Secure over plain HTTP');
  assert.equal(state.headers['Cache-Control'], 'no-store');

  // loopback + X-Forwarded-Proto: https -> Secure
  const p2 = svc.createPairing();
  ({ state, res } = fakeRes());
  await svc.handlePair(
    fakeReq({ headers: { 'x-forwarded-proto': 'https', 'user-agent': 'iPhone' } }),
    res,
    JSON.stringify({ value: p2.code })
  );
  assert.equal(state.status, 200);
  assert.ok(state.headers['Set-Cookie'].includes('Secure'), 'Secure for loopback proxy https');

  // non-loopback with X-Forwarded-Proto: https -> still no Secure
  const p3 = svc.createPairing();
  ({ state, res } = fakeRes());
  await svc.handlePair(
    fakeReq({ ip: '10.0.0.9', headers: { 'x-forwarded-proto': 'https' } }),
    res,
    JSON.stringify({ value: p3.code })
  );
  assert.equal(state.status, 200);
  assert.ok(!/;\s*Secure\b/.test(state.headers['Set-Cookie']), 'XFP not trusted off-loopback');

  // malformed body -> 400, no pairing details leaked, pairing NOT consumed
  const p4 = svc.createPairing();
  ({ state, res } = fakeRes());
  await svc.handlePair(fakeReq(), res, 'not json');
  assert.equal(state.status, 400);
  pairOk(svc.tryPair({ value: p4.code, ip: '10.0.0.9' }));
  db.closeDb();
});

test('1c: verify() accepts Bearer and cookie, rejects missing/garbage', async () => {
  const { svc } = makeSvc();
  const p = svc.createPairing();
  const { token, device } = pairOk(
    svc.tryPair({ value: p.code, label: 'Bear', ip: '10.0.0.1' })
  );

  const v1 = await svc.verify(fakeReq({ headers: { authorization: `Bearer ${token}` } }));
  if (!v1.ok) assert.fail('bearer token must verify');
  assert.equal(v1.device.id, device.id);

  const v2 = await svc.verify(
    fakeReq({ headers: { cookie: `other=1; ${REMOTE_COOKIE}=${token}; x=y` } })
  );
  if (!v2.ok) assert.fail('cookie token must verify');
  assert.equal(v2.device.id, device.id);

  const v3 = await svc.verify(fakeReq());
  if (v3.ok) assert.fail('missing credentials must not verify');
  assert.equal(v3.status, 401);

  const v4 = await svc.verify(fakeReq({ headers: { authorization: 'Bearer no-such-token' } }));
  if (v4.ok) assert.fail('garbage token must not verify');
  assert.equal(v4.status, 401);
  db.closeDb();
});

test('1c: helpers — constant-time compare, labels, secure detection', () => {
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  assert.equal(constantTimeEqual('abc', 'ab'), false);
  assert.match(sha256Hex('hello'), /^[0-9a-f]{64}$/);
  assert.notEqual(sha256Hex('a'), sha256Hex('b'));
  // matches node:crypto's own digest (plumbing: utf8 update + hex)
  assert.equal(
    sha256Hex('hello'),
    crypto.createHash('sha256').update('hello').digest('hex')
  );

  assert.equal(
    labelFromUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1'
    ),
    'iPhone, Safari'
  );
  assert.equal(labelFromUserAgent(''), 'Unknown device, Browser');

  assert.equal(isSecureRequest(fakeReq()), false);
  assert.equal(isSecureRequest(fakeReq({ encrypted: true })), true);
  assert.equal(isSecureRequest(fakeReq({ headers: { 'x-forwarded-proto': 'https' } })), true);
  assert.equal(
    isSecureRequest(fakeReq({ ip: '10.0.0.5', headers: { 'x-forwarded-proto': 'https' } })),
    false
  );

  // labels are truncated to 60 chars, blank labels fall back to the UA
  const { svc } = makeSvc();
  const p = svc.createPairing();
  const { device } = pairOk(
    svc.tryPair({
      value: p.code,
      label: 'x'.repeat(200),
      userAgent: 'Mozilla/5.0 (iPhone) Safari',
      ip: '10.0.0.1'
    })
  );
  assert.equal(device.label.length, 60);
  const p2 = svc.createPairing();
  const { device: device2 } = pairOk(
    svc.tryPair({ value: p2.code, userAgent: 'Mozilla/5.0 (iPhone) Safari', ip: '10.0.0.1' })
  );
  assert.equal(device2.label, 'iPhone, Safari');
  db.closeDb();
});
