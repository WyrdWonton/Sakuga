/**
 * The strict walk's Search-section checks (tests/cards-phone-
 * checks.test.ts is the model this file follows).
 *
 * The walk injects the section's checks into the page as SOURCE TEXT, so this
 * file runs the injected copy rather than a re-typed twin: a helper that
 * exists only in core/mobile-test.ts compiles there and throws in the page.
 *
 *   1. every predicate catches the state it was written for. The inputs are
 *      measurements a real window showed: a bar 40px lower than it was (the
 *      desktop's seat reaching a phone's sticky bar), a bar 40px to the right
 *      (the bar painted into the sidebar), a bar below the viewport (a phone
 *      whose bar scrolled away), a cover taller than the card's own ratio, a
 *      cover too small to be a card;
 *   2. the predicates do NOT flag the states the app is allowed to be in — a
 *      bar that stayed put across the section's round trip, a bar in view, a
 *      card cover on the card's ratio. A check that measures nothing looks
 *      exactly like a clean run, which is why this file also asserts the
 *      runner reports what it measured, and refuses other pages.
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

const MATH = slice(SRC, '// SEARCHBAR_MATH-BEGIN', '// SEARCHBAR_MATH-END', 'SEARCHBAR_MATH');

const checksStart = SRC.indexOf('const SEARCHBAR_CHECKS = `');
assert.ok(checksStart >= 0, 'const SEARCHBAR_CHECKS = ... not found');
const checksBodyStart = checksStart + 'const SEARCHBAR_CHECKS = `'.length;
const checksBodyEnd = SRC.indexOf('`;', checksBodyStart);
assert.ok(checksBodyEnd > checksBodyStart, 'the SEARCHBAR_CHECKS literal never ends');
const CHECKS = SRC.slice(checksBodyStart, checksBodyEnd);

const SOURCE_CHECKS_START = SRC.indexOf('const SEARCHBAR_SOURCE_CHECKS = `');
assert.ok(SOURCE_CHECKS_START >= 0, 'const SEARCHBAR_SOURCE_CHECKS = ... not found');
const sourceBodyStart = SOURCE_CHECKS_START + 'const SEARCHBAR_SOURCE_CHECKS = `'.length;
const sourceBodyEnd = SRC.indexOf('`;', sourceBodyStart + 1);
assert.ok(sourceBodyEnd > sourceBodyStart, 'the SEARCHBAR_SOURCE_CHECKS literal never ends');
const SOURCE_CHECKS = SRC.slice(sourceBodyStart, sourceBodyEnd);

const EXPORT_CHECKS_START = SRC.indexOf('const SEARCHBAR_EXPORT_CHECKS = `');
assert.ok(EXPORT_CHECKS_START >= 0, 'const SEARCHBAR_EXPORT_CHECKS = ... not found');
const exportBodyStart = EXPORT_CHECKS_START + 'const SEARCHBAR_EXPORT_CHECKS = `'.length;
const exportBodyEnd = SRC.indexOf('`;', exportBodyStart + 1);
assert.ok(exportBodyEnd > exportBodyStart, 'the SEARCHBAR_EXPORT_CHECKS literal never ends');
const EXPORT_CHECKS = SRC.slice(exportBodyStart, exportBodyEnd);

const LIBRARY_CHECKS_START = SRC.indexOf('const SEARCHBAR_LIBRARY_CHECKS = `');
assert.ok(LIBRARY_CHECKS_START >= 0, 'const SEARCHBAR_LIBRARY_CHECKS = ... not found');
const libBodyStart = LIBRARY_CHECKS_START + 'const SEARCHBAR_LIBRARY_CHECKS = `'.length;
const libBodyEnd = SRC.indexOf('`;', libBodyStart + 1);
assert.ok(libBodyEnd > libBodyStart, 'the SEARCHBAR_LIBRARY_CHECKS literal never ends');
const LIBRARY_CHECKS = SRC.slice(libBodyStart, libBodyEnd);

// The library page's script runs before the Export page's in the selection,
// so the file reads them in the order the walk reaches them.
assert.ok(
  LIBRARY_CHECKS_START < EXPORT_CHECKS_START,
  'the library script sits after the Export script in the file'
);

const RUN = slice(SRC, 'async function runSearchbarChecks(', '/** In-page layout probe', 'runSearchbarChecks');

// The math is interpolated into the page script rather than re-typed, so one
// set of thresholds governs the page and this file.
test('the page script splices in the same math this file tests', () => {
  assert.ok(
    SRC.includes('const SEARCHBAR_CHECKS = `(async () => {\n  ${SEARCHBAR_MATH}'),
    'SEARCHBAR_CHECKS does not splice SEARCHBAR_MATH in first'
  );
});

// ---------------------------------------------------------------- the math

// Compile-only: the checks need a DOM, and the walk reports a crash as a
// failure rather than a pass, which is exactly what a syntax error looks like
// to a reader of the report. Both an earlier version page scripts are checked here: the
// section's and the source controls'.
test('the injected scripts are syntactically valid as page source', () => {
  void new Function(`return (${CHECKS.replace('${SEARCHBAR_MATH}', MATH)});`);
  void new Function(`return (${SOURCE_CHECKS.replace('${SEARCHBAR_MATH}', MATH)});`);
 // the Export page's script joins the same compile-only
  // check. A page script that does not parse reads as a clean pass to a
  // reader of the walk report, so it is caught here instead.
  void new Function(`return (${EXPORT_CHECKS.replace('${SEARCHBAR_MATH}', MATH)});`);
 // the phone library page's script joins the same compile-only
  // check - a page script that does not parse reads as a clean pass in the
  // walk report, so it is caught here instead.
  void new Function(`return (${LIBRARY_CHECKS.replace('${SEARCHBAR_MATH}', MATH)});`);
});

test('the library-page script splices in the same math this file tests', () => {
  assert.ok(
    SRC.includes('const SEARCHBAR_LIBRARY_CHECKS = `(async () => {\n  ${SEARCHBAR_MATH}'),
    'SEARCHBAR_LIBRARY_CHECKS does not splice SEARCHBAR_MATH in first'
  );
});

test('the Export-page script splices in the same math this file tests', () => {
  assert.ok(
    SRC.includes('const SEARCHBAR_EXPORT_CHECKS = `(async () => {\n  ${SEARCHBAR_MATH}'),
    'SEARCHBAR_EXPORT_CHECKS does not splice SEARCHBAR_MATH in first'
  );
});

test('the source-control script splices in the same math this file tests', () => {
  assert.ok(
    SRC.includes('const SEARCHBAR_SOURCE_CHECKS = `(async () => {\n  ${SEARCHBAR_MATH}'),
    'SEARCHBAR_SOURCE_CHECKS does not splice SEARCHBAR_MATH in first'
  );
});

/** The spliced helpers, evaluated once so this file exercises the same text
 * the walk injects. */
