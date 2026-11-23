/**
 * The phone harness's card, filter and save-bar layout checks.
 *
 * The harness injects these checks into the page as source text, so this file
 * runs the INJECTED copy — the same rule as tests/layout-geometry.test.ts
 * after a free variable that exists only in core/mobile-test.ts
 * compiles there and throws in the page.
 *
 * Two things are proven here:
 *   1. every predicate catches the state it was written for. The inputs are
 *      the measured defect — a bookshelf button holding 73px of
 * label in a 21px box, chips 40px apart, a Save button
 * 5 083px above the scrollport, a 22px Remove button sitting
 * 1px outside a 150px card. A check that measures nothing looks
 * exactly like a clean run;
 *   2. the predicates do NOT flag the fixed layouts, using the post-fix
 *      measurements from the same pages. So the checks cannot be quietly
 *      turned into something that always passes.
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as path from 'node:path';

const SRC_PATH = path.join(__dirname, '..', 'core', 'mobile-test.ts');
const SRC = readFileSync(SRC_PATH, 'utf8');

// ---------------------------------------------------------------- extraction

function slice(src: string, begin: string, end: string, what: string): string {
  const b = src.indexOf(begin);
  assert.ok(b >= 0, `${SRC_PATH}: ${what} marker ${JSON.stringify(begin)} not found`);
  const e = src.indexOf(end, b + begin.length);
  assert.ok(e >= 0, `${SRC_PATH}: ${what} never ends`);
  return src.slice(b + begin.length, e);
}

const MATH = slice(SRC, '// CARDS_MATH-BEGIN', '// CARDS_MATH-END', 'CARDS_MATH');

const checksStart = SRC.indexOf('const CARDS_CHECKS = `');
assert.ok(checksStart >= 0, 'const CARDS_CHECKS = ... not found');
const checksBodyStart = checksStart + 'const CARDS_CHECKS = `'.length;
const checksBodyEnd = SRC.indexOf('})()`;', checksBodyStart);
assert.ok(checksBodyEnd > checksBodyStart, 'the CARDS_CHECKS literal never ends');
const CHECKS = SRC.slice(checksBodyStart, checksBodyEnd + '})()'.length);

// The runner that injects the script (used to prove the page id is passed in
// and that unknown pages are refused, rather than silently measuring nothing).
const RUN = slice(SRC, 'async function runCardsChecks(', '/** In-page layout probe', 'runCardsChecks');

// The math is interpolated into the page script (not re-implemented), so one
// set of thresholds governs both the page and this file.
test('the page script splices in the same math this file tests', () => {
  assert.match(SRC, /const CARDS_CHECKS = `\(async \(\) => \{\s*\$\{CARDS_MATH\}/);
});

test('the injected script is syntactically valid as page source', () => {
  // Compile only: running it needs a DOM. If this throws, the harness would
  // report "cards checks crashed" in a real window.
  const withMath = CHECKS.replace('${CARDS_MATH}', MATH);
  assert.ok(withMath.includes('cardsCanaries'), 'the spliced copy lost the canary list');
  new Function('return ' + withMath);
});

// The predicates, as the page sees them.
type Predicates = {
  sameLine: (a: R, b: R) => boolean;
  hGap: (a: R, b: R) => number;
  clippedText: (scrollW: number, clientW: number) => boolean;
  squeezed: (w: number) => boolean;
  outsideBox: (r: R, box: R) => boolean;
  insidePort: (r: R, port: R) => boolean;
  cardsCanaries: () => string[];
};
interface R {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const math = new Function(
  MATH + '; return { sameLine, hGap, clippedText, squeezed, outsideBox, insidePort, cardsCanaries };'
)() as Predicates;

const r = (left: number, top: number, right: number, bottom: number): R => ({ left, top, right, bottom });

// ---------------------------------------------------------------- canaries

test('every canary fires: no predicate misses its own defect', () => {
  assert.deepEqual(math.cardsCanaries(), []);
});

// ----------------------------------------------------------------

// Measured pre-fix: the bookshelf action's label
// box was 21px wide at grid/Small, 73px at Medium, 166px at Large, and the
// label needed 87px. Post-fix the same control is a 34px icon button holding
// a count badge, and the title/genre lines wrap instead of clipping.
test('clippedText: cut label is caught, the fixed control is not', () => {
  assert.equal(math.clippedText(87, 21), true, 'grid/Small: 87px of label in a 21px box');
  assert.equal(math.clippedText(87, 73), true, 'grid/Medium: 87px of label in a 73px box');
  assert.equal(math.clippedText(87, 166), false, 'grid/Large already had room, and must not be flagged');
  assert.equal(math.clippedText(34, 34), false, 'the fixed icon button fits its content exactly');
  assert.equal(math.clippedText(35, 34), true, '1px of cut text: D3 counts it, so does this');
});

// Measured pre-fix: the Remove button was 22px wide at grid/Small,
// the bookshelf button was 21px. Post-fix every card control is 34px.
test('squeezed: a control shrunk below its designed size is caught', () => {
  assert.equal(math.squeezed(21), true, 'the label button');
  assert.equal(math.squeezed(22), true, 'the Remove button');
  assert.equal(math.squeezed(25), true, '25px is still too small to hit');
  assert.equal(math.squeezed(26), false, 'the threshold is 26, and 26 is not flagged');
  assert.equal(math.squeezed(34), false, 'the designed card control is 34px');
});

// ----------------------------------------------------------------

// Pre-fix at 1600x900 grid/Small: card border box 256..406, the Remove
// button's rect ended at 407 - 1px of a 22px control, under overflow:hidden.
test('outsideBox: a control painted past the card that clips it is caught', () => {
  const card = r(256, 0, 406, 400);
  assert.equal(math.outsideBox(r(256, 300, 407, 334), card), true, '1px past the card border');
  assert.equal(math.outsideBox(r(256, 380, 390, 401), card), true, '1px past the card bottom');
  assert.equal(math.outsideBox(r(255, 300, 389, 334), card), true, '1px left of the card border');
  assert.equal(math.outsideBox(r(256.4, 300, 390, 334), card), false, '0.4px of layout rounding is not a defect');
  assert.equal(math.outsideBox(r(256, 300, 405, 334), card), false, 'inside the card must stay quiet');
  // Post-fix the wrapped row keeps every control inside: worst case measured
  // at 1600x900 grid/Small was a right edge of 383 in a card ending at 406.
  assert.equal(math.outsideBox(r(349, 300, 383, 334), card), false);
});

// ----------------------------------------------------------------

// Pre-fix: "Dropped" ended the status row and "Favorites" began a row of its
// own, 39-40px lower, with the two groups 403px apart horizontally.
test('sameLine: two rows of chips are not read as one band', () => {
  const dropped = r(16, 120, 78, 150);
  const favorites = r(88, 160, 160, 190);
  assert.equal(math.sameLine(dropped, favorites), false, 'the pair, 40px apart');
  assert.equal(math.hGap(dropped, favorites), 10);
  // Post-fix at 1920x1080 the whole band is one line: last status chip and
  // first tag chip share a line with a 1px divider between them.
  const lastStatus = r(384, 120, 446, 150);
  const firstTag = r(457, 120, 520, 150);
  assert.equal(math.sameLine(lastStatus, firstTag), true, 'the fixed band');
  assert.ok(math.hGap(lastStatus, firstTag) <= 26, 'divider band 10 + 1 + 10 = 21px');
  // A band that wraps must stack by chip height + row gap (30 + 12), and the
  // check must see that as two lines.
  const wrappedTo = r(16, 162, 80, 192);
  assert.equal(math.sameLine(dropped, wrappedTo), false, 'a wrapped line is a second line');
});

// ----------------------------------------------------------------

// Pre-fix at 1920x1080, scrolled to the bottom: the Save button's rect sat at
// y -5083..-5043 while the scrollport was 56..1024.
test('insidePort: the position is caught, a reachable bar is not', () => {
  const port = r(0, 56, 1920, 1024);
  assert.equal(math.insidePort(r(120, -5083, 240, -5043), port), false, 'the state must fail');
  // Phone, fixed above the tab bar at 390x844: bar 743..804, button inside it.
  const phonePort = r(0, 0, 390, 844);
  assert.equal(math.insidePort(r(219, 753, 359, 797), phonePort), true, 'the fixed save bar');
  assert.equal(math.insidePort(r(219, 845, 359, 889), phonePort), false, '1px below the fold is off screen');
  assert.equal(math.insidePort(r(219, -44, 359, 0), phonePort), false, '1px above the fold is off screen');
});

// ---------------------------------------------------------------- hygiene

/**
 * Names defined at module scope in core/mobile-test.ts. The page script may
 * not use any of them: it is injected into the page's main world, where none
 * of this module exists (the D5 helper had to be made self-contained
 * for exactly this reason). A name the script declares itself is allowed.
 */
