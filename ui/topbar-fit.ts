/**
 * The version number in the top bar steps aside only when the bar is short of
 * room.
 *
 * It used to be hidden by a fixed `max-width: 1440px` rule. Windows' default
 * 125 % scaling makes a 1920 px screen 1536 CSS px wide when maximized, so any
 * smaller window fell under 1440 and lost the version however much room the
 * bar had (seen on Windows: any window that was not maximized).
 * Now the bar is measured with the version shown: it stays when nothing
 * overflows and the search box keeps its full width.
 */

export interface BarMeasure {
  /** the bar's scrollWidth and clientWidth with the version shown */
  barScroll: number;
  barClient: number;
  /** the search box's laid-out width and its flex-basis (px) */
  searchWidth: number;
  searchBasis: number;
  /** the page timeline's scrollWidth and clientWidth (it can shrink inside the bar) */
  navScroll?: number;
  navClient?: number;
}

/** True when the version fits: no overflow and the search box is not squeezed. */
export function fitsVersion(m: BarMeasure): boolean {
  if (!(m.barClient > 0)) return true; // not laid out yet: nothing to decide
  if (m.barScroll > m.barClient + 1) return false;
  if (m.navClient !== undefined && m.navScroll !== undefined && m.navScroll > m.navClient + 1) return false;
  if (m.searchBasis > 0 && m.searchWidth < m.searchBasis - 1) return false;
  return true;
}

/** Keep `.meta-hidden` on the bar in step with the room it has. */
export function installTopbarFit(bar: HTMLElement): () => void {
  const fit = (): void => {
    bar.classList.remove('meta-hidden');
    const search = bar.querySelector<HTMLElement>('.quick-search');
    const nav = bar.querySelector<HTMLElement>('.tl-nav');
    const basis = search ? parseFloat(getComputedStyle(search).flexBasis) : 0;
    const ok = fitsVersion({
      barScroll: bar.scrollWidth,
      barClient: bar.clientWidth,
      searchWidth: search ? search.getBoundingClientRect().width : 0,
      searchBasis: Number.isFinite(basis) ? basis : 0,
      navScroll: nav?.scrollWidth,
      navClient: nav?.clientWidth
    });
    bar.classList.toggle('meta-hidden', !ok);
  };
  let frame = 0;
  const later = (): void => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  };
  const ro = new ResizeObserver(later);
  ro.observe(bar);
  // the version text, the page title and the mode switch arrive after boot
  const mo = new MutationObserver(later);
  mo.observe(bar, { childList: true, subtree: true, characterData: true });
  later();
  return () => {
    ro.disconnect();
    mo.disconnect();
    cancelAnimationFrame(frame);
  };
}
