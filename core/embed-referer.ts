/**
 * send an embed the Referer its source declared.
 *
 * Some embed hosts (Anikoto's megaplay.buzz `/stream/…` pages) answer
 * "We're Sorry! We can't find the file…" when the page request carries no
 * Referer, and serve the player when one is present. A browser on the
 * source's website sends `Referer: https://<site>/`; Sakuga's desktop window
 * is a `file://` page, which never sends a Referer, so the iframe request
 * arrived bare.
 *
 * The extension contract already lets `getStream` return
 * `headers: { Referer }` (used for hls/mp4 until now). For an `embed` stream
 * the app now remembers (exact embed URL -> that Referer) and a session hook
 * sets it on that one document request when the request has none.
 *
 * Bounds (unit-tested in tests/embed-referer.test.ts):
 *  - only the exact URL the extension returned, only frame documents
 *    (mainFrame/subFrame), only when no Referer was sent;
 *  - the Referer must be an http(s) URL on the extension's own host family
 *    (its metadata.baseUrl host, or a sub/parent domain of it) — a source can
 *    never make the app claim to come from a third site; it is reduced to its
 *    origin + "/";
 *  - at most 32 remembered URLs, each for 30 minutes.
 *
 * Pure: no Electron imports.
 */

export const EMBED_REFERER_MAX = 32;
export const EMBED_REFERER_TTL_MS = 30 * 60 * 1000;

function hostOf(u: string): string | null {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function sameFamily(a: string, b: string): boolean {
  const strip = (h: string) => h.replace(/^www\./, '');
  const x = strip(a);
  const y = strip(b);
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

/**
 * The Referer value to send, or null when the declared one is not allowed:
 * it must be http(s) and on the source's own host family. Returned as the
 * origin with a trailing slash (what a browser sends cross-origin).
 */
export function allowedEmbedReferer(referer: unknown, baseUrl: unknown): string | null {
  if (typeof referer !== 'string' || typeof baseUrl !== 'string') return null;
  const rh = hostOf(referer);
  const bh = hostOf(baseUrl);
  if (!rh || !bh || !sameFamily(rh, bh)) return null;
  return new URL(referer).origin + '/';
}

export class EmbedReferers {
  private entries = new Map<string, { referer: string; at: number }>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly max = EMBED_REFERER_MAX,
    private readonly ttlMs = EMBED_REFERER_TTL_MS
  ) {}

  /** Remember the Referer for one embed URL. Returns whether it was kept. */
  remember(embedUrl: unknown, referer: unknown, baseUrl: unknown): boolean {
    if (typeof embedUrl !== 'string' || !hostOf(embedUrl)) return false;
    const value = allowedEmbedReferer(referer, baseUrl);
    if (!value) return false;
    this.entries.delete(embedUrl); // re-insert = most recent
    this.entries.set(embedUrl, { referer: value, at: this.now() });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    return true;
  }

  refererFor(url: string): string | undefined {
    const e = this.entries.get(url);
    if (!e) return undefined;
    if (this.now() - e.at > this.ttlMs) {
      this.entries.delete(url);
      return undefined;
    }
    return e.referer;
  }

  size(): number {
    return this.entries.size;
  }
}

/** The session-hook decision for one outgoing request. */
export function embedRefererMutation(
  details: { url: string; resourceType: string; requestHeaders: Record<string, string> },
  store: EmbedReferers
): { set: Record<string, string> } | undefined {
  if (details.resourceType !== 'subFrame' && details.resourceType !== 'mainFrame') return undefined;
  const hasReferer = Object.keys(details.requestHeaders).some((k) => k.toLowerCase() === 'referer');
  if (hasReferer) return undefined;
  const referer = store.refererFor(details.url);
  return referer ? { set: { Referer: referer } } : undefined;
}

/** The app's one store: written by the `anime:stream` IPC, read by the session hook. */
export const embedReferers = new EmbedReferers();
