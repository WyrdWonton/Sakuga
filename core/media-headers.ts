/**
 * Per-host media request header rules.
 *
 * PURE module: no Electron, no DOM, no imports with side effects - so the whole
 * decision is unit-testable in tests/media-headers.test.ts and can be reused by
 * the live test. Same discipline as shared/layout-geometry.ts.
 *
 * Why this exists: AnimeHeaven's CDN answers HTTP 400 to a plain MP4 range
 * request that carries `Sec-Fetch-Site: cross-site`, which the player surfaces
 * as "Media error (code 4)". The fix must be narrow: one extension declares the
 * hosts it owns, and only requests to that host family get a header removed.
 * The blast radius of a bad rule is limited by validateRule + planForRequest.
 */
import type { MediaHeaderRule } from '../shared/extension-api';

/** Hard caps. A source that needs more is doing something we did not design for. */
export const MAX_RULES = 8;
export const MAX_HEADERS_PER_RULE = 16;
/** `*.a.b.c.host` is already absurd; anything deeper is a typo or an attempt. */
const MAX_LABELS_AFTER_WILDCARD = 3;
const MAX_HOST_LABELS = 5;

/** Header names per RFC 7230 token shape (we additionally require a letter start). */
const HEADER_NAME_RE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;

/**
 * A deliberately short list of registry-level suffixes. Not a public-suffix
 * list - the point is only to refuse a rule whose base is a suffix a whole
 * country or the whole internet shares, which would put the rule in front of
 * traffic it does not belong to. Hosts *under* these (foo.co.uk) are fine;
 * `co.uk` as a rule base is not.
 */
const REGISTRY_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk',
  'com.au', 'net.au', 'org.au', 'id.au',
  'co.nz', 'com.br', 'com.mx', 'com.ar', 'com.co', 'com.pe',
  'co.jp', 'ne.jp', 'or.jp', 'com.cn', 'com.hk', 'com.tw',
  'com.sg', 'com.my', 'com.tr', 'com.ru', 'com.ua', 'co.za', 'co.kr'
]);

/** Characters that never belong in a host rule. */
const BAD_HOST_CHARS = /[\s@/?#:[\]\\]|(\d+\.\d+\.\d+\.\d+$)/;

/**
 * Normalize + check a host pattern. Returns the lowercase host, or null when
 * the pattern is not something an app should ever match against a URL.
 */
function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  if (BAD_HOST_CHARS.test(host)) return null;
  if (host.includes('..')) return null;

  let wildcard = false;
  if (host.startsWith('*.')) {
    wildcard = true;
    host = host.slice(2);
  }
  if (!host) return null;
  // every label must be a plain LDH label
  const labels = host.split('.');
  if (labels.some((l) => !/^[a-z0-9-]+$/.test(l) || l.startsWith('-') || l.endsWith('-'))) return null;
  if (labels.length > MAX_HOST_LABELS) return null;
  // a bare domain ('localhost') or a registry suffix ('com', 'co.uk') is not a
  // host family an extension can own
  if (labels.length < 2) return null;
  if (REGISTRY_SUFFIXES.has(host)) return null;
  if (wildcard && labels.length > MAX_LABELS_AFTER_WILDCARD) return null;
  return wildcard ? `*.${host}` : host;
}

function validHeaderName(name: unknown): name is string {
  return typeof name === 'string' && HEADER_NAME_RE.test(name);
}

/**
 * Accept only well-formed rules; everything else becomes null (dropped by the
 * caller, never thrown at the network layer).
 */
export function validateRule(rule: unknown): MediaHeaderRule | null {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null;
  const r = rule as Record<string, unknown>;
  const host = normalizeHost(r.host);
  if (!host) return null;

  const out: MediaHeaderRule = { host };

  if (r.remove !== undefined) {
    if (!Array.isArray(r.remove)) return null;
    if (r.remove.length > MAX_HEADERS_PER_RULE) return null;
    const names: string[] = [];
    for (const n of r.remove) {
      if (!validHeaderName(n)) return null;
      const lower = n.toLowerCase();
      if (!names.includes(lower)) names.push(lower);
    }
    if (names.length) out.remove = names;
  }

  if (r.set !== undefined) {
    if (!r.set || typeof r.set !== 'object' || Array.isArray(r.set)) return null;
    const entries = Object.entries(r.set as Record<string, unknown>);
    if (entries.length > MAX_HEADERS_PER_RULE) return null;
    const set: Record<string, string> = {};
    for (const [name, value] of entries) {
      if (!validHeaderName(name)) return null;
      if (value === undefined || value === null) return null;
      const v = String(value);
      // a value containing a CR/LF could forge a second header line
      if (/[\r\n\0]/.test(name) || /[\r\n\0]/.test(v)) return null;
      set[name] = v;
    }
    if (Object.keys(set).length) out.set = set;
  }

  return out;
}

