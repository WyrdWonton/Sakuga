/** Back returns to where the page was scrolled. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { forgetAfter, recalledScroll, rememberScroll, restoreTarget } from '../ui/scroll-memory';
import { navInit, navNavigate, navObserve } from '../shared/nav';

test('positions are kept per history index and dropped for discarded forward entries', () => {
  rememberScroll(0, 1200);
  rememberScroll(1, 300);
  assert.equal(recalledScroll(0), 1200);
  forgetAfter(0);
  assert.equal(recalledScroll(1), null);
  rememberScroll(0, 0);
  assert.equal(recalledScroll(0), null, 'top of page is not worth remembering');
});

test('the restore waits until the page is tall enough', () => {
  assert.equal(restoreTarget(1200, 900, 700), null, 'content not loaded yet');
  assert.equal(restoreTarget(1200, 2000, 700), 1200);
  assert.equal(restoreTarget(0, 700, 700), 0);
});

test('a Back move keeps the same stack; a new navigation does not (the shell tells them apart)', () => {
  let nav = navInit('#/browse');
  nav = navNavigate(nav, '#/title/1');
  const before = nav;
  const back = navObserve(nav, '#/browse');
  assert.equal(back.visited, before.visited);
  assert.equal(back.pos, 0);
  const fresh = navObserve(back, '#/library');
  assert.notEqual(fresh.visited, back.visited);
});