const HELPERS = new Function(
  MATH +
  '\n return { samePlace, insidePort, hInside, ratioOf, coverOk, tapOk, textClipped, searchbarCanaries };'
)();

const R = (top: number, left: number, w = 40, h = 40) => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
  w,
  h
});
const PORT = { top: 0, left: 0, right: 390, bottom: 844 };

test("samePlace catches the states a desktop's seat would put a phone in", () => {
  // A bar 40px lower: the phone's sticky bar jumped to the Feed's seat — the
  // exact state ui/views/browse.ts avoids by writing no seat while the phone
  // layout is active.
  assert.ok(HELPERS.samePlace(R(56, 8), R(96, 8)) === false);
  // A bar 40px to the right: the bar painted inside the sidebar.
  assert.ok(HELPERS.samePlace(R(56, 8), R(56, 48)) === false);
  // The state the app is in: the bar did not move over the section's trip.
  assert.ok(HELPERS.samePlace(R(56, 8), R(56, 8)) === true);
});

test("insidePort catches a phone's bar that left the window", () => {
  assert.ok(HELPERS.insidePort(R(1200, 8), PORT) === false);
  assert.ok(HELPERS.insidePort(R(56, 8), PORT) === true);
  // A bar scrolled out to the left (the section's grid scrolling sideways is
  // the other half of the same rule; the walk's own D2 detector counts that).
  assert.ok(HELPERS.insidePort(R(56, -60), PORT) === false);
});

test("hInside keeps a control inside the column of a page that scrolls", () => {
  // A row wider than the column: the page painted over the sidebar.
  assert.ok(HELPERS.hInside({ left: 300, right: 520 }, { left: 8, right: 390 }) === false);
  // A row scrolled below the window is inside the column sideways - the page
  // scrolls by design, so this is the rule a phone gets.
  assert.ok(HELPERS.hInside({ left: 8, right: 388 }, { left: 8, right: 390 }) === true);
  assert.ok(HELPERS.hInside({ left: 8, right: 391 }, { left: 8, right: 390 }) === false);
});

