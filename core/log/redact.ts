/**
 * Log redaction. Pure, dependency-free, unit-testable.
 *
 * Every message and field value passes through the returned function
 * BEFORE storage. Rules (spec 10a):
 *   1. the MAL Client ID value (read from settings)
 *   2. any 32-hex string next to a `client` / `X-MAL-CLIENT-ID` label
 *   3. Authorization / Cookie / Set-Cookie header values
 *   4. query-string values for token/key/auth/sig/signature/session/
 *      password/secret/apikey/access_token
 *   5. any 40+ character base64/hex-looking token
 *   6. (flag) the user's home directory path, replaced with `~`
 */

export const REDACTED = '[REDACTED]';

export interface RedactOptions {
  /** Exact MAL Client ID value to scrub (from settings). */
  malClientId?: string | null;
  /** When provided, this path is replaced with `~` in log values. */
  homeDir?: string | null;
}

export type RedactFn = (value: string) => string;

export function makeRedact(opts: RedactOptions = {}): RedactFn {
  const client = (opts.malClientId ?? '').trim();
  const home = (opts.homeDir ?? '').trim();
  const redact = (value: string): string => {
    let s = value;
    // 1. Exact Client ID from settings (longest, most specific first).
    if (client.length >= 8) s = s.split(client).join(REDACTED);
    // 2. 32-hex id sitting right after a client / X-MAL-CLIENT-ID label.
    s = s.replace(
      /\b((?:client|x-mal-client-id)\b["']?\s*[:=]\s*["']?)([0-9a-f]{32})\b/gi,
      (_m, pre: string) => pre + REDACTED
    );
    // 3. Sensitive header values (rest of the line is the value).
    s = s.replace(
      /\b(authorization|set-cookie|cookie)\b\s*[:=]\s*([^\r\n]+)/gi,
      (_m, name: string) => `${name}: ${REDACTED}`
    );
    // 4. Sensitive query-string values. The key may be part of a longer
    //    name (access_token, API_KEY): require a [?&_-] boundary before it.
    s = s.replace(
      /([?&_-])(token|key|auth|sig|signature|session|password|secret|apikey|access_token)(=)([^&\s#]+)/gi,
      (_m, p: string, k: string) => `${p}${k}=***`
    );
    // 5. Long base64/hex-looking tokens.
    s = s.replace(/[\-+/=A-Za-z0-9]{40,}/g, REDACTED);
    // 6. Home directory (flag: only when provided).
    if (home.length > 0) s = s.split(home).join('~');
    return s;
  };
  return redact;
}

/**
 * Recursively redact every string in a value (field objects). Numbers,
 * booleans and null pass through untouched. Cycles are broken.
 */
export function redactValue(
  value: unknown,
  redact: RedactFn,
  seen: WeakSet<object> = new WeakSet()
): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    return value.map((v) => redactValue(v, redact, seen));
  }
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[redact(k)] = redactValue(v, redact, seen);
    }
    return out;
  }
  return value;
}
