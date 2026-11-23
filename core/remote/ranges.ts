/**
 * Remote access network ranges. Pure logic, no Electron —
 * unit-tested directly against many addresses.
 *
 * Access modes (setting `remoteMode`):
 * - local:     loopback only (for use behind `tailscale serve`)
 * - tailscale: loopback plus Tailscale ranges (default)
 * - lan:       Tailscale ranges plus private LAN ranges
 */
export type RemoteMode = 'local' | 'tailscale' | 'lan';

export interface RangeSet {
  v4: string[];
  v6: string[];
}

const V4_LOOPBACK = ['127.0.0.0/8'];
const V4_TAILSCALE = ['100.64.0.0/10'];
const V4_LAN = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
const V6_LOOPBACK = ['::1/128'];
const V6_TAILSCALE = ['fd7a:115c:a1e0::/48'];
const V6_LAN = ['fc00::/7', 'fe80::/10'];

export function rangesForMode(mode: RemoteMode): RangeSet {
  switch (mode) {
    case 'local':
      return { v4: [...V4_LOOPBACK], v6: [...V6_LOOPBACK] };
    case 'tailscale':
      return {
        v4: [...V4_LOOPBACK, ...V4_TAILSCALE],
        v6: [...V6_LOOPBACK, ...V6_TAILSCALE]
      };
    case 'lan':
      return {
        v4: [...V4_LOOPBACK, ...V4_TAILSCALE, ...V4_LAN],
        v6: [...V6_LOOPBACK, ...V6_TAILSCALE, ...V6_LAN]
      };
  }
}

/** Parse an IPv4 address into 4 octets, or null. */
export function parseIpv4(addr: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return o;
}

/**
 * Parse an IPv6 address (compressed form, optional embedded IPv4 in the last
 * group, e.g. `::ffff:192.168.1.5`) into 8 normalized groups, or null.
 */
export function parseIpv6(addr: string): string[] | null {
  if (!addr.includes(':')) return null;
  let a = addr.toLowerCase();
  // Embedded IPv4 in the last group: ::ffff:1.2.3.4 -> ::ffff:0102:0304
  const v4m = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4m) {
    const v4 = parseIpv4(v4m[2]);
    if (!v4) return null;
    const pairs = [
      ((v4[0] << 8) | v4[1]).toString(16),
      ((v4[2] << 8) | v4[3]).toString(16)
    ];
    a = v4m[1] + pairs.join(':');
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups: string[];
  if (halves.length === 2) {
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  } else if (a === '::') {
    groups = Array(8).fill('0');
  } else {
    groups = a.split(':');
    if (groups.length !== 8) return null;
  }
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups[i] = g.padStart(4, '0');
  }
  return groups;
}

function v4Bits(octets: number[]): bigint {
  let v = 0;
  for (const o of octets) v = (v << 8) | o;
  return BigInt(v) << 96n; // low 32 bits of a 128-bit word
}

function v6Bits(groups: string[]): bigint {
  let v = 0n;
  for (const g of groups) v = (v << 16n) | BigInt(parseInt(g, 16));
  return v;
}

function prefixMatches(bits: bigint, pBits: bigint, len: number): boolean {
  const shift = 128n - BigInt(len);
  return (bits >> shift) === (pBits >> shift);
}

function inCidr128(bits: bigint, cidr: string): boolean {
  const [prefix, lenStr] = cidr.split('/');
  const len = lenStr === undefined ? 128 : Number(lenStr);
  if (len === 0 || len > 128) return false;
  const p4 = parseIpv4(prefix);
  if (p4 !== null) return prefixMatches(bits, v4Bits(p4), len);
  const p6 = parseIpv6(prefix);
  if (p6 !== null) return prefixMatches(bits, v6Bits(p6), len);
  return false;
}

/**
 * Is a socket remote address allowed for this mode? Handles IPv4, IPv6 and
 * IPv4-mapped IPv6 (::ffff:192.168.1.5) — mapped addresses are checked
 * against the v4 ranges.
 */
export function isAllowedRemoteAddress(
  remote: string,
  mode: RemoteMode
): boolean {
  const ranges = rangesForMode(mode);
  const v4 = parseIpv4(remote);
  if (v4) return ranges.v4.some((c) => inCidr128(v4Bits(v4), c));
  const v6 = parseIpv6(remote);
  if (!v6) return false;
  if (ranges.v6.some((c) => inCidr128(v6Bits(v6), c))) return true;
  // IPv4-mapped IPv6: ::ffff:a.b.c.d -> check the embedded v4 address
  const isMapped =
    v6.slice(0, 5).every((g) => g === '0000') &&
    v6[5] === 'ffff' &&
    v6.slice(6, 7).some((g) => g !== '0000');
  if (isMapped) {
    const o = [
      (parseInt(v6[6], 16) >> 8) & 255,
      parseInt(v6[6], 16) & 255,
      (parseInt(v6[7], 16) >> 8) & 255,
      parseInt(v6[7], 16) & 255
    ];
    return ranges.v4.some((c) => inCidr128(v4Bits(o), c));
  }
  return false;
}

export function isLoopbackAddress(addr: string): boolean {
  const v4 = parseIpv4(addr);
  if (v4) return v4[0] === 127;
  const v6 = parseIpv6(addr);
  if (!v6) return false;
  if (v6[7] === '0001' && v6.slice(0, 7).every((g) => g === '0000')) {
    return true; // ::1
  }
  if (
    v6.slice(0, 5).every((g) => g === '0000') &&
    v6[5] === 'ffff' &&
    v6.slice(6, 7).some((g) => g !== '0000')
  ) {
    // IPv4-mapped: check the embedded IPv4 address
    const o = [
      (parseInt(v6[6], 16) >> 8) & 255,
      parseInt(v6[6], 16) & 255,
      (parseInt(v6[7], 16) >> 8) & 255,
      parseInt(v6[7], 16) & 255
    ];
    return o[0] === 127;
  }
  return false;
}

/**
 * DNS-rebinding protection: is this Host header (port stripped) acceptable?
 * Allowed: IP literals, `localhost`, the machine hostname (and `.local`),
 * `*.ts.net`, and the optional `remoteExtraHosts` list.
 */
export function hostAllowed(
  hostHeader: string,
  extraHosts: string[],
  machineHost: string
): boolean {
  let host = (hostHeader ?? '').trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end >= 0 ? host.slice(1, end) : host.slice(1);
  } else {
    const i = host.indexOf(':');
    if (i >= 0) host = host.slice(0, i); // strip :port
  }
  if (!host) return false;
  if (parseIpv4(host) || parseIpv6(host)) return true;
  if (host === 'localhost') return true;
  const mh = machineHost.toLowerCase();
  if (mh && (host === mh || host === mh + '.local')) return true;
  if (host.endsWith('.ts.net')) return true;
  return extraHosts
    .map((h) => h.trim().toLowerCase())
    .includes(host);
}
