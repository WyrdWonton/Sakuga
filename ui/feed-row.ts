/**
 * Feed row population.
 *
 * A Browse feed row shows placeholder tiles while its first page loads. The
 * placeholders belong to the row's EMPTY state only: the first page that
 * arrives replaces them, and later pages append after real cards. Before this
 * module the row appended every page after the twelve placeholders and never
 * removed them, so positions 1-12 of every row stayed "loading" for ever.
 *
 * Plain DOM, no imports, so the rule is unit-tested with a small DOM double
 * (tests/feed-row.test.ts).
 */

export const FEED_SKELETON_CLASS = 'skeleton';

/** Minimal surface used here — a real HTMLElement satisfies it. */
export interface FeedRowLike {
  replaceChildren(...nodes: unknown[]): void;
  appendChild(node: unknown): unknown;
  querySelectorAll(selector: string): ArrayLike<{ remove(): void }>;
}

/** Paint `n` placeholder tiles (the loading state of an empty row). */
export function showFeedSkeleton(row: FeedRowLike, n: number, make: () => unknown): void {
  const tiles: unknown[] = [];
  for (let i = 0; i < n; i++) tiles.push(make());
  row.replaceChildren(...tiles);
}

/**
 * Put one page of cards into the row. `first` = this is the row's first page
 * (or a refresh): it REPLACES whatever the row holds (placeholders included).
 * Otherwise the cards are appended, after removing any placeholder that is
 * somehow still present, so a placeholder can never sit in front of a card.
 */
export function applyFeedPage(row: FeedRowLike, cards: unknown[], first: boolean): void {
  if (first) {
    row.replaceChildren(...cards);
    return;
  }
  const left = row.querySelectorAll(`:scope > .${FEED_SKELETON_CLASS}`);
  for (let i = left.length - 1; i >= 0; i--) left[i].remove();
  for (const c of cards) row.appendChild(c);
}

/** Build one placeholder tile (same markup the row always used). */
export function feedSkeletonTile(): HTMLElement {
  const d = document.createElement('div');
  d.className = FEED_SKELETON_CLASS;
  d.setAttribute('aria-hidden', 'true');
  d.innerHTML = '<div class="sk-cover"></div><div class="sk-title"></div>';
  return d;
}
