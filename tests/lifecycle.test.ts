/** a view's listeners go away with the view. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createScope, nextViewScope, viewScope, perFrame } from '../ui/lifecycle';

test('dispose removes every listener registered through the scope', () => {
  const t = new EventTarget();
  const s = createScope();
  let n = 0;
  s.on(t, 'resize', () => n++);
  s.on(t, 'resize', () => n++);
  t.dispatchEvent(new Event('resize'));
  assert.equal(n, 2);
  s.dispose();
  t.dispatchEvent(new Event('resize'));
  assert.equal(n, 2, 'no listener survives dispose');
  assert.equal(s.alive(), false);
});

test('control: a listener added directly (the pre-fix Browse) survives', () => {
  const t = new EventTarget();
  const s = createScope();
  let n = 0;
  t.addEventListener('resize', () => n++);
  s.dispose();
  t.dispatchEvent(new Event('resize'));
  assert.equal(n, 1);
});

test('the shell rotates scopes: the old one is dead, cleanups run once', () => {
  const first = viewScope();
  let cleaned = 0;
  first.onDispose(() => cleaned++);
  const second = nextViewScope();
  assert.equal(first.alive(), false);
  assert.equal(second.alive(), true);
  assert.equal(viewScope(), second);
  first.dispose();
  assert.equal(cleaned, 1);
  // registering on a dead scope is a no-op, not a leak
  const t = new EventTarget();
  let n = 0;
  first.on(t, 'x', () => n++);
  t.dispatchEvent(new Event('x'));
  assert.equal(n, 0);
});

test('perFrame collapses a burst into one call with the latest arguments', async () => {
  const calls: number[] = [];
  const f = perFrame((v: number) => calls.push(v));
  f(1);
  f(2);
  f(3);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(calls, [3]);
});

test('Browse registers its resize work through the view scope only', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'views', 'browse.ts'), 'utf8');
  assert.doesNotMatch(src, /window\.addEventListener\('resize'/);
  assert.match(src, /viewScope\(\)\.on\(window, 'resize'/);
});
