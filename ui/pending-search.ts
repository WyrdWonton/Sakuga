/**
 * Pending cross-source search.
 *
 * Views that show external metadata (Discover) can request a normal
 * cross-source search for a title. The request is stored here and Browse
 * picks it up on its next mount, where it runs exactly like a typed
 * search. Nothing else happens until Browse is mounted.
 */
let pending: string | null = null;

export function requestSearch(title: string): void {
  const q = title.trim();
  if (!q) return;
  pending = q;
  if (location.hash !== '#/browse') location.hash = '#/browse';
}

export function takePendingSearch(): string | null {
  const q = pending;
  pending = null;
  return q;
}
