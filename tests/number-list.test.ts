/** Typing episode ranges in the download picker. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNumberList, parseNumberList } from '../shared/downloads';

const eps = Array.from({ length: 230 }, (_, i) => i + 1);

test('ranges, single numbers and mixed separators', () => {
  assert.deepEqual(parseNumberList('1-3, 5;7  9', eps).numbers, [1, 2, 3, 5, 7, 9]);
  const r = parseNumberList('180-220', eps).numbers;
  assert.equal(r.length, 41);
  assert.equal(r[0], 180);
  assert.equal(r[40], 220);
  assert.deepEqual(parseNumberList('12-10', eps).numbers, [10, 11, 12], 'either way round');
});

test('only numbers the source lists; unreadable parts are reported', () => {
  const some = [1, 2, 3, 4.5, 6];
  assert.deepEqual(parseNumberList('1-10', some).numbers, [1, 2, 3, 4.5, 6]);
  assert.deepEqual(parseNumberList('5, x, 2-', some), { numbers: [], bad: ['5', 'x', '2-'] });
});

test('formatting back to ranges', () => {
  assert.equal(formatNumberList([1, 2, 3, 5, 7, 8]), '1-3, 5, 7-8');
  assert.equal(formatNumberList([]), '');
});

test('subtitle tracks: thumbnails are skipped, languages are short tags', async () => {
  const { isThumbnailTrack, subtitleLang } = await import('../shared/downloads');
  assert.ok(isThumbnailTrack({ url: 'https://x/thumbnails.vtt', label: 'thumbnails' }));
  assert.ok(!isThumbnailTrack({ url: 'https://x/eng.vtt', label: 'English' }));
  assert.equal(subtitleLang({ lang: 'track0', label: 'Deutsch' }), 'de');
  assert.equal(subtitleLang({ lang: 'en' }), 'en');
  assert.equal(subtitleLang({ label: 'Klingon' }), 'und');
});

test('a subtitle served from a "preview" path is still a subtitle', async () => {
  const { isThumbnailTrack } = await import('../shared/downloads');
  assert.ok(!isThumbnailTrack({ url: 'https://cdn.example/preview/en.vtt', label: 'English' }));
  assert.ok(isThumbnailTrack({ url: 'https://cdn.example/x/thumbnails-4.vtt', label: '' }));
});
