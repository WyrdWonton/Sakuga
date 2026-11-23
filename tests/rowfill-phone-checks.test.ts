/**
 * The strict walk's row-fill and Search-panel checks
 * (tests/searchbar-phone-checks.test.ts is the model this file follows — the
 * injected copy runs here, not a re-typed twin).
 *
 *   1. the slots count catches the under-filled state it was written for:
 *      the measured 177px card and 10px gap at a 700px row (4 slots — the
 *      old one-page code shipped 8), and a phone row (2 slots);
 *   2. the grid-cell rule catches columns of different widths but not
 *      sub-pixel rounding (an auto-fill grid's cells legitimately differ
 *      by a fraction of a pixel);
 *   3. the option/index rules catch the shapes the app refused to build:
 *      a value list that reads "TV" first, a lower-case or two-character
 *      index cell, a panel overlapping the search bar — and pass the
 *      states the app has ("Any format" first, "A" cells, the panel
 *      between the bar and the grid).
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as path from 'node:path';

const SRC_PATH = path.join(__dirname, '..', 'core', 'mobile-test.ts');
const SRC = readFileSync(SRC_PATH, 'utf8');

function slice(src: string, begin: string, end: string, what: string): string {
  const b = src.indexOf(begin);
  assert.ok(b >= 0, `${SRC_PATH}: ${what} marker ${JSON.stringify(begin)} not found`);
  const e = src.indexOf(end, b + begin.length);
  assert.ok(e >= 0, `${SRC_PATH}: ${what} never ends`);
  return src.slice(b + begin.length, e);
}

const MATH54 = slice(SRC, '// SEARCHBAR_MATH-BEGIN', '// SEARCHBAR_MATH-END', 'SEARCHBAR_MATH');
const MATH = slice(SRC, '// ROWFILL_MATH-BEGIN', '// ROWFILL_MATH-END', 'ROWFILL_MATH');

const checksStart = SRC.indexOf('const ROWFILL_CHECKS = `');
assert.ok(checksStart >= 0, 'const ROWFILL_CHECKS = ... not found');
const checksBodyStart = checksStart + 'const ROWFILL_CHECKS = `'.length;
const checksBodyEnd = SRC.indexOf('`;', checksBodyStart);
assert.ok(checksBodyEnd > checksBodyStart, 'the ROWFILL_CHECKS literal never ends');
const CHECKS = SRC.slice(checksBodyStart, checksBodyEnd);

const RUN = slice(SRC, 'async function runRowfillChecks(', '/**\n * run the assertions', 'runRowfillChecks');

// The math is interpolated into the page script rather than re-typed, so
// one set of rules governs the page and this file.
test('the page script splices in the same math this file tests', () => {
  assert.ok(
    SRC.includes('const ROWFILL_CHECKS = `(async () => {\n  ${SEARCHBAR_MATH}\n  ${ROWFILL_MATH}'),
    'ROWFILL_CHECKS does not splice the shared geometry and its own math in first'
  );
});

// Compile-only: a page script that does not parse reads as a clean pass to
// a reader of the walk report, so it is caught here instead.
test('the injected script is syntactically valid as page source', () => {
  const spliced = CHECKS.replace('${SEARCHBAR_MATH}', MATH54).replace('${ROWFILL_MATH}', MATH);
  void new Function(`return (${spliced});`);
});

/** The spliced helpers, evaluated once so this file exercises the same
 * text the walk injects. */
const HELPERS = new Function(
  MATH +
  '\n return { slotsFor, rowHonest, cellsEven, firstAny, letterOk, panelSeat, rowfillCanaries };'
)();

test('slotsFor counts the row the app measured, and refuses an unmeasurable row', () => {
  assert.ok(HELPERS.slotsFor(700, 177, 10) === 4);
  assert.ok(HELPERS.slotsFor(300, 177, 10) === 2);
  // The old one-page code at this row: 8 cards for 4 slots — an under-filled
  // 12-card row was the state; here: the count itself must be right.
  assert.ok(HELPERS.slotsFor(700, 177, 10) !== 8);
  // A row with no card to measure: the app demands nothing of it (0).
  assert.ok(HELPERS.slotsFor(300, 0, 0) === 0);
  assert.ok(HELPERS.slotsFor(0, 177, 10) === 0);
});

test('rowHonest catches an under-filled row that still offers more', () => {
  // Measured before the fix: one page of 8 cards at a 1440-wide window
  // (more than 4 slots) with Show more standing.
  assert.ok(HELPERS.rowHonest(3, 4, false) === false);
  // An exhausted feed may under-fill — honestly, with Show more hidden.
  assert.ok(HELPERS.rowHonest(2, 4, true) === true);
  assert.ok(HELPERS.rowHonest(4, 4, false) === true);
});