export function validateRules(rules: unknown): MediaHeaderRule[] {
  if (!Array.isArray(rules)) return [];
  const out: MediaHeaderRule[] = [];
  for (const r of rules) {
    const v = validateRule(r);
    if (v) out.push(v);
  }
  return out;
}

/** Strip a port / IPv6 brackets and lowercase; '' when there is no usable host. */
export function hostnameOf(input: string): string {
  let host = String(input ?? '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end > 0 ? host.slice(0, end + 1) : '';
  }
  const colon = host.lastIndexOf(':');
  if (colon > 0 && /^\d+$/.test(host.slice(colon + 1))) host = host.slice(0, colon);
  return host;
}

/**
 * Does this rule apply to this hostname?
 * - exact rule: case-insensitive equality;
 * - `*.base`: matches a.example.com and a.b.example.com but NOT base itself,
 *   and NEVER a host that merely starts with the base text
 *   (animeheaven.me.attacker.example must not match *.animeheaven.me).
 */
export function ruleMatchesHost(rule: MediaHeaderRule, hostname: string): boolean {
  const host = hostnameOf(hostname);
  if (!host || !rule || typeof rule.host !== 'string') return false;
  const pattern = rule.host.toLowerCase();
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return host.length > base.length + 1 && host.endsWith(`.${base}`);
  }
  return host === pattern;
}

export interface MediaHeaderPlan {
  remove: string[];
  set: Record<string, string>;
}

export interface PlanOptions {
  /** default MAX_RULES; exposed so tests can prove the cap without 9 fixtures */
  maxRules?: number;
  /** called once per planning pass when rules had to be dropped */
  log?: (message: string) => void;
}

/**
 * Turn the request URL + the validated rule set into the mutations to apply.
 * Returns null when nothing applies (the caller then returns `undefined` and
 * the webRequest listener stays a no-op).
 *
 * Precedence: rules are consulted in order; the FIRST rule that mentions a
 * header name decides it; `remove` beats `set` for the same name (matching
 * core/session-hooks.ts, where removal is applied after setting).
 */
export function planForRequest(
  rules: MediaHeaderRule[],
  rawUrl: string,
  options: PlanOptions = {}
): MediaHeaderPlan | null {
  const maxRules = typeof options.maxRules === 'number' ? Math.max(0, options.maxRules) : MAX_RULES;
  let list = Array.isArray(rules) ? rules : [];
  if (list.length > maxRules) {
    options.log?.(
      `media-headers: ${list.length} rules, only the first ${maxRules} are consulted`
    );
    list = list.slice(0, maxRules);
  }
  if (!list.length) return null;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  // file:// and data: requests have no host to match; never apply a rule there
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = hostnameOf(url.host);
  if (!host) return null;

  const remove: string[] = [];
  const set: Record<string, string> = {};
  const claimed = new Set<string>();

  for (const rule of list) {
    if (!ruleMatchesHost(rule, host)) continue;
    for (const name of rule.remove ?? []) {
      const lower = String(name).toLowerCase();
      if (claimed.has(lower)) continue;
      claimed.add(lower);
      remove.push(lower);
    }
    for (const [name, value] of Object.entries(rule.set ?? {})) {
      const lower = name.toLowerCase();
      if (claimed.has(lower)) continue; // remove beats set, and the first rule wins
      claimed.add(lower);
      set[name] = value;
    }
  }

  if (!remove.length && !Object.keys(set).length) return null;
  return { remove, set };
}

/**
 * Bridge to the webRequest dispatcher: a plan becomes an explicit
 * `removeHeaders`/`set` mutation (never a partial full-map, which would drop
 * every header it does not repeat - see core/session-hooks.ts).
 */
export function planToMutation(plan: MediaHeaderPlan | null):
  | { removeHeaders?: string[]; set?: Record<string, string> }
  | undefined {
  if (!plan) return undefined;
  const out: { removeHeaders?: string[]; set?: Record<string, string> } = {};
  if (plan.remove.length) out.removeHeaders = plan.remove;
  if (Object.keys(plan.set).length) out.set = plan.set;
  return Object.keys(out).length ? out : undefined;
}
