/**
 * Remote access diagnostics helpers.
 *
 * Pure, Electron-free building blocks for the Diagnostics "Remote access"
 * section. Redaction rules:
 *   - client addresses are ALWAYS masked (192.168.x.x / fd7a:115c:x)
 *   - tokens, cookies, pairing codes and other secrets never enter here
 *   - the machine's own listening addresses are its own and stay visible
 */
import type {
  RemoteDiagnostics,
  RemoteDiagnosticsProxyStats,
  RemoteDiagnosticsRejection,
  RemoteDiagnosticsSelfTest
} from '../../shared/diagnostics';

/** Raw rejection entry as recorded by the server (unmasked, internal only). */
export interface RawRejection {
  reason: string;
  ip: string;
  at: number;
}

/** In-memory ring size for the rejection history. */
export const REJECTION_HISTORY = 20;

/** Bounded log of rejected remote connections/requests (newest-first read). */
export class RejectionLog {
  private list: RawRejection[] = [];

  push(reason: string, ip: string, at: number = Date.now()): void {
    this.list.push({ reason, ip, at });
    if (this.list.length > REJECTION_HISTORY) this.list.shift();
  }

  /** Up to REJECTION_HISTORY entries, newest first. */
  recent(): RawRejection[] {
    return [...this.list].reverse();
  }

  clear(): void {
    this.list = [];
  }
}

/**
 * Mask a client address for diagnostics output. Private/loopback IPv4 keeps
 * the first two octets (192.168.x.x), public IPv4 the first three
 * (203.0.113.x), IPv6 the first two groups; anything else is 'unknown'.
 */
export function maskRemoteAddress(ip: string): string {
  const v = (ip ?? '').trim();
  if (v === '') return 'unknown';
  if (v === 'unknown' || v === 'localhost') return v;
  const m4 = v.match(/(\d{1,3}\.){2}\d{1,3}\.\d{1,3}$/);
  if (m4) {
    const prefix = v.slice(0, v.length - m4[0].length);
    const octets = m4[0].split('.');
    const a = Number(octets[0]);
    const b = Number(octets[1]);
    const privateNet =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254);
    const kept = privateNet
      ? octets.slice(0, 2).join('.') + '.x.x'
      : octets.slice(0, 3).join('.') + '.x';
    return prefix + kept;
  }
  if (v.includes(':')) {
    const parts = v.split(':');
    if (parts.length >= 2) return parts[0] + ':' + parts[1] + ':x';
    return v + ':x';
  }
  return 'unknown';
}

/** Input for collectRemoteDiagnostics (rejections still unmasked). */
export interface RemoteDiagnosticsInput {
  enabled: boolean;
  mode: string;
  port: number;
  running: boolean;
  /** The machine's own listening addresses (not client addresses). */
  addresses: string[];
  devices: Array<{ label: string; lastSeenAt: number | null }>;
  rejections: RawRejection[];
  proxy: RemoteDiagnosticsProxyStats;
  lastError: string | null;
  /** connection self-test summary, passed through (already masked). */
  selftest?: RemoteDiagnosticsSelfTest;
}

/**
 * Build the redacted diagnostics section: client addresses masked, lists
 * capped, no credentials or secrets anywhere in the output.
 */
export function collectRemoteDiagnostics(
  input: RemoteDiagnosticsInput
): RemoteDiagnostics {
  const rejections: RemoteDiagnosticsRejection[] = input.rejections
    .slice(0, REJECTION_HISTORY)
    .map((r) => ({ reason: r.reason, address: maskRemoteAddress(r.ip), at: r.at }));
  const proxy: RemoteDiagnosticsProxyStats = {
    active: input.proxy.active,
    issued: input.proxy.issued,
    served: input.proxy.served,
    failed: input.proxy.failed
  };
  return {
    enabled: input.enabled,
    mode: input.mode,
    port: input.port,
    running: input.running,
    addresses: input.addresses.slice(0, 16),
    deviceCount: input.devices.length,
    devices: input.devices.slice(0, 10),
    rejections,
    proxy,
    lastError: input.lastError,
    // capped so a saved report stays small; the check list is 6 rows anyway
    selftest: input.selftest
      ? {
          ...input.selftest,
          checks: input.selftest.checks.slice(0, 12),
          urls: input.selftest.urls.slice(0, 4)
        }
      : undefined
  };
}
