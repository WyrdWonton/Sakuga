/**
 * Search stuck loading, opening by itself, Load more going dead, and
 * a search starved by background AniList calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RateLimiter } from '../core/mal/rate-limit';

const BROWSE = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'views', 'browse.ts'), 'utf8');

test('a user call takes the next slot ahead of background calls already waiting', async () => {
  const lim = new RateLimiter(1, 100); // one call a second
  await lim.wait(); // the slot this second is used
  const order: string[] = [];
  const bg = [lim.wait('background').then(() => order.push('bg1')), lim.wait('background').then(() => order.push('bg2'))];
  await new Promise((r) => setTimeout(r, 50));
  const user = lim.wait('user').then(() => order.push('user'));
  await user;
  assert.equal(order[0], 'user', JSON.stringify(order));
  await Promise.all(bg);
});

test('Enter / Search with an empty box asks the default grid (no dropped request)', () => {
  const submit = /function submit\(\): void \{([\s\S]*?)\n  \}/.exec(BROWSE);
  assert.ok(submit, 'submit() exists');
  assert.match(submit![1], /doSearch\(''\)/);
  // Enter and the button go through it, not a bare flush
  assert.ok(!/keepSearch\(\);\s*typing\.flush\(input\.value\)/.test(BROWSE));
});

test('a focus that only comes from the window regaining focus does not open Search', () => {
  const h = /input\.addEventListener\('focus', \(\) => \{([\s\S]*?)\}\);/.exec(BROWSE);
  assert.ok(h);
  assert.match(h![1], /if \(windowAway\) return;/);
});

test('Load more: busy while asking, page advances on arrival, a failure keeps the grid', () => {
  assert.match(BROWSE, /if \(!hasMore \|\| moreBusy\) return;/);
  assert.match(BROWSE, /doSearch\(input\.value\.trim\(\), searchPage \+ 1\)/);
  assert.match(BROWSE, /if \(more\) searchPage = page;/);
  assert.match(BROWSE, /did not load/);
  // a new question is always page 1
  assert.match(BROWSE, /if \(!more\) searchPage = 1;/);
});

test('the Search memory keeps every page and the scroll, for the same question only', () => {
  assert.match(BROWSE, /rows: shownRows,/);
  assert.match(BROWSE, /kept\.rowsKey === askKey\(\)/);
  assert.match(BROWSE, /restoreScroll\(pageScroller\(\), kept\.scroll!\)/);
});