test('cellsEven catches columns of different widths, not rounding', () => {
  // The old Tags pop was flex-wrap: chips of their content's own widths.
  assert.ok(HELPERS.cellsEven([100, 60]) === false);
  // An auto-fill grid's cells differ by sub-pixels.
  assert.ok(HELPERS.cellsEven([100, 100.4, 99]) === true);
  // Below two children there is nothing to compare (a lone chip is not a
  // rule about columns).
  assert.ok(HELPERS.cellsEven([700]) === true);
});

test('firstAny catches a value list that forgot the Any question', () => {
  assert.ok(HELPERS.firstAny(['TV', 'MOVIE']) === false);
  assert.ok(HELPERS.firstAny(['Any format', 'TV']) === true);
  assert.ok(HELPERS.firstAny(['Any airing status', 'RELEASING']) === true);
  // A lone option answers nothing either.
  assert.ok(HELPERS.firstAny(['Any format']) === false);
});

test('letterOk catches index cells that are not one A-Z or # letter', () => {
  assert.ok(HELPERS.letterOk('A') === true);
  assert.ok(HELPERS.letterOk('#') === true);
  assert.ok(HELPERS.letterOk('a') === false);
  assert.ok(HELPERS.letterOk('#X') === false);
  assert.ok(HELPERS.letterOk('') === false);
  assert.ok(HELPERS.letterOk('1') === false); // a digit shares the # group, it is not its own cell
});

test('panelSeat catches a panel outside the flow between bar and grid', () => {
  // The state the app has: the panel begins below the bar and ends above
  // the grid.
  assert.ok(HELPERS.panelSeat(100, 100, 200, 200) === true);
  // A panel overlapping the search bar (the bottom-of-page absolute panel
  // translated up is what an earlier version measured; an earlier version's is in the flow).
  assert.ok(HELPERS.panelSeat(100, 90, 200, 200) === false);
  // A panel over the grid's first row.
  assert.ok(HELPERS.panelSeat(100, 110, 300, 200) === false);
});

test('the math carries its own canaries', () => {
  assert.deepStrictEqual(
    HELPERS.rowfillCanaries(),
    [],
    'the canaries must report nothing when the helpers are intact'
  );
});

test('the runner measures the Browse page and refuses the others', () => {
  assert.ok(RUN.includes('ROWFILL_CHECKS'));
  assert.ok(RUN.includes('evT(wc, ROWFILL_CHECKS)'));
  assert.ok(RUN.includes('if (!r || !Array.isArray(r.failures))'));
  assert.ok(RUN.includes('rowfill checks returned nothing'));
  // The measured count is the sum whatever the in-page script named its
  // sections — the runner's rule, kept.
  assert.ok(RUN.includes('for (const key of Object.keys(c)) measured += Number(c[key] || 0)'));
});

test('the strict walk runs the checks and fails on their findings', () => {
  assert.ok(SRC.includes('const rowfill = page.id === \'browse\' ? await runRowfillChecks(wc)'));
  assert.ok(SRC.includes('failures.push(...rowfill.failures);'));
  assert.ok(SRC.includes('rowfillChecks: rowfill.measured >= 0 ? rowfill.measured : undefined'));
});

test('the mobile runner reports what the checks measured', () => {
  const RUN_MOBILE = readFileSync(path.join(__dirname, '..', 'scripts', 'run-mobile.mjs'), 'utf8');
  assert.ok(RUN_MOBILE.includes('rowfill measured='));
});

test('the checks name the states they measure', () => {
  for (const needle of ['rowfill f1', 'rowfill p1', 'rowfill p2', 'rowfill p3']) {
    assert.ok(CHECKS.includes(needle), `the state ${needle} is not measured`);
  }
  // The deterministic half of the row rule may not silently disappear:
  // without a mock row the check reports it, it does not pass quietly.
  assert.ok(CHECKS.includes('no mock row reached the check'));
  // The checks leave the page where they started (the walk relies on it),
  // and the page's own Esc round trip is asserted, not assumed.
  assert.ok(CHECKS.includes("new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })"));
  assert.ok(CHECKS.includes('Esc did not close the Search section'));
});

test('the row rule distinguishes the fixture from a provider state', () => {
  // The mock row gets the strict rule (its fixture has 4 pages); a live
  // source's under-fill is only a failure when its Show more still
  // stands — that distinction is what rowHonest encodes.
  assert.ok(CHECKS.includes('the mock row of'));
  assert.ok(CHECKS.includes('rowHonest(cards.length, slots, moreHidden)'));
});
