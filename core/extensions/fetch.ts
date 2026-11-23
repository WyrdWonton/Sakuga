/**
 * Extension download rules.
 *
 * The input is a URL to a single index.js file. Rules:
 *   - https: ONLY (initial URL and every redirect)
 *   - GitHub blob URLs are converted to raw.githubusercontent.com
 *   - at most 3 redirects, followed manually so each hop is checked
 *   - 15 s timeout for the whole download
 *   - max 512 KB
 *   - fetched ONCE, here, at install time. The stored snapshot is never
 *     re-fetched at startup or in the background; there is no update check
 *     and no auto-update. The only change path is a manual "Reinstall from
 * URL" which re-runs the full warning flow.
 *
 * The fetch implementation is injectable so tests run without a network.
 * This module only downloads and hashes — it never executes the file.
 */
import crypto from 'node:crypto';

export const EXT_MAX_BYTES = 512 * 1024;
export const EXT_TIMEOUT_MS = 15000;
export const EXT_MAX_REDIRECTS = 3;

export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface FetchInit {
  redirect?: 'follow' | 'manual' | 'error';
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export type FetchImpl = (url: string, init?: FetchInit) => Promise<FetchLikeResponse>;

export type FetchExtensionResult =
  | {
      ok: true;
      rawUrl: string;
      fileContents: string;
      sha256: string;
      size: number;
      redirects: number;
    }
  | { ok: false; message: string };

/**
 * Convert a GitHub blob URL to its raw equivalent:
 *   https://github.com/o/r/blob/branch/path -> https://raw.githubusercontent.com/o/r/branch/path
 * Non-GitHub URLs (and anything unparseable) are returned unchanged.
 */
export function toRawUrl(url: string): string {
  try {
    const u = new URL(url);
    if (
      (u.hostname === 'github.com' || u.hostname === 'www.github.com') &&
      u.pathname.includes('/blob/')
    ) {
      const parts = u.pathname.split('/');
      const i = parts.indexOf('blob');
      if (i >= 2 && i + 2 < parts.length) {
        const owner = parts[i - 2];
        const repo = parts[i - 1];
        const rest = parts.slice(i + 1);
        const branch = rest.shift();
        return (
          'https://raw.githubusercontent.com/' +
          owner +
          '/' +
          repo +
          '/' +
          branch +
          '/' +
          rest.join('/')
        );
      }
    }
  } catch {
    // not a URL; the caller will reject it
  }
  return url;
}

const defaultFetch: FetchImpl = (url, init) =>
  (fetch as unknown as (u: string, i?: unknown) => Promise<FetchLikeResponse>)(
    url,
    {
      method: 'GET',
      redirect: init?.redirect ?? 'manual',
      signal: init?.signal,
      headers: { accept: '*/*', ...(init?.headers ?? {}) }
    }
  );

/**
 * Download the extension snapshot following the rules above.
 * Returns the exact bytes plus the final (raw) URL and SHA-256.
 */
export async function fetchExtensionSource(
  sourceUrl: string,
  opts: {
    fetchImpl?: FetchImpl;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
  } = {}
): Promise<FetchExtensionResult> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const timeoutMs = opts.timeoutMs ?? EXT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? EXT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? EXT_MAX_REDIRECTS;

  const raw = toRawUrl(String(sourceUrl ?? ''));
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, message: 'Not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      message: 'Only https: URLs are allowed to download extensions.'
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let finalUrl = raw;
    let redirects = 0;
    let resp = await fetchImpl(finalUrl, {
      redirect: 'manual',
      signal: controller.signal
    });

    // Follow redirects manually: every hop must be https and is counted.
    while (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) {
        return { ok: false, message: 'Redirect without a location header.' };
      }
      redirects += 1;
      if (redirects > maxRedirects) {
        return {
          ok: false,
          message: 'Too many redirects (more than ' + maxRedirects + ').'
        };
      }
      let next: URL;
      try {
        next = new URL(loc, finalUrl);
      } catch {
        return { ok: false, message: 'Redirect location is not a valid URL.' };
      }
      if (next.protocol !== 'https:') {
        return {
          ok: false,
          message: 'A redirect left https: and was refused.'
        };
      }
      finalUrl = next.toString();
      resp = await fetchImpl(finalUrl, {
        redirect: 'manual',
        signal: controller.signal
      });
    }

    if (!resp.ok) {
      return { ok: false, message: 'Download failed (HTTP ' + resp.status + ').' };
    }
    const cl = Number(resp.headers.get('content-length') ?? '');
    if (Number.isFinite(cl) && cl > 0 && cl > maxBytes) {
      return {
        ok: false,
        message: 'The file is too large (limit ' + maxBytes + ' bytes).'
      };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return {
        ok: false,
        message: 'The file is too large (limit ' + maxBytes + ' bytes).'
      };
    }
    if (buf.byteLength === 0) {
      return { ok: false, message: 'The file is empty.' };
    }
    const fileContents = buf.toString('utf8');
    return {
      ok: true,
      rawUrl: finalUrl,
      fileContents,
      sha256: crypto
        .createHash('sha256')
        .update(fileContents, 'utf8')
        .digest('hex'),
      size: buf.byteLength,
      redirects
    };
  } catch (e) {
    if (controller.signal.aborted) {
      return {
        ok: false,
        message: 'The download timed out after ' + timeoutMs / 1000 + ' s.'
      };
    }
    return {
      ok: false,
      message:
        'Download failed: ' + (e instanceof Error ? e.message : String(e))
    };
  } finally {
    clearTimeout(timer);
  }
}