function moduleScopeNames(src: string): string[] {
  const names = new Set<string>();
  const re = /^(?:export )?(?:async )?(?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) names.add(m[1]);
  return [...names];
}

function declaredInside(body: string, name: string): boolean {
  return new RegExp(`(?:const|let|var)\\s+${name}\\b|(?:function)\\s+${name}\\s*\\(`).test(body);
}

const SPACED = CHECKS.replace('${CARDS_MATH}', MATH);
const codeOnly = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('the injected checks are self-contained', () => {
  const offenders: string[] = [];
  for (const name of moduleScopeNames(SRC)) {
    if (name === 'CARDS_MATH' || name === 'CARDS_CHECKS') continue;
    if (declaredInside(SPACED, name)) continue;
    if (new RegExp(`\\b${name}\\b`).test(codeOnly(SPACED))) offenders.push(name);
  }
  assert.deepEqual(offenders, [], 'the page script reaches for module-scope names');
});

test('the math stays DOM-free', () => {
  for (const forbidden of ['document', 'window', 'getComputedStyle', 'querySelector', 'getElementById']) {
    assert.ok(!new RegExp(`\\b${forbidden}\\b`).test(codeOnly(MATH)), `CARDS_MATH touches ${forbidden}`);
  }
});

test('the checks are gated to the page they cover', () => {
  assert.ok(CHECKS.includes("'@@CARDS_PAGE@@'"), 'the page id is a placeholder the runner fills in');
  assert.ok(
    RUN.includes('CARDS_CHECKS.replace("\'@@CARDS_PAGE@@\'", JSON.stringify(pageId))'),
    'the runner substitutes the page id it was called with',
  );
  assert.ok(/if \(page === 'library'\) \{/.test(CHECKS), 'the card checks run on Library only');
  assert.ok(/if \(page === 'settings'\) \{/.test(CHECKS), 'the save-bar checks run on Settings only');
  assert.ok(
    RUN.includes("if (pageId !== 'library' && pageId !== 'settings') return"),
    'the runner refuses pages it has not been taught',
  );
});

test('the checks run on the pages they cover, and only there', () => {
  assert.match(SRC, /if \(pageId !== 'library' && pageId !== 'settings'\) return \{ failures: \[\], measured: -1 \}/);
  // both walk passes call it, so a defect that only appears after a tab
  // switch is still caught
  assert.equal((SRC.match(/runCardsChecks\(wc, /g) || []).length, 2);
  // and the number measured is surfaced, so "the check ran" is data, not faith
  assert.match(SRC, /cardsChecks: cards\.measured >= 0 \? cards\.measured : undefined/);
});

test('the strict harness fails on cards failures', () => {
  assert.match(SRC, /failures\.push\(\.\.\.detectorFailures, \.\.\.cards\.failures\)/);
});
