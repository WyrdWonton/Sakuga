/**
 * Pure helpers for the Settings > Remote access address list.
 * No I/O: the main process feeds `os.networkInterfaces()` output and the
 * (optional) `tailscale status --json` text into these functions, and the
 * results are unit-tested in tests/remote-addr.test.ts.
 */

/** Loose shape of `os.networkInterfaces()` so this stays importable anywhere. */
export type RemoteIfaces = Record<
  string,
  Array<{ address?: string; family?: number | string }> | undefined
>;

export interface ClassifiedAddresses {
  /** 100.64.0.0/10 (Tailscale CGNAT range). */
  tailscale: string[];
  /** Private LAN IPv4 addresses (10/8, 172.16/12, 192.168/16). */
  lan: string[];
}

function parseIpv4(s: string): [number, number, number, number] | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return [out[0], out[1], out[2], out[3]];
}

/** True for 100.64.0.0/10 (Tailscale). */
export function isTailscaleIpv4(s: string): boolean {
  const a = parseIpv4(s);
  return !!a && a[0] === 100 && a[1] >= 64 && a[1] <= 127;
}

/** True for LAN IPv4: 10/8, 172.16/12, 192.168/16. */
export function isLanIpv4(s: string): boolean {
  const a = parseIpv4(s);
  if (!a) return false;
  if (a[0] === 10) return true;
  if (a[0] === 172 && a[1] >= 16 && a[1] <= 31) return true;
  if (a[0] === 192 && a[1] === 168) return true;
  return false;
}

/**
 * Split an `os.networkInterfaces()` result into the addresses a phone could
 * dial. Loopback, link-local (169.254/16), 0/8 and IPv6 entries are ignored.
 * Results are deduped and sorted for stable display.
 */
export function classifyRemoteAddresses(
  ifaces: RemoteIfaces
): ClassifiedAddresses {
  const tailscale = new Set<string>();
  const lan = new Set<string>();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const e of entries) {
      if (!e || typeof e.address !== 'string' || e.address === '') continue;
      const family = String(e.family ?? '');
      const isV4 = family === '' || family === '4' || family === 'IPv4';
      if (!isV4) continue;
      if (isTailscaleIpv4(e.address)) tailscale.add(e.address);
      else if (isLanIpv4(e.address)) lan.add(e.address);
    }
  }
  return {
    tailscale: [...tailscale].sort(),
    lan: [...lan].sort()
  };
}

/**
 * Extract the MagicDNS name from `tailscale status --json` output
 * (`Self.DNSName`, e.g. "sakuga-abc12.ts.net."). Returns null for any
 * malformed input — the caller treats "no name" the same as "not installed".
 */
export function magicDnsFromTailscaleStatus(text: string): string | null {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof obj !== 'object' || obj === null) return null;
  const self = (obj as Record<string, unknown>).Self;
  if (typeof self !== 'object' || self === null) return null;
  const dns = (self as Record<string, unknown>).DNSName;
  if (typeof dns !== 'string' || dns === '') return null;
  return dns.replace(/\.$/, '');
}

/** The address the QR code should use: Tailscale first, then first LAN IP. */
export function preferredRemoteAddress(a: ClassifiedAddresses): string | null {
  if (a.tailscale.length > 0) return a.tailscale[0];
  if (a.lan.length > 0) return a.lan[0];
  return null;
}

/** `mm:ss` countdown for a pairing code (clamped at 0:00). Pure for tests. */
export function pairingCountdown(expiresAt: number, now: number): string {
  const ms = Math.max(0, expiresAt - now);
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
