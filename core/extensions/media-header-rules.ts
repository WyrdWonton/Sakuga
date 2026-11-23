/**
 * Per-extension media header rules, cached for the request path.
 *
 * `beforeSendHeaders` runs for EVERY request and must stay synchronous, while
 * asking an extension for anything goes through the loader's safe wrapper, which
 * is asynchronous (timeout + error containment + stats). So the rules are read
 * once per extension set and cached; the request path only reads the cache.
 *
 * Containment rules:
 * - an extension method can never throw into the network layer (safe wrapper);
 * - invalid rules are dropped by validateRule, never applied "partially";
 * - the flattened list is capped (MAX_RULES) with first-wins by extension order.
 */
import type { LoadedExtension } from './loader';
import { isExtensionError, type MediaHeaderRule } from '../../shared/extension-api';
import {
  MAX_RULES,
  planForRequest,
  planToMutation,
  validateRules,
  type MediaHeaderPlan
} from '../media-headers';
import type { Logger } from '../log/logger';

let sources: LoadedExtension[] = [];
let cached: MediaHeaderRule[] = [];
let cacheKey = '\u0000invalid';
let log: Logger | null = null;
/** in-flight refresh, so a burst of reloads cannot interleave */
let refreshing: Promise<void> = Promise.resolve();

export function setMediaHeaderLogger(l: Logger): void {
  log = l;
}

/**
 * id@version+hasHook per extension. A reload that changes which extensions are
 * enabled (or installs a new build) changes the key; a no-op reload does not
 * re-consult every extension.
 */
function keyOf(list: LoadedExtension[]): string {
  return list
    .map(
      (e) =>
        `${e.metadata.id}@${e.metadata.version ?? '?'}:${
          typeof (e as { mediaHeaders?: unknown }).mediaHeaders === 'function' ? 1 : 0
        }`
    )
    .join('|');
}

async function build(): Promise<MediaHeaderRule[]> {
  const rules: MediaHeaderRule[] = [];
  // log descriptions carry the source id; the cached rules themselves stay
  // exactly what the extension declared (tests deep-equal them, and the request
  // path must never see a property nobody declared)
  const described: string[] = [];
  for (const e of sources) {
    const fn = (e as { mediaHeaders?: () => Promise<unknown> }).mediaHeaders;
    if (typeof fn !== 'function') continue;
    let result: unknown;
    try {
      result = await fn();
    } catch (err) {
      // safe() already contains this; belt-and-braces so this module can never
      // be the thing that breaks a request.
      log?.error('media-headers', `${e.metadata.id} mediaHeaders() threw`, {
        error: err instanceof Error ? err.message : String(err)
      });
      continue;
    }
    if (isExtensionError(result)) {
      log?.warn('media-headers', `${e.metadata.id} mediaHeaders() returned an error`, {
        message: result.message
      });
      continue;
    }
    if (!Array.isArray(result)) {
      log?.warn('media-headers', `${e.metadata.id} mediaHeaders() did not return an array`);
      continue;
    }
    const valid = validateRules(result);
    if (valid.length !== result.length) {
      log?.warn('media-headers', `${e.metadata.id} mediaHeaders(): ${result.length - valid.length} invalid rule(s) dropped`, {
        kept: valid.map((r) => r.host)
      });
    }
    rules.push(...valid);
    for (const r of valid) {
      described.push(
        `${r.host} -${(r.remove ?? []).join(',-')}${
          r.set ? ' +' + Object.keys(r.set).join(',+') : ''
        } (from ${e.metadata.id}@${e.metadata.version ?? '?'})`
      );
    }
    if (rules.length > MAX_RULES) {
      log?.warn('media-headers', `media header rules truncated to ${MAX_RULES}`, {
        from: sources.map((s) => s.metadata.id).join(',')
      });
      break;
    }
  }
  const applied = rules.slice(0, MAX_RULES);
  if (applied.length) logApplied(applied, described);
  else log?.debug('media-headers', 'no source requested any media header change');
  return applied;
}

/**
 * Point the cache at a new set of loaded extensions and start refreshing it in
 * the background. Safe to call on every reload; the request path keeps using
 * whatever the last completed refresh produced.
 */
export function setMediaHeaderSources(list: LoadedExtension[]): void {
  sources = Array.isArray(list) ? list : [];
  const key = keyOf(sources);
  if (key === cacheKey) return;
  cacheKey = key;
  refreshing = refreshing.then(build).then(
    (rules) => {
      // A newer refresh may have started while this one ran; only the newest
      // key's result may land.
      if (key === cacheKey) cached = rules;
    },
    (err) => {
      log?.error('media-headers', 'media header rule refresh failed', {
        error: err instanceof Error ? err.message : String(err)
      });
    }
  );
}

/**
 * Log what the network layer is now doing to outbound requests. This is
 * user-facing diagnostics, not test scaffolding: a source asking to change
 * request headers is exactly the kind of thing worth having in the app log, and
 * it is how the live gate can prove that only declared hosts are touched rather
 * than a blanket rule. Written once per rebuild, never per request.
 */
function logApplied(rules: MediaHeaderRule[], described: string[]): void {
  log?.info('media-headers', `${rules.length} media header rule(s) active`, {
    rules: described.slice(0, rules.length)
  });
}

/** Await every queued refresh (used by tests and by nothing at runtime). */
export function mediaHeadersSettled(): Promise<void> {
  return refreshing;
}

/** Synchronous read used by the webRequest handler. */
export function currentMediaHeaderRules(): MediaHeaderRule[] {
  return cached;
}

/** Plan for one URL from the cached rules (null when nothing applies). */
export function planMediaHeadersFor(url: string): MediaHeaderPlan | null {
  if (!cached.length) return null;
  return planForRequest(cached, url);
}

/**
 * The handler body: an explicit remove/set mutation, or undefined so the
 * dispatcher leaves the request completely alone. Never returns a partial
 * `requestHeaders` map - that would delete every header it does not repeat.
 */
export function mediaHeaderMutation(url: string) {
  return planToMutation(planMediaHeadersFor(url));
}

/** Test helper: empty the cache without touching the source list. */
export function clearMediaHeaderRuleCache(): void {
  cached = [];
  cacheKey = '\u0000invalid';
}
