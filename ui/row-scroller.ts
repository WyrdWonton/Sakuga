/**
 * Horizontal strip controls: previous/next buttons for a row
 * of covers, page-by-page smooth scrolling, the end-of-row state that drops
 * the edge fade, and arrow-key focus movement between cards.
 *
 * Listeners live on the row/buttons themselves (they go away with the DOM)
 * plus one scoped resize hook, so nothing outlives the view.
 */
import { perFrame, viewScope } from './lifecycle';

const CHEVRON = (d: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"></path></svg>`;

function reduceMotion(): boolean {
  return (
    document.documentElement.classList.contains('reduce-motion') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Add ‹ › buttons to `actions` (prepended) that page through `row`. */
export function attachRowArrows(actions: HTMLElement, row: HTMLElement, label: string): void {
  const prev = document.createElement('button');
  prev.type = 'button';
  prev.className = 'row-arrow';
  prev.setAttribute('aria-label', `Scroll ${label} back`);
  prev.innerHTML = CHEVRON('m15 18-6-6 6-6');
  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'row-arrow';
  next.setAttribute('aria-label', `Scroll ${label} forward`);
  next.innerHTML = CHEVRON('m9 18 6-6-6-6');
  actions.prepend(prev, next);

  const page = (dir: -1 | 1): void => {
    row.scrollBy({ left: dir * Math.max(200, row.clientWidth * 0.85), behavior: reduceMotion() ? 'auto' : 'smooth' });
  };
  prev.addEventListener('click', () => page(-1));
  next.addEventListener('click', () => page(1));

  const sync = perFrame(() => {
    const max = row.scrollWidth - row.clientWidth;
    const atStart = row.scrollLeft <= 2;
    const atEnd = max <= 2 || row.scrollLeft >= max - 2;
    prev.disabled = atStart;
    next.disabled = atEnd;
    row.classList.toggle('at-end', atEnd);
    const scrollable = max > 2;
    prev.hidden = !scrollable && atStart;
    next.hidden = !scrollable && atStart;
  });
  row.addEventListener('scroll', sync, { passive: true });
  new MutationObserver(sync).observe(row, { childList: true });
  viewScope().on(window, 'resize', sync);
  sync();

  // arrow keys move focus card to card inside the strip
  row.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const cards = [...row.querySelectorAll<HTMLElement>(':scope > [tabindex]')];
    const i = cards.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to = cards[i + (e.key === 'ArrowRight' ? 1 : -1)];
    if (to) {
      e.preventDefault();
      to.focus();
      to.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
  });
}
