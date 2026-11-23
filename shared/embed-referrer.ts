/**
 * (phone half): the remote page is served with
 * `Referrer-Policy: no-referrer` so the pairing token never reaches third
 * parties. Some embed hosts refuse a request with no Referer at all
 * (Anikoto's megaplay.buzz: "We're Sorry! We can't find the file…"). When the
 * source declares that its embed needs a Referer, the phone's iframe sends
 * only the computer's origin (`http://192.168.x.x:47800/`) — no path, no
 * query, no token. The desktop window gets the declared Referer from main
 * instead (core/embed-referer.ts), so this only applies to remote clients.
 */
export function embedReferrerPolicy(
  remote: boolean,
  stream: { type: string; headers?: Record<string, string> }
): 'origin' | null {
  if (!remote || stream.type !== 'embed') return null;
  const h = stream.headers ?? {};
  return Object.keys(h).some((k) => k.toLowerCase() === 'referer' && !!h[k]) ? 'origin' : null;
}
