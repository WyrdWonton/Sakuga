import test from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyMatch, fuzzyFilter } from '../shared/fuzzy';

test('fuzzyMatch: substring beats subsequence; earlier substring wins', () => {
  const sub = fuzzyMatch('anime', 'Anime List');
  const subseq = fuzzyMatch('aml', 'Anime List');
  assert.ok(sub !== null && subseq !== null);
  assert.ok(sub > subseq);
  assert.ok(fuzzyMatch('an', 'anime')! > fuzzyMatch('an', 'zz anime')!);
});

test('fuzzyMatch: subsequence with streak and word-start bonuses', () => {
  assert.ok(fuzzyMatch('ab', 'xaxb') !== null);
  // 'si' at a word start in 'settings' beats mid-word 'si' in 'hasti'.
  assert.ok(fuzzyMatch('si', 'settings')! > fuzzyMatch('si', 'hasti')!);
});

test('fuzzyMatch: null for empty needle and missing subsequences', () => {
  assert.equal(fuzzyMatch('', 'anime'), null);
  assert.equal(fuzzyMatch('   ', 'anime'), null);
  assert.equal(fuzzyMatch('xyz', 'abc'), null);
  assert.equal(fuzzyMatch('ba', 'abc'), null); // order matters
});

test('fuzzyMatch is case-insensitive and trims the needle', () => {
  assert.equal(fuzzyMatch('ANIME', 'Anime List'), fuzzyMatch('anime', 'Anime List'));
  assert.equal(
    fuzzyMatch(' anime ', 'Anime List'),
    fuzzyMatch('anime', 'Anime List')
  );
});

test('fuzzyFilter ranks by score, keeps stable order, honors limit', () => {
  const items = ['anime', 'anime list', 'xyz', 'anime news'];
  const hits = fuzzyFilter(items, (s) => s, 'anime', 2);
  assert.equal(hits.length, 2);
  assert.ok(hits[0].score >= hits[1].score);
  for (const h of hits) assert.ok(h.item.includes('anime'));
});

test('fuzzyFilter: empty needle returns nothing', () => {
  assert.deepEqual(fuzzyFilter(['a'], (s) => s, ''), []);
});
