/**
 * Navigation history model. Pure functions, no DOM.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import {
  canGoBack,
  canGoForward,
  navInit,
  navNavigate,
  navObserve,
  restoredHash
} from '../shared/nav';

test('navInit starts with a single visited entry', () => {
  const s = navInit('#/browse');
  assert.deepEqual(s, { visited: ['#/browse'], pos: 0 });
  assert.equal(canGoBack(s), false);
  assert.equal(canGoForward(s), false);
});

test('navNavigate truncates the forward branch', () => {
  let s = navInit('#/browse');
  s = navNavigate(s, '#/library');
  s = navNavigate(s, '#/discover');
  assert.equal(canGoBack(s), true);
  // Simulate a back step (as navObserve classifies it).
  s = navObserve(s, '#/library');
  assert.deepEqual(s, {
    visited: ['#/browse', '#/library', '#/discover'],
    pos: 1
  });
  // Navigating from the middle truncates the forward entry.
  s = navNavigate(s, '#/settings');
  assert.deepEqual(s, {
    visited: ['#/browse', '#/library', '#/settings'],
    pos: 2
  });
  assert.equal(canGoForward(s), false);
});

test('navObserve classifies back, forward, and new entries', () => {
  let s = navInit('#/browse');
  s = navNavigate(s, '#/library');
  s = navNavigate(s, '#/discover');
  s = navObserve(s, '#/library'); // back
  assert.equal(s.pos, 1);
  s = navObserve(s, '#/discover'); // forward again
  assert.equal(s.pos, 2);
  assert.deepEqual(s.visited, ['#/browse', '#/library', '#/discover']);
  s = navObserve(s, '#/settings'); // brand new
  assert.equal(s.pos, 3);
  assert.equal(s.visited.length, 4);
});

test('navNavigate is a no-op for the current hash', () => {
  const s = navInit('#/browse');
  assert.equal(navNavigate(s, '#/browse'), s);
});

test('restoredHash: player falls back to browse, rest preserved', () => {
  assert.equal(restoredHash(null, '#/browse'), '#/browse');
  assert.equal(restoredHash('#/browse', '#/browse'), '#/browse');
  assert.equal(restoredHash('#/play/src/a/ep1/srv', '#/browse'), '#/browse');
  assert.equal(restoredHash('#/detail/src/a', '#/browse'), '#/detail/src/a');
  assert.equal(restoredHash('#/library', '#/browse'), '#/library');
});