test("coverOk catches a card whose cover breaks the card ratio", () => {
  // The card's own rule (ui/app.css: .card-cover { aspect-ratio: 2 / 3 }) is
  // what the Search grid must not break. The tolerance is on the RATIO (0.01),
  // which at a 100px cover is ~1.5px and at the measured 177px card is ~2.6px
  // — a taller cover is what a stretched cover really looks like.
  assert.ok(HELPERS.coverOk({ w: 100, h: 175 }) === false);
  assert.ok(HELPERS.coverOk({ w: 100, h: 160 }) === false);
  assert.ok(HELPERS.coverOk({ w: 40, h: 27 }) === false);
  assert.ok(HELPERS.coverOk({ w: 100, h: 150 }) === true);
  assert.ok(HELPERS.coverOk({ w: 177, h: 266 }) === true); // measured at 1024x768
  assert.ok(HELPERS.coverOk({ w: 180, h: 270 }) === true); // measured in the Show more grid
  assert.ok(HELPERS.ratioOf({ w: 100, h: 0 }) < 0);
});

test('the math carries its own canaries', () => {
  assert.deepStrictEqual(
    HELPERS.searchbarCanaries(),
    [],
    'the canaries must report nothing when the helpers are intact'
  );
});

// ---------------------------------------------------------------- the runner

test('the runner measures the pages that have these controls and refuses the others', () => {
  // replaced the one-page rule with a per-page script: the
  // Search section's checks belong to Browse, the source controls' to the
  // Extensions page, and every other page stays unmeasured.
  assert.ok(RUN.includes("pageId === 'browse'"));
  assert.ok(RUN.includes('SEARCHBAR_CHECKS'));
  assert.ok(RUN.includes("pageId === 'extensions'"));
  assert.ok(RUN.includes('SEARCHBAR_SOURCE_CHECKS'));
  // the Export page joined the same per-page rule, keyed by
  // its NEW id and by the OLD address the walk still opens (#/mal is a
  // contract: an address that moved still names the page that owns it).
  assert.ok(RUN.includes("pageId === 'export' || pageId === 'mal'"));
  assert.ok(RUN.includes('SEARCHBAR_EXPORT_CHECKS'));
  // the phone library page is measured by its own script -
  // the phone's card owns the action sheet, so this is the page where the
  // entry the request asks for has to be found.
  assert.ok(RUN.includes("pageId === 'library'"));
  assert.ok(RUN.includes('SEARCHBAR_LIBRARY_CHECKS'));
  assert.ok(RUN.includes('if (!script) return { failures: [], measured: -1 };'));
  assert.ok(RUN.includes('searchbar checks returned nothing'));
  // The measured count is the sum of whatever the in-page script reported,
  // under any section name it used: the library script counts l1..l4, and a
  // check that stopped running still reports 0 and reads as 0 in the walk.
  assert.ok(RUN.includes('for (const key of Object.keys(c)) measured += Number(c[key] || 0)'));
  assert.ok(!RUN.includes('(c.s1 || 0) + (c.s2 || 0) + (c.s3 || 0)'), 'the measured sum still names only the Export script sections');
});

test('the library script names the states it measures, and refuses the degenerate run', () => {
  assert.ok(
    LIBRARY_CHECKS.includes('no phone library rows here, nothing was measured'),
    'an empty page would read as a clean pass'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('no started row was reached'),
    'the control inside the table (a title that was started keeps resuming) is not asserted'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('no not-started row was reached'),
    'the capability the request asks for is never required'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('the play control answered nothing'),
    'the reported defect (a press that changes nothing) is not what is asserted'
  );
  assert.ok(
    LIBRARY_CHECKS.includes("t === 'Continue' || t === 'Start from an episode'"),
    'the sheet entry the request asks for is not named as the requirement'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('the sheet entry answered nothing'),
    'the sheet entry is measured for its name but not for its answer'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('under the tap floor'),
    'the phone half of the request (a tap that can be pressed) is not required'
  );
  assert.ok(
    LIBRARY_CHECKS.includes('window.sakuga.listLibrary'),
    'started is guessed from what the row draws instead of read from the ledger the decision reads'
  );
  assert.ok(
    LIBRARY_CHECKS.includes("location.hash = '#/library';"),
    'the script does not leave its page alone'
  );
});

test("the strict walk runs the section checks and fails on their findings", () => {
  assert.ok(SRC.includes('const searchbar = await runSearchbarChecks(wc, page.id);'));
  assert.ok(SRC.includes('failures.push(...searchbar.failures);'));
  assert.ok(SRC.includes('searchbarChecks: searchbar.measured >= 0 ? searchbar.measured : undefined'));
});

test("the walk reports what the section measured", () => {
  const RUN_MOBILE = readFileSync(path.join(__dirname, '..', 'scripts', 'run-mobile.mjs'), 'utf8');
  assert.ok(RUN_MOBILE.includes('searchbar measured='));
});

