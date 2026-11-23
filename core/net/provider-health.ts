/**
 * Provider health.
 *
 * Replaces the Jikan-only circuit breaker in core/mal/index.ts with a
 * provider-generic one, because the app now has two metadata providers
 * (AniList, official MyAnimeList) and the failure modes are the same: a host
 * that is unreachable from this network should be skipped for a few minutes so
 * the other provider answers in milliseconds instead of every call waiting out
 * three 20 s timeouts.
 *
 * Two rules the Jikan breaker already encoded and this keeps:
 *  - only a HARD network failure (or a server-side 5xx) opens the breaker. A
 *    404 is a normal answer — AniList returns 404 for every random media id
 *    that does not exist — and a 400 means our own query is wrong; neither
 *    says anything about the service;
 *  - injected fetchers (tests) never touch shared state, so a unit test cannot
 *    trip the breaker for the real app and vice versa.
 */

export type MetadataProvider = 'anilist' | 'mal';

/** How long a provider stays skipped after one hard network failure. */
export const PROVIDER_DOWN_MS = 5 * 60_000;

const downUntil = new Map<MetadataProvider, number>();

/** Providers whose last call failed at the network level. */
export function providerDown(): MetadataProvider[] {
  const now = Date.now();
  return [...downUntil.entries()]
    .filter(([, until]) => until > now)
    .map(([p]) => p);
}

/** Epoch-ms until which this provider is skipped (0 = not skipped). */
export function providerDownUntil(p: MetadataProvider): number {
  const v = downUntil.get(p) ?? 0;
  return v > Date.now() ? v : 0;
}

export function isOpen(p: MetadataProvider): boolean {
  return providerDownUntil(p) > 0;
}

export function noteProviderDown(p: MetadataProvider, ms: number = PROVIDER_DOWN_MS): void {
  downUntil.set(p, Date.now() + ms);
}

/** A successful call clears the breaker for that provider. */
export function noteProviderUp(p: MetadataProvider): void {
  downUntil.delete(p);
}

/** Settings "retry now" / Diagnostics reset / tests. */
export function resetProviderBreaker(p?: MetadataProvider): void {
  if (p === undefined) downUntil.clear();
  else downUntil.delete(p);
}
