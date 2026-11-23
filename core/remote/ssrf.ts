/**
 * SSRF protection for the stream proxy.
 *
 * Stream hosts must be PUBLIC addresses: loopback, private (RFC 1918),
 * link-local (incl. the cloud metadata range), unique-local IPv6, and the
 * Tailscale CGNAT range (100.64.0.0/10) are all rejected. Hostnames are
 * resolved first and every returned address is checked; unparseable inputs
 * fail closed. The check is re-run after every redirect hop by the proxy.
 *
 * Pure functions where possible so 1h can unit-test the address logic
 * without any network.
 */
import dns from 'node:dns';

/** Returns the IP addresses a hostname resolves to (all of them). */
export type IpResolver = (hostname: string) => Promise<string[]>;

const defaultResolver: IpResolver = async (hostname: string) => {
  const addrs = await dns.promises.lookup(hostname, { all: true });
  return addrs.map((a) => a.address);
};

/** A check that throws when a URL must not be fetched. */
export type SsrfCheck = (url: string) => Promise<void>;

/**
 * Build an SSRF check. `resolver` is injectable for tests (default:
 * dns.promises.lookup with all: true).
 */
export function createSsrfCheck(opts: { resolver?: IpResolver } = {}): SsrfCheck {
  const resolver = opts.resolver ?? defaultResolver;
  return async (url: string) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error('bad-url');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('bad-scheme');
    }
    const host = u.hostname;
    if (!host) throw new Error('bad-host');
    if (isIpLiteral(host)) {
      if (isPrivateAddress(host)) throw new Error('private-address');
      return;
    }
    let addrs: string[];
    try {
      addrs = await resolver(host);
    } catch {
      throw new Error('dns-failure');
    }
    if (!addrs.length) throw new Error('dns-failure');
    if (addrs.some((a) => isPrivateAddress(a))) throw new Error('private-address');
  };
}

function isIpLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '');
  return h.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
}

/**
 * True when an IP address is loopback, private, link-local, unique-local,
 * multicast, or otherwise not a public internet address. Fail-closed:
 * anything that does not parse is treated as private.
 */
export function isPrivateAddress(ip: string): boolean {
  const t = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!t) return true;
  const v4 = ipv4Parts(t);
  if (v4) return ipv4Private(v4);
  if (t.includes(':')) return ipv6Private(t);
  return true;
}

function ipv4Parts(ip: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map((x) => Number(x));
  if (p.some((n) => Number.isNaN(n) || n > 255)) return null;
  return [p[0], p[1], p[2], p[3]];
}

function ipv4Private([a, b]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // RFC1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64/10
  if (a >= 224) return true; // multicast + 255.255.255.255
  return false;
}

/** Expand an IPv6 address to 8 hextets; null when it does not parse. */
function expandV6(ip: string): number[] | null {
  let s = ip;
  if (!s.includes(':')) return null;
  // Embedded trailing IPv4 (e.g. ::ffff:192.168.1.1, fe80::a.b.c.d).
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.') && lastColon >= 0) {
    const head = s.slice(0, lastColon);
    const p = ipv4Parts(s.slice(lastColon + 1));
    if (!p) return null;
    s =
      head +
      ':' +
      (((p[0] << 8) | p[1]) & 0xffff).toString(16) +
      ':' +
      (((p[2] << 8) | p[3]) & 0xffff).toString(16);
  }
  const parse = (x: string): number[] =>
    x === ''
      ? []
      : x.split(':').map((h) =>
          h === '' || h.length > 4 || !/^[0-9a-f]+$/.test(h) ? NaN : parseInt(h, 16)
        );
  const halves = s.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const left = parse(halves[0]);
    const right = parse(halves[1]);
    if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
    if (left.length + right.length > 7) return null;
    return [
      ...left,
      ...Array(8 - left.length - right.length).fill(0),
      ...right
    ];
  }
  const full = parse(s);
  if (full.length !== 8 || full.some(Number.isNaN)) return null;
  return full;
}

function ipv6Private(ip: string): boolean {
  let s = ip;
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  // IPv4-mapped / IPv4-compatible: check the embedded IPv4 address.
  const v4m = /^(::ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4m) {
    const p = ipv4Parts(v4m[2]);
    return p ? ipv4Private(p) : true;
  }
  const full = expandV6(s);
  if (!full) return true; // unparseable: fail closed
  if (full.every((x) => x === 0)) return true; // ::
  if (full.every((x, i) => (i < 7 ? x === 0 : x === 1))) return true; // ::1
  // ::ffff:0:0/96 IPv4-mapped (and deprecated 0::/96 compatible). Node's
  // URL parser normalizes `::ffff:a.b.c.d` to pure hex, so check it here.
  if (
    full[0] === 0 &&
    full[1] === 0 &&
    full[2] === 0 &&
    full[3] === 0 &&
    full[4] === 0 &&
    (full[5] === 0xffff || full[5] === 0)
  ) {
    return ipv4Private([
      (full[6] >> 8) & 0xff,
      full[6] & 0xff,
      (full[7] >> 8) & 0xff,
      full[7] & 0xff
    ]);
  }
  const first = full[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (incl. fd7a::/32 Tailscale)
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}
