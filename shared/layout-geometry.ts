/**
 * Pure rectangle math behind the phone harness's "siblings overlap" detector
 * (D5). Kept here, out of the injected page script, so it can be unit-tested
 * and so the harness cannot silently drift: the harness splices
 * `lineRectsCollide.toString()` into the page code.
 *
 * Why per-LINE rects: D5 originally compared the union
 * bounding box of two sibling elements. For an inline element that wraps — a
 * <code> holding a long URL, a <strong> spanning two lines — the union box
 * covers every line the element touches, so two elements that merely sit next
 * to each other on consecutive lines report a large "overlap" that a reader
 * never sees. The Help page hit exactly this with the README warning
 * "...`https://<name>.ts.net:47800` cannot work...": the code fragment broke
 * mid-URL onto the next line and D5 flagged a phantom collision.
 *
 * Comparing per-line fragments fixes that without loosening anything: two
 * things that really do paint over each other still collide inside one line
 * fragment, and the thresholds (30% of the smaller fragment, 25 px^2) are
 * unchanged from the original detector.
 *
 * This module has no DOM dependency: the caller turns elements into rects.
 */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Overlap thresholds, unchanged since. */
export const OVERLAP_MIN_FRACTION = 0.3;
export const OVERLAP_MIN_AREA_PX2 = 25;

export function rectOf(el: { getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } }): Rect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

export function overlapOf(a: Rect, b: Rect): { width: number; height: number; area: number } {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return { width, height, area: width > 0 && height > 0 ? width * height : 0 };
}

/**
 * The worst collision between two elements, given their line fragments.
 * Returns null when nothing crosses the thresholds.
 *
 * IMPORTANT: `core/mobile-test.ts` injects this function into the page by
 * splicing `lineRectsCollide.toString()` into the detector script, so it must
 * stay SELF-CONTAINED — no calls to other module helpers, no imports, no
 * closures. A free variable compiles fine and fails at runtime in the page
 * ("overlapOf is not defined", which took the whole detector walk down on its
 * first run). `tests/layout-geometry.test.ts` guards this twice: it evaluates
 * the stringified copy and runs the fixtures through it, and it rejects source
 * that mentions another exported helper by name.
 */
export function lineRectsCollide(
  a: Rect[],
  b: Rect[],
  minFraction: number,
  minArea: number
): { area: number; fraction: number; aRect: Rect; bRect: Rect } | null {
  let worst: { area: number; fraction: number; aRect: Rect; bRect: Rect } | null = null;
  for (const ra of a) {
    for (const rb of b) {
      const width = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const height = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (width <= 2 || height <= 2) continue;
      const area = width * height;
      if (area <= minArea) continue;
      const areaA = Math.max(0, (ra.right - ra.left) * (ra.bottom - ra.top));
      const areaB = Math.max(0, (rb.right - rb.left) * (rb.bottom - rb.top));
      const smaller = Math.min(areaA, areaB);
      if (smaller <= 0) continue;
      const fraction = area / smaller;
      if (fraction <= minFraction) continue;
      if (!worst || area > worst.area) worst = { area, fraction, aRect: ra, bRect: rb };
    }
  }
  return worst;
}