// The phone's instant fallback and the wiring the phone's path depends on are
// asserted here: the walk's phone walk engages the section once per window
// (network), and a second engagement would be the same answer again — the
// path a phone takes is `focusBrowseSearch` focusing this input, and the page
// listening for that focus, which is source-level wiring this file can pin.
test("the phone checks assert the section has no motion to skip", () => {
  assert.ok(CHECKS.includes('getComputedStyle(row).transitionDuration'));
});

test("the phone's path to the section is wired at both ends", () => {
  const MOBILE_UI = readFileSync(
    path.join(__dirname, '..', 'ui', 'mobile-ui.ts'),
    'utf8'
  );
  const BROWSE = readFileSync(path.join(__dirname, '..', 'ui', 'views', 'browse.ts'), 'utf8');
  assert.ok(
    MOBILE_UI.includes('export function focusBrowseSearch(): void'),
    'the phone entry point is gone'
  );
  assert.ok(MOBILE_UI.includes("document.getElementById('browse-input')"));
  assert.ok(MOBILE_UI.includes('input.focus();'));
  assert.ok(
    BROWSE.includes("input.addEventListener('focus',"),
    'the page does not listen for the focus a phone performs'
  );
  assert.ok(
    BROWSE.includes('setSection(true);'),
    'the page focus handler does not open the section'
  );
});

test("the section checks name the three states they measure", () => {
  for (const needle of ['searchbar s1', 'searchbar s2', 'searchbar s3']) {
    assert.ok(CHECKS.includes(needle), `${CHECKS}: the state ${needle} is not measured`);
  }
  assert.ok(CHECKS.includes('const engaged = await wait('));
  assert.ok(CHECKS.includes("new KeyboardEvent('keydown', { key: 'Escape'"));
});

// ----------------------------------------------------------------
// The source controls, on the page that owns them now. The inputs are the
// measurements a real window showed before the fix (ui/mobile.css raises the
// priority buttons and the sub/dub radios to the phone's tap minimum), which
// is why those controls had never been flagged: the phone's Settings page kept
// that block detached.

test('tapOk catches a control under the phone tap minimum', () => {
  // Measured pre-fix at 360x740: the reorder buttons painted 24x24 and the
  // sub/dub radios 13x13.
  assert.ok(HELPERS.tapOk({ w: 24, h: 24 }, 40) === false);
  assert.ok(HELPERS.tapOk({ w: 13, h: 13 }, 40) === false);
  // the rule measures the SMALLER side: a wide, short row is not tappable
  assert.ok(HELPERS.tapOk({ w: 300, h: 24 }, 40) === false);
  assert.ok(HELPERS.tapOk({ w: 40, h: 40 }, 40) === true);
  assert.ok(HELPERS.tapOk({ w: 44, h: 300 }, 40) === true);
});

test('textClipped catches text a control hides without saying so', () => {
  assert.ok(HELPERS.textClipped({ sw: 300, cw: 200, ox: 'hidden', te: 'clip' }) === true);
  // an ellipsis says it hid - the app's own rule for labels that truncate
  assert.ok(HELPERS.textClipped({ sw: 300, cw: 200, ox: 'hidden', te: 'ellipsis' }) === false);
  assert.ok(HELPERS.textClipped({ sw: 200, cw: 200, ox: 'hidden', te: 'clip' }) === false);
  assert.ok(HELPERS.textClipped({ sw: 300, cw: 200, ox: 'visible', te: 'clip' }) === false);
});

test('the source checks name the states they measure', () => {
  for (const needle of ['searchbar src s1', 'searchbar src s2', 'searchbar src s3']) {
    assert.ok(
      SOURCE_CHECKS.includes(needle),
      `the state ${needle} is not measured by the source checks`
    );
  }
  assert.ok(SOURCE_CHECKS.includes("canary.className = 'prio-btn'"));
  assert.ok(SOURCE_CHECKS.includes("location.hash = '#/settings/sources'"));
  // the script leaves its page alone, which the walk relies on
  assert.ok(SOURCE_CHECKS.includes("location.hash = '#/extensions';"));
});

test('the strict walk runs the source checks on the Extensions page', () => {
  assert.ok(SRC.includes('const searchbar = await runSearchbarChecks(wc, page.id);'));
  assert.ok(SRC.includes('failures.push(...searchbar.failures);'));
  assert.ok(
    SRC.includes('searchbarChecks: searchbar.measured >= 0 ? searchbar.measured : undefined'),
    'the report does not carry what the checks measured'
  );
});
