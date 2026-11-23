/**
 * Cover image loading through the main-process cover cache.
 *
 * (E4): an attached cover fades in once it has decoded (`.fade-in` +
 * `.loaded`, ui/app.css) instead of popping in, and a cover that fails marks
 * its `.card-cover` as `no-cover` so the placeholder (the title's initial on a
 * paper block) shows instead of the browser's broken-image icon.
 */

/** Resolve a cover URL to its cached protocol URL (falls back to the raw URL). */
export async function cachedCoverUrl(url: string): Promise<string> {
  if (!url) return '';
  try {
    return await window.sakuga.coverUrl(url);
  } catch {
    return url; // bridge unavailable (plain browser dev page): go direct
  }
}

function markFailed(img: HTMLImageElement): void {
  img.closest('.card-cover, .cover-frame')?.classList.add('no-cover');
}

/**
 * Point an <img> at the cached copy of a cover. Safe when the element may
 * leave the DOM before the bridge round-trip completes: the src is only
 * assigned while the image is still connected.
 */
export function attachCover(img: HTMLImageElement, url: string): void {
  if (!url) {
    markFailed(img);
    return;
  }
  img.classList.add('fade-in');
  img.decoding = 'async';
  const shown = (): void => img.classList.add('loaded');
  img.addEventListener('load', shown, { once: true });
  img.addEventListener('error', () => {
    // clear the failed source so the browser's broken-image glyph never
    // shows; the sized box stays as the placeholder
    keepAsPlaceholder(img);
    markFailed(img);
  }, { once: true });
  void cachedCoverUrl(url).then((src) => {
    if (src && img.isConnected) {
      img.src = src;
      if (img.complete && img.naturalWidth > 0) shown();
    }
  });
}

/** First letter of a title for the no-cover placeholder. */
export function initialOf(title: string): string {
  const m = /[\p{L}\p{N}]/u.exec(title);
  return m ? m[0].toUpperCase() : '?';
}

/**
 * a cover that fails keeps its box (the page's layout depends on it:
 * a grid column, a card's 2:3 slot, a list row's thumbnail) and shows the
 * paper placeholder colour instead of being removed. Removing it used to
 * collapse layouts — the Details header put its whole text column into the
 * cover's slot, a Continue-watching card dropped its title under it.
 */
const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export function keepAsPlaceholder(img: HTMLImageElement): void {
  if (img.classList.contains('cover-missing')) return;
  img.classList.add('cover-missing', 'loaded');
  img.removeAttribute('srcset');
  // an <img> left without a source can still be painted
  // with the browser's broken-image glyph; a 1x1 transparent image is a
  // valid picture, so the box shows only its placeholder background.
  img.src = TRANSPARENT_PIXEL;
}
