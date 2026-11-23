/**
 * Remote access pairing and device tokens.
 *
 * - Pairing: a 6-digit code (5-minute TTL, single use) plus a longer one-time
 *   secret for the QR link (`/pair#<secret>`; the fragment never reaches the
 *   server). Comparison is constant-time.
 * - Brute force: 5 failed attempts per IP per 5 minutes blocks that IP for 5
 *   minutes; 10 failed attempts in total invalidate the active pairing.
 *   Failed attempts are logged WITHOUT the attempted value.
 * - Devices: 256-bit random token; only its SHA-256 hash is stored (plus id,
 *   label, created, last-seen, revoked). Cap: 10 devices.
 * - Cookie: HttpOnly, SameSite=Strict, Secure only over HTTPS (X-Forwarded-
 *   Proto trusted only from loopback).
 */
import crypto from 'node:crypto';
import type http from 'node:http';
import {
  countRemoteDevices,
  findRemoteDeviceByTokenHash,
  insertRemoteDevice,
  listRemoteDevices,
  revokeAllRemoteDevices,
  revokeRemoteDevice,
  touchRemoteDevice
} from '../../db/remote-devices';
import { isLoopbackAddress } from './ranges';

/** Minimal logging surface; the full Logger class satisfies it. */
export interface LogSink {
  debug(component: string, message: string, fields?: Record<string, unknown>): void;
  info(component: string, message: string, fields?: Record<string, unknown>): void;
  warn(component: string, message: string, fields?: Record<string, unknown>): void;
  error(component: string, message: string, fields?: Record<string, unknown>): void;
}

export interface DeviceInfo {
  id: string;
  label: string;
}

export type AuthResult =
  | { ok: true; device: DeviceInfo }
  | { ok: false; status: number; body: string };

export interface RemoteAuth {
  verify(req: http.IncomingMessage): Promise<AuthResult>;
  handlePair(req: http.IncomingMessage, res: http.ServerResponse, body: string): Promise<void>;
  /** The currently active pairing, if any (code shown in Settings, 1g). */
  activePairing(): { code: string; secret: string; expiresAt: number } | null;
  /** Create a fresh pairing (invalidates the previous one). */
  createPairing(): { code: string; secret: string; expiresAt: number };
  devices(): DeviceInfo[];
  revokeDevice(id: string): void;
  revokeAllDevices(): void;
}

export const REMOTE_COOKIE = 'sakuga_remote';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const IP_FAIL_LIMIT = 5;
const IP_WINDOW_MS = 5 * 60 * 1000;
const IP_BLOCK_MS = 5 * 60 * 1000;
const TOTAL_FAIL_LIMIT = 10;
export const MAX_DEVICES = 10;
const COOKIE_MAX_AGE_S = 365 * 24 * 3600;

/** Constant-time equality for strings (pairing code / secret). */
export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Was the request received over HTTPS? `socket.encrypted` (direct TLS) or,
 * for a request arriving from loopback (a reverse proxy on the same machine),
 * `X-Forwarded-Proto: https`. Never trusted from any other address.
 */
export function isSecureRequest(req: http.IncomingMessage): boolean {
  const socket = req.socket as
    | (http.IncomingMessage['socket'] & { encrypted?: boolean })
    | undefined;
  if (socket && socket.encrypted) return true;
  const ip = socket ? socket.remoteAddress ?? '' : '';
  if (!isLoopbackAddress(ip)) return false;
  return (req.headers['x-forwarded-proto'] ?? '') === 'https';
}

/** Crude but useful device label from a User-Agent: "iPhone, Safari". */
export function labelFromUserAgent(ua: string): string {
  const osM =
    /(iPhone|iPad|Android|Windows NT|Mac OS X|CrOS|Linux)/.exec(ua ?? '');
  const os = osM ? osM[1] : 'Unknown device';
  const b = ua ?? '';
  const browser = b.includes('Edg')
    ? 'Edge'
    : b.includes('OPR')
      ? 'Opera'
      : b.includes('FxiOS')
        ? 'Firefox'
        : b.includes('Firefox')
          ? 'Firefox'
          : b.includes('Chrome')
            ? 'Chrome'
            : b.includes('Safari')
              ? 'Safari'
              : 'Browser';
  return `${os}, ${browser}`;
}

interface Pairing {
  code: string;
  secret: string;
  expiresAt: number;
}

interface IpFailures {
  count: number;
  windowStart: number;
  blockedUntil: number;
}

export class RemoteAuthService implements RemoteAuth {
  private pairing: Pairing | null = null;
  private failures = new Map<string, IpFailures>();
  private totalFailures = 0;

