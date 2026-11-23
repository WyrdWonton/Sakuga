/**
 * the library card's bookshelf action.
 *
 * Two halves. The wording is pure shared logic, so it is tested as a function
 * (the repo's unit environment is plain Node — there is no DOM in tests/). The
 * button's shape is a source guard, because the bug was a DOM/CSS interaction
 * (a word rendered inside a 21px box) and the real geometry is measured in a
 * window by the layout gate, scripts/layout-check.mjs. The guard here is
 * what stops the gate's subject silently becoming a text label again.
 *
 * The regexes accept single or double quotes: they describe the contract, not
 * the formatter.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { shelfButtonName } from '../shared/library-shelf';

const ROOT = path.join(__dirname, '..');
const read = (p: string): string => readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');
const APP = stripComments(read('ui/app.css'));
const MOBILE = stripComments(read('ui/mobile.css'));
const LIB = read('ui/views/library.ts');

const block = (css: string, sel: RegExp): string => {
  let out = '';
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.test(m[1].trim())) out += m[2];
  }
  return out;
};

/** The card button's creation block, up to its click handler. */
function shelfButtonSource(): string {
  const at = LIB.indexOf("shelves.className = 'lib-bookshelf-btn'");
  assert.ok(at >= 0, "the card button keeps the class 'lib-bookshelf-btn'");
  const rest = LIB.slice(at);
  const end = rest.indexOf("shelves.addEventListener('click'");
  assert.ok(end > 0, 'the card button keeps its click handler');
  return rest.slice(0, end);
}

const shelves = [
  { id: 1, name: 'Drama' },
  { id: 2, name: 'Fall 2023' },
  { id: 3, name: 'Rewatch' },
  { id: 4, name: 'Top of the year' },
  { id: 5, name: 'Friend picks' }
];

test('no shelves: the name says none, it does not go blank', () => {
  assert.equal(shelfButtonName([], shelves), 'Bookshelves: none');
});

test('the count comes before the names', () => {
  assert.equal(shelfButtonName([1], shelves), 'Bookshelves: 1 (Drama)');
  assert.equal(shelfButtonName([1, 2], shelves), 'Bookshelves: 2 (Drama, Fall 2023)');
});

test('three names listed at most, then +n', () => {
  assert.equal(
    shelfButtonName([1, 2, 3], shelves),
    'Bookshelves: 3 (Drama, Fall 2023, Rewatch)'
  );
  assert.equal(
    shelfButtonName([1, 2, 3, 4, 5], shelves),
    'Bookshelves: 5 (Drama, Fall 2023, Rewatch, +2)'
  );
});

test('the names follow the entry order, and an unknown id never throws', () => {
  assert.equal(shelfButtonName([2, 1], shelves), 'Bookshelves: 2 (Fall 2023, Drama)');
  assert.equal(shelfButtonName([99], shelves), 'Bookshelves: 1 (?)');
  assert.equal(shelfButtonName([1, 99, 2], shelves), 'Bookshelves: 3 (Drama, ?, Fall 2023)');
});

// ---- the button itself: icon, optional badge, words in the name ----

test('the card button carries no text label, only an icon and a badge', () => {
  const src = shelfButtonSource();
  assert.match(src, /shelves\.innerHTML = SHELF_SVG/);
  assert.ok(
    !/shelves\.textContent\s*=/.test(src),
    'a text label is what got clipped (87px of words in a 21px box); it must not come back'
  );
  assert.match(src, /if \(e\.bookshelfIds\.length > 0\)/);
  assert.match(src, /badge\.className = 'lib-shelf-count'/);
  assert.ok(
    src.indexOf('if (e.bookshelfIds.length > 0)') < src.indexOf("badge.className = 'lib-shelf-count'"),
    'the badge must be created inside the has-shelves guard'
  );
  assert.equal((src.match(/lib-shelf-count/g) || []).length, 1, 'one badge per button');
});

test('the words are the accessible name; no aria-pressed (it opens a menu)', () => {
  const src = shelfButtonSource();
  assert.match(src, /shelves\.title = shelfA11yName\(e\)/);
  assert.match(src, /shelves\.setAttribute\(\s*'aria-label',\s*shelfA11yName\(e\)\s*\)/);
  assert.ok(!/aria-pressed/.test(LIB), 'aria-pressed belongs to toggles, not to menus');
  assert.match(LIB, /shelfButtonName\(e\.bookshelfIds, bookshelves\)/);
  assert.match(LIB, /class="lib-shelf-count"|className = 'lib-shelf-count'/);
});

test('the accessible name is built from the same shelves the menu lists', () => {
  // the name is shelfButtonName(e.bookshelfIds, bookshelves) — the very array
  // the menu maps over — so the two can never disagree about which shelves exist
  const menuAt = LIB.indexOf('toggleFixedMenu(shelves, (): MenuEntry[]');
  assert.ok(menuAt > 0, 'the desktop menu is anchored to the shelf button');
  assert.match(LIB.slice(menuAt, menuAt + 400), /bookshelves\.map\(\(b\) => \(\{/);
});

test('the button box is a fixed-size icon button: 34x30, nothing to ellipsize', () => {
  const btn = block(APP, /^\.lib-bookshelf-btn$/);
  assert.ok(btn, '.lib-bookshelf-btn rule expected');
  for (const need of [
    /width:\s*34px/,
    /height:\s*30px/,
    /flex:\s*none/,
    /padding:\s*0/,
    /display:\s*inline-flex/,
    /align-items:\s*center/,
    /justify-content:\s*center/,
    /position:\s*relative/
  ]) {
    assert.match(btn, need);
  }
  for (const gone of [/text-overflow/, /white-space:\s*nowrap/, /overflow:\s*hidden/]) {
    assert.ok(!gone.test(btn), `${gone} is the ellipsis trio that hid the word`);
  }
});

test('the badge uses --accent as a fill and --accent-on for its text', () => {
  const badge = block(APP, /^\.lib-shelf-count$/);
  assert.ok(badge, '.lib-shelf-count rule expected');
  assert.match(badge, /background:\s*var\(--accent\)/);
  assert.match(badge, /color:\s*var\(--accent-on\)/);
  assert.ok(!/color:\s*var\(--accent\)/.test(badge), '--accent as a text colour is banned');
  // inside the button box: an overhang would be clipped by the card body at the
  // small size, i.e. the same bug with a different glyph
  assert.match(badge, /position:\s*absolute/);
  assert.match(badge, /top:\s*[01]px/);
  assert.match(badge, /right:\s*[01]px/);
});

test('the phone card row keeps its own actions (Play + dots, no shelf button)', () => {
  // is desktop-only by construction: the phone reaches bookshelves
  // through the action sheet (measured in 3a — the phone card has no
  // .lib-bookshelf-btn at any size). If a phone rule ever styles this button,
  // the harness screenshots change and this guard says so.
  assert.ok(
    !/\.lib-bookshelf-btn/.test(MOBILE),
    'the phone does not render this button; do not restyle it from mobile.css'
  );
  assert.match(LIB, /if \(isPhone\(\)\)[\s\S]{0,1200}showActionSheet\(['\"]Bookshelves/);
});
