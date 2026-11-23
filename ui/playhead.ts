/**
 * The timeline playhead: a thin keyframe-red marker that
 * slides to the active item of a navigation strip — the desktop top-bar nav
 * and the phone tab bar both use it.
 *
 * Cheap by construction: the marker is one absolutely positioned element
 * moved with `transform` (composited, no layout), positioned from the active
 * item's offsetLeft/offsetWidth. It is re-placed when the active item
 * changes, on resize (one rAF-throttled listener per strip) and once the
 * bundled fonts have loaded (labels change width when the font swaps in).
 */
import { perFrame } from './lifecycle';

export function placePlayhead(strip: HTMLElement): void {
  const marker = strip.querySelector<HTMLElement>(':scope > .tl-playhead');
  const active = strip.querySelector<HTMLElement>(':scope > .active');
  if (!marker) return;
  if (!active || active.offsetWidth === 0) {
    strip.classList.remove('has-playhead');
    return;
  }
  strip.style.setProperty('--ph-x', `${active.offsetLeft}px`);
  strip.style.setProperty('--ph-w', `${active.offsetWidth}px`);
  // the first placement does not animate in from x=0
  if (!strip.classList.contains('has-playhead')) {
    strip.classList.add('ph-instant');
    strip.classList.add('has-playhead');
    requestAnimationFrame(() => requestAnimationFrame(() => strip.classList.remove('ph-instant')));
  }
}

/** Keep a strip's playhead placed across resizes and the font swap. */
export function trackPlayhead(strip: HTMLElement): () => void {
  const place = perFrame(() => placePlayhead(strip));
  window.addEventListener('resize', place);
  void document.fonts?.ready.then(place);
  // a label can change width after the first placement (the bundled font
  // swapping in, a narrow window showing only the active page's name): any
  // item resizing re-places the marker
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(place);
    const watch = (): void => {
      ro.disconnect();
      for (const el of strip.children) if (!el.classList.contains('tl-playhead')) ro.observe(el);
    };
    watch();
    new MutationObserver(watch).observe(strip, { childList: true });
  }
  place();
  return place;
}
