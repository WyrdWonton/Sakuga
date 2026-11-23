/** the version number is hidden only when the bar is short of room. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fitsVersion } from '../ui/topbar-fit';

test('room to spare: the version stays (any window width)', () => {
  assert.equal(fitsVersion({ barScroll: 1300, barClient: 1300, searchWidth: 220, searchBasis: 220 }), true);
});

test('the bar overflows or the search box is squeezed: it steps aside', () => {
  assert.equal(fitsVersion({ barScroll: 1340, barClient: 1300, searchWidth: 220, searchBasis: 220 }), false);
  assert.equal(fitsVersion({ barScroll: 1300, barClient: 1300, searchWidth: 170, searchBasis: 220 }), false);
  assert.equal(fitsVersion({ barScroll: 1300, barClient: 1300, searchWidth: 220, searchBasis: 220, navScroll: 600, navClient: 540 }), false);
});

test('not laid out yet: nothing is decided', () => {
  assert.equal(fitsVersion({ barScroll: 0, barClient: 0, searchWidth: 0, searchBasis: 220 }), true);
});

test('no fixed width rule hides the version any more', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'app.css'), 'utf8');
  const block = /@media \(max-width: 1440px\) \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(block);
  assert.ok(!/topbar-meta/.test(block![1]));
});
