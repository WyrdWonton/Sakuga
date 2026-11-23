/** chapter order, next chapter, chapter rows, Continue target. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterLabel, chapterRows, nextChapter, previousChapter, readingOrder, resumeTarget } from '../shared/manga-chapters';
import type { MangaChapterInfo } from '../shared/manga-api';

const ch = (id: string, number: number | null, group = 'A', date = '2024-01-01'): MangaChapterInfo => ({
  id,
  number,
  title: '',
  volume: null,
  language: 'en',
  group,
  publishedAt: date
});

const LIST = [ch('c3', 3), ch('c1', 1), ch('c2b', 2, 'B'), ch('c2', 2, 'A'), ch('c2.5', 2.5), ch('c4b', 4, 'B')];

test('reading order is by number', () => {
  assert.deepEqual(readingOrder(LIST).map((c) => c.number), [1, 2, 2, 2.5, 3, 4]);
});

test('next chapter: next number, same group when it has it', () => {
  assert.equal(nextChapter(LIST, LIST[1])!.id, 'c2', 'group A continues with A');
  assert.equal(nextChapter(LIST, LIST[2])!.id, 'c2.5', 'from 2 (B) to 2.5 (only A has it)');
  assert.equal(nextChapter(LIST, ch('c3', 3))!.id, 'c4b');
  assert.equal(nextChapter(LIST, LIST[5]), null, 'the last chapter has no next');
  assert.equal(previousChapter(LIST, LIST[0])!.number, 2.5);
});

test('one row per number, preferring a group', () => {
  const rows = chapterRows(LIST, 'B');
  assert.deepEqual(rows.map((r) => r.primary.number), [1, 2, 2.5, 3, 4]);
  assert.equal(rows[1].primary.group, 'B');
  assert.equal(rows[1].others.length, 1);
});

test('labels', () => {
  assert.equal(chapterLabel({ number: 12, title: '', volume: null }), 'Chapter 12');
  assert.equal(chapterLabel({ number: 10.5, title: 'Extra', volume: '2' }), 'Chapter 10.5: Extra');
  assert.equal(chapterLabel({ number: null, title: '', volume: null }), 'Oneshot');
});

test('Continue opens the last chapter at its page, or the next one when it was finished', () => {
  assert.deepEqual(resumeTarget(LIST, {}, null)!.chapter.id, 'c1');
  const mid = resumeTarget(LIST, { c2: { page: 7, pageCount: 20, completed: false } }, 'c2')!;
  assert.equal(mid.chapter.id, 'c2');
  assert.equal(mid.page, 7);
  assert.equal(mid.kind, 'continue');
  const done = resumeTarget(LIST, { c2: { page: 19, pageCount: 20, completed: true } }, 'c2')!;
  assert.equal(done.chapter.id, 'c2.5');
  assert.equal(done.kind, 'next');
});
