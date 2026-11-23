/**
 * Scroll position per history entry.
 *
 * Going Browse -> a title -> Back used to re-render Browse at the top. The
 * shell now remembers `scrollTop` of the content pane per history index and,
 * when a route is re-entered with Back/Forward, restores it — retrying across
 * frames because the view fills in asynchronously (bounded, so a page that
 * never grows tall enough just stops trying).
 */
const saved = new Map<number, number>();

export function rememberScroll(index: number, top: number): void {
  if (Number.isFinite(top) && top > 0) saved.set(index, Math.round(top));
  else saved.delete(index);
}

export function recalledScroll(index: number): number | null {
  return saved.get(index) ?? null;
}

/** Drop entries past `index` (a new navigation discards forward history). */
export function forgetAfter(index: number): void {
  for (const k of [...saved.keys()]) if (k > index) saved.delete(k);
}

/**
 * What to scroll to now: the saved value when the page is tall enough to
 * reach it, otherwise null (try again next frame).
 */
export function restoreTarget(savedTop: number, scrollHeight: number, clientHeight: number): number | null {
  const max = Math.max(0, scrollHeight - clientHeight);
  return max >= savedTop ? savedTop : null;
}

/** Restore `top` on `el`, retrying each frame for up to `budgetMs`. A user
 *  scroll in the meantime cancels the restore (their position wins). */
export function restoreScroll(el: HTMLElement, top: number, budgetMs = 4000): void {
  const start = performance.now();
  let userMoved = false;
  const onUser = (): void => {
    userMoved = true;
  };
  el.addEventListener('wheel', onUser, { passive: true, once: true });
  el.addEventListener('touchstart', onUser, { passive: true, once: true });
  el.addEventListener('keydown', onUser, { once: true });
  const tick = (): void => {
    if (userMoved) return;
    const t = restoreTarget(top, el.scrollHeight, el.clientHeight);
    if (t !== null) {
      el.scrollTop = t;
      return;
    }
    if (performance.now() - start < budgetMs) requestAnimationFrame(tick);
    else el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  };
  requestAnimationFrame(tick);
}
