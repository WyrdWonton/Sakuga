/**
 * the geometry behind the phone harness's D5 "siblings
 * overlap" detector.
 *
 * D5 used to compare each element's UNION bounding box. That flagged the Help
 * page's Tailscale warning — a <code> holding a long URL that wraps mid-word
 * looks like it covers the line above it, and three phone configurations
 * failed on an overlap nobody can see. The fix compares per-LINE fragments.
 *
 * These tests are the mutation control for the claim "the detector was not
 * weakened":
 *   - the old predicate is re-implemented here and shown to flag BOTH the real
 *     collision and the wrapped-inline false positive;
 *   - the new predicate flags the real collision and ignores the inline one;
 *   - thresholds are the original 30% / 25px^2, unchanged.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  OVERLAP_MIN_AREA_PX2,
  OVERLAP_MIN_FRACTION,
  lineRectsCollide,
  overlapOf,
  rectOf,
  type Rect
} from '../shared/layout-geometry.ts';

// The harness injects this function into the page as source text, so the tests
// run the INJECTED copy, not the imported binding: a free variable that only
// exists in this module compiles here and throws in the page.
const injected: typeof lineRectsCollide = new Function(
  `return (${lineRectsCollide.toString()});`
)() as typeof lineRectsCollide;

/** The other exports must not be referenced from inside the injected body. */
function freeHelperCalls(fn: Function): string[] {
  const src = fn
    .toString()
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const names = ['overlapOf', 'rectOf', 'OVERLAP_MIN_FRACTION', 'OVERLAP_MIN_AREA_PX2'];
  return names.filter((n) => new RegExp(`\\b${n}\\s*[({]`).test(src));
}

const r = (left: number, top: number, right: number, bottom: number): Rect => ({
  left,
  top,
  right,
  bottom
});

/** The an earlier version predicate, kept here only to prove what changed. */
function oldUnionBoxCollides(a: Rect, b: Rect): boolean {
  const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (ix <= 2 || iy <= 2) return false;
  const interA = ix * iy;
  const smaller = Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
  return smaller > 0 && interA > smaller * 0.3 && interA > 25;
}

// Measured in the app (a 900 px window on #/help):
//   strong "The port does not go in the HTTPS address." — one line
//   code   "https://computer-name.your-tailnet.ts.net:47800" — two fragments
const helpStrongBox = r(249, 13429, 547, 13448);
const helpCodeBox = r(249, 13429, 759, 13472);
const helpStrongFrags = [helpStrongBox];
const helpCodeFrags = [r(557, 13431, 759, 13448), r(249, 13453, 399, 13470)];

test('thresholds are the original detector values, unchanged', () => {
  assert.equal(OVERLAP_MIN_FRACTION, 0.3);
  assert.equal(OVERLAP_MIN_AREA_PX2, 25);
});

test('the wrapped Help-page pair is a false positive of the OLD predicate', () => {
  // 5662px^2 of union-box overlap, >30% of the smaller element: the old
  // detector reported a collision here, which is the bug being fixed.
  assert.ok(oldUnionBoxCollides(helpStrongBox, helpCodeBox));
  assert.ok(overlapOf(helpStrongBox, helpCodeBox).area > 5000);
});

test('the wrapped Help-page pair has no line-fragment overlap at all', () => {
  assert.equal(injected(helpStrongFrags, helpCodeFrags, OVERLAP_MIN_FRACTION, OVERLAP_MIN_AREA_PX2), null);
  for (const a of helpStrongFrags) {
    for (const b of helpCodeFrags) {
      assert.equal(overlapOf(a, b).area, 0);
    }
  }
});

test('a real collision is still flagged, by both predicates', () => {
  // The historical D5 case: a loading label painted across a button.
  const button = r(40, 100, 240, 140);
  const label = r(150, 98, 350, 138);
  assert.ok(oldUnionBoxCollides(button, label));
  const hit = injected([button], [label], OVERLAP_MIN_FRACTION, OVERLAP_MIN_AREA_PX2);
  assert.ok(hit);
  assert.ok(hit.area > 25);
  assert.ok(hit.fraction > 0.3);
});

test('same-line inline neighbours are not flagged', () => {
  // "…<strong>text.</strong> <code>url</code>…" on one line: boxes touch at the
  // baseline but their fragments do not cross.
  assert.equal(
    injected([r(0, 0, 100, 18)], [r(101, 1, 220, 17)], OVERLAP_MIN_FRACTION, OVERLAP_MIN_AREA_PX2),
    null
  );
});

test('a fragment that only grazes another stays under the thresholds', () => {
  // 2px of vertical crossing over 100px = 200px^2 of area but 200/ (100*18) is
  // 11% of the smaller fragment: reported area is above 25px^2, the fraction
  // gate is what decides. Kept as a guard so neither gate is loosened.
  const grazed = injected([r(0, 0, 100, 18)], [r(0, 16, 100, 40)], OVERLAP_MIN_FRACTION, OVERLAP_MIN_AREA_PX2);
  assert.equal(grazed, null);
  const overlapArea = overlapOf(r(0, 0, 100, 18), r(0, 16, 100, 40)).area;
  assert.ok(overlapArea > OVERLAP_MIN_AREA_PX2, 'area alone is above the floor; fraction must decide');
});

test('a heavy overlap of one fragment out of many is flagged', () => {
  const wrapped = [r(0, 0, 200, 18), r(0, 18, 200, 36), r(0, 36, 200, 54)];
  const overlay = [r(60, 20, 180, 50)];
  const hit = injected(wrapped, overlay, OVERLAP_MIN_FRACTION, OVERLAP_MIN_AREA_PX2);
  assert.ok(hit);
  assert.ok(hit.aRect.top === 18 || hit.aRect.top === 36);
});

test('rectOf reads a box from any object exposing getBoundingClientRect', () => {
  const got = rectOf({
    getBoundingClientRect: () => ({ left: 1, top: 2, right: 30, bottom: 40 })
  });
  assert.deepEqual(got, { left: 1, top: 2, right: 30, bottom: 40 });
});

test('the injected copy needs nothing from its original module scope', () => {
  // The first version of this fix called overlapOf() from inside the spliced
  // function: compiled fine, and took the whole phone detector walk down with
  // "overlapOf is not defined" on every page. Evaluating the string above (all
  // other tests use `injected`) plus this source check keeps that from
  // coming back.
  assert.deepEqual(freeHelperCalls(lineRectsCollide), []);
});
