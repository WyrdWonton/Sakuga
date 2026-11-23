/**
 * a feed row's placeholder tiles are its empty state
 * only. The first page replaces them; later pages append after real cards.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFeedPage, showFeedSkeleton, type FeedRowLike } from '../ui/feed-row';

interface Node { kind: 'skeleton' | 'card'; id: number; parent: Row | null; remove(): void }
class Row implements FeedRowLike {
  children: Node[] = [];
  replaceChildren(...nodes: unknown[]): void {
    for (const c of this.children) c.parent = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }
  appendChild(node: unknown): unknown {
    const n = node as Node;
    if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
    n.parent = this;
    this.children.push(n);
    return n;
  }
  querySelectorAll(selector: string): ArrayLike<{ remove(): void }> {
    assert.equal(selector, ':scope > .skeleton');
    return this.children.filter((c) => c.kind === 'skeleton');
  }
}
let next = 0;
function node(kind: Node['kind']): Node {
  const n: Node = {
    kind,
    id: next++,
    parent: null,
    remove() {
      if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
      n.parent = null;
    }
  };
  return n;
}
const cards = (k: number) => Array.from({ length: k }, () => node('card'));
const skeletons = (row: Row) => row.children.filter((c) => c.kind === 'skeleton').length;

/** The older sequence: placeholders, then every page appended. */
function oldAppendOnly(row: Row, pages: Node[][]): void {
  showFeedSkeleton(row, 12, () => node('skeleton'));
  for (const p of pages) for (const c of p) row.appendChild(c);
}

test('the first page replaces the twelve placeholders', () => {
  const row = new Row();
  showFeedSkeleton(row, 12, () => node('skeleton'));
  assert.equal(skeletons(row), 12);
  const p1 = cards(12);
  applyFeedPage(row, p1, true);
  assert.equal(skeletons(row), 0);
  assert.equal(row.children.length, 12);
  assert.equal(row.children[0], p1[0], 'the first tile is a real card');
});

test('later pages append after the real cards', () => {
  const row = new Row();
  showFeedSkeleton(row, 12, () => node('skeleton'));
  const p1 = cards(12);
  const p2 = cards(12);
  applyFeedPage(row, p1, true);
  applyFeedPage(row, p2, false);
  assert.equal(row.children.length, 24);
  assert.equal(skeletons(row), 0);
  assert.deepEqual(row.children, [...p1, ...p2]);
});

test('a refresh shows placeholders again and the new first page replaces them', () => {
  const row = new Row();
  applyFeedPage(row, cards(12), true);
  showFeedSkeleton(row, 12, () => node('skeleton'));
  const fresh = cards(5);
  applyFeedPage(row, fresh, true);
  assert.deepEqual(row.children, fresh);
});

test('an appended page never leaves a placeholder in front of a card', () => {
  const row = new Row();
  showFeedSkeleton(row, 3, () => node('skeleton'));
  applyFeedPage(row, cards(2), false);
  assert.equal(skeletons(row), 0);
  assert.equal(row.children[0].kind, 'card');
});

test('control: the old append-only sequence keeps 12 placeholders in front', () => {
  const row = new Row();
  oldAppendOnly(row, [cards(12), cards(12)]);
  assert.equal(skeletons(row), 12, 'the bug: twelve placeholders never removed');
  assert.equal(row.children[0].kind, 'skeleton');
  // the rule the fixed path satisfies fails on this row:
  assert.notEqual(skeletons(row), 0);
});