  constructor(
    private readonly logger: LogSink = {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {}
    },
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  createPairing(): Pairing {
    const p: Pairing = {
      code: String(100000 + Math.floor(crypto.randomInt(900000))),
      secret: crypto.randomBytes(32).toString('hex'),
      expiresAt: this.nowFn() + PAIRING_TTL_MS
    };
    this.pairing = p;
    this.totalFailures = 0; // fresh pairing gets a fresh failure budget
    return p;
  }

  activePairing(): Pairing | null {
    const p = this.pairing;
    if (p && p.expiresAt <= this.nowFn()) {
      this.pairing = null;
      return null;
    }
    return p;
  }

  /**
   * Core pairing check (pure logic; `ip`/`now` injected for testability).
   * On success the pairing is consumed (single use) and a device is created.
   */
  tryPair(opts: {
    value: string;
    label?: string;
    userAgent?: string;
    ip: string;
    now?: number;
  }):
    | { ok: true; token: string; device: DeviceInfo }
    | { ok: false; status: number; message: string } {
    const now = opts.now ?? this.nowFn();
    if (this.isBlocked(opts.ip, now)) {
      return {
        ok: false,
        status: 429,
        message: 'Too many failed attempts; try again in a few minutes.'
      };
    }
    const p = this.activePairing();
    if (!p) {
      return { ok: false, status: 401, message: 'No active pairing code.' };
    }
    const value = (opts.value ?? '').trim();
    const matched =
      constantTimeEqual(value, p.code) || constantTimeEqual(value, p.secret);
    if (!matched) {
      this.recordFailure(opts.ip, now);
      // Never log the attempted value.
      this.logger.warn('remote', 'pairing attempt failed', { ip: opts.ip });
      return { ok: false, status: 401, message: 'Invalid pairing code.' };
    }
    this.pairing = null; // single use, consumed on success
    if (countRemoteDevices() >= MAX_DEVICES) {
      return {
        ok: false,
        status: 409,
        message: `Device limit reached (${MAX_DEVICES}); revoke a device first.`
      };
    }
    const token = crypto.randomBytes(32).toString('hex');
    const label =
      (opts.label ?? '').trim().slice(0, 60) ||
      labelFromUserAgent(opts.userAgent ?? '');
    const id = crypto.randomUUID();
    insertRemoteDevice({
      id,
      label,
      tokenHash: sha256Hex(token),
      createdAt: now,
      lastSeenAt: now
    });
    this.logger.info('remote', 'device paired', { id, label });
    return { ok: true, token, device: { id, label } };
  }

  /** Core token check (pure logic). */
  checkToken(
    token: string,
    now?: number
  ): { ok: true; device: DeviceInfo } | { ok: false; status: number; message: string } {
    const t = (token ?? '').trim();
    if (!t) return { ok: false, status: 401, message: 'Not signed in.' };
    const row = findRemoteDeviceByTokenHash(sha256Hex(t));
    if (!row) return { ok: false, status: 401, message: 'Not signed in.' };
    if (row.revoked) {
      return { ok: false, status: 401, message: 'This device has been revoked.' };
    }
    touchRemoteDevice(row.id, now ?? this.nowFn());
    return { ok: true, device: { id: row.id, label: row.label } };
  }

  async verify(req: http.IncomingMessage): Promise<AuthResult> {
    const token = this.tokenFromRequest(req);
    const r = this.checkToken(token);
    return r.ok
      ? { ok: true, device: r.device }
      : { ok: false, status: r.status, body: r.message };
  }

  async handlePair(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string
  ): Promise<void> {
    const write = (status: number, obj: unknown, cookie?: string) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      };
      if (cookie) headers['Set-Cookie'] = cookie;
      res.writeHead(status, headers);
      res.end(JSON.stringify(obj));
    };
    let parsed: { value?: unknown; label?: unknown };
    try {
      parsed = JSON.parse(body);
    } catch {
      write(400, { error: 'Invalid request.' });
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      write(400, { error: 'Invalid request.' });
      return;
    }
    const ip = req.socket.remoteAddress ?? 'unknown';
    const result = this.tryPair({
      value: typeof parsed.value === 'string' ? parsed.value : '',
      label: typeof parsed.label === 'string' ? parsed.label : '',
      userAgent: req.headers['user-agent'],
      ip,
      now: this.nowFn()
    });
    if (!result.ok) {
      write(result.status, { error: result.message });
      return;
    }
    const secure = isSecureRequest(req);
    write(
      200,
      { ok: true, token: result.token, device: result.device },
      this.cookieFor(result.token, secure)
    );
  }

  devices(): DeviceInfo[] {
    return listRemoteDevices().map((d) => ({ id: d.id, label: d.label }));
  }

  revokeDevice(id: string): void {
    revokeRemoteDevice(id);
  }

  revokeAllDevices(): void {
    revokeAllRemoteDevices();
  }

  /** Test/ops hooks. */
  invalidatePairing(): void {
    this.pairing = null;
  }

  // ---- internals ----

  private isBlocked(ip: string, now: number): boolean {
    const f = this.failures.get(ip);
    return !!f && f.blockedUntil > now;
  }

  private recordFailure(ip: string, now: number): void {
    const f = this.failures.get(ip) ?? {
      count: 0,
      windowStart: now,
      blockedUntil: 0
    };
    if (now - f.windowStart >= IP_WINDOW_MS) {
      f.count = 0;
      f.windowStart = now;
    }
    f.count += 1;
    if (f.count >= IP_FAIL_LIMIT && f.blockedUntil <= now) {
      f.blockedUntil = now + IP_BLOCK_MS;
    }
    this.failures.set(ip, f);
    this.totalFailures += 1;
    if (this.totalFailures >= TOTAL_FAIL_LIMIT) {
      // Invalidate the active code after 10 failed attempts in total.
      this.pairing = null;
      this.totalFailures = 0;
      this.logger.warn('remote', 'pairing invalidated after repeated failures');
    }
  }

  private tokenFromRequest(req: http.IncomingMessage): string {
    const authz = req.headers['authorization'];
    if (typeof authz === 'string' && /^bearer /i.test(authz)) {
      return authz.slice(7).trim();
    }
    const cookieHeader = req.headers['cookie'];
    if (typeof cookieHeader === 'string') {
      for (const part of cookieHeader.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        if (part.slice(0, i).trim() === REMOTE_COOKIE) {
          return part.slice(i + 1).trim();
        }
      }
    }
    return '';
  }

  private cookieFor(token: string, secure: boolean): string {
    const parts = [
      `${REMOTE_COOKIE}=${token}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${COOKIE_MAX_AGE_S}`
    ];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }
}
