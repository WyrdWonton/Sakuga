/**
 * status chips and tag/favorite chips in one band.
 *
 * The bug was geometry (two block-level rows 40px apart whose chip ranges
 * overlapped horizontally by ~403px), so the numbers themselves are measured in
 * a real window by the layout gate. What is asserted here is the structure that
 * makes those numbers possible — the band, the divider, the two rows staying
 * inside it and only the band being a direct child of the pane — plus the phone
 * rules that keep the phone layout exactly as it was.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const LIB = read('ui/views/library.ts');
const APP = stripComments(read('ui/app.css'));
const MOBILE = stripComments(read('ui/mobile.css'));

const block = (css: string, sel: RegExp): string => {
  let out = '';
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.test(m[1].trim())) out += m[2];
  }
  return out;
};

test('the band holds the status row, a divider, then the tag row - in that order', () => {
  assert.match(LIB, /filters\.className = 'lib-filters'/);
  assert.match(LIB, /filterDivider\.className = 'lib-filter-div'/);
  assert.match(LIB, /filterDivider\.setAttribute\('aria-hidden', 'true'\)/);
  const at = LIB.indexOf("filters.appendChild(statusRow)");
  assert.ok(at > 0, 'the status row must be appended to the band');
  const seq = LIB.slice(at, at + 200);
  assert.match(
    seq,
    /filters\.appendChild\(statusRow\);\s*filters\.appendChild\(filterDivider\);\s*filters\.appendChild\(tagRow\);/,
    'the divider has to sit BETWEEN the two rows, and the order decides which side is which'
  );
});

test('the band, not the rows, is the child of the pane', () => {
  assert.match(LIB, /intoMain\(filters\)/);
  for (const gone of ['intoMain(statusRow)', 'intoMain(tagRow)']) {
    assert.ok(
      !LIB.includes(gone),
      `${gone}: as a pane child each row is its own block, and that is the 40px gap`
    );
  }
});

test('the bookshelf row stays out of the band (scope control, not a filter)', () => {
  assert.match(LIB, /intoMain\(shelfBar\)/);
  assert.ok(!LIB.includes('filters.appendChild(shelfBar)'));
  assert.match(LIB, /shelfBar\.className = 'lib-bookshelves lib-shelf-row'/);
  // and the phone still moves it next to the Filters & sort button
  assert.match(LIB, /if \(isPhone\(\)\) controls\.appendChild\(shelfBar\)/);
});

test('both rows keep their old class names (phone rules and harness selectors)', () => {
  assert.match(LIB, /statusRow\.className = 'lib-bookshelves lib-status-row'/);
  assert.match(LIB, /tagRow\.className = 'lib-bookshelves lib-tag-row'/);
});

test('the divider is not interactive', () => {
  assert.match(LIB, /filterDivider\.className = 'lib-filter-div'/);
  assert.ok(
    !/filterDivider\.addEventListener/.test(LIB),
    'a click target nobody declared would be a mystery control'
  );
  assert.ok(!/filterDivider\.textContent/.test(LIB), 'it is a rule, not a label');
});

test('the chip click semantics are untouched by the DOM move', () => {
  // status multi-select
  const at = LIB.indexOf("c.textContent = STATUS_LABELS[s]");
  assert.ok(at > 0);
  const handler = LIB.slice(at, at + 400);
  assert.match(handler, /view\.statuses\.indexOf\(s\)/);
  assert.match(handler, /view\.statuses\.splice\(i, 1\)/);
  assert.match(handler, /view\.statuses\.push\(s\)/);
  assert.match(handler, /persistView\(\)/);
  // favorites + tags still land in the tag row
  assert.match(LIB, /tagRow\.appendChild\(favChip\)/);
  assert.ok(
    (LIB.match(/tagRow\.appendChild\(c\)/g) || []).length >= 1,
    'tag chips are still built into the tag row'
  );
});

// ---- CSS ----

test('.lib-filters is a wrapping flex row and its rows may shrink', () => {
  const band = block(APP, /^\.lib-filters$/);
  assert.ok(band, '.lib-filters rule expected');
  assert.match(band, /display:\s*flex/);
  assert.match(band, /flex-wrap:\s*wrap/);
  assert.match(band, /align-items:\s*center/);
  assert.match(
    band,
    /gap:\s*[0-9]+px\s+[0-9]+px/,
    'row and column gaps stated separately: rows that DO wrap need vertical space that is not the 40px block gap'
  );
  const inner = block(APP, /^\.lib-filters > \.lib-bookshelves$/);
  assert.ok(inner, 'the rows need their own rule inside the band');
  assert.match(inner, /min-width:\s*0/);
  assert.match(inner, /flex:\s*0 1 auto/);
});

test('the divider is 1px of --border, stretched, and never a colour literal', () => {
  const div = block(APP, /^\.lib-filter-div$/);
  assert.ok(div, '.lib-filter-div rule expected');
  assert.match(div, /width:\s*1px/);
  assert.match(div, /align-self:\s*stretch/);
  assert.match(div, /max-height:\s*1\.4em/);
  assert.match(div, /background:\s*var\(--border\)/);
  assert.match(div, /flex:\s*none/);
  assert.ok(
    !/#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/.test(div),
    'literal colors belong in theme.css only (theme guard)'
  );
});

test('the phone keeps its sheet: the band and both rows are hidden there', () => {
  assert.match(MOBILE, /body\.is-phone \.lib-filters\s*\{\s*display:\s*none/);
  assert.match(
    MOBILE,
    /body\.is-phone \.lib-status-row,\s*body\.is-phone \.lib-tag-row\s*\{\s*display:\s*none/,
    'the pre-existing phone rules stay: the band hiding is not a replacement for them'
  );
  // and the phone shelf row keeps its own scroller rules
  assert.match(MOBILE, /body\.is-phone \.lib-shelf-row\s*\{[^}]*flex-wrap:\s*nowrap/);
});
