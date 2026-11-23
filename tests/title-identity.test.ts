import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  nameSetOf,
  cardKeys,
  titleKeys,
  nameKey,
  altNamesForShown
} from '../shared/title-identity';

const CARD_BY_ID = new Map<number, unknown>(
  (JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/resolve/cards.json'), 'utf8')) as unknown[])
    .map((c) => {
      const m = c as { id: number };
      return [m.id, c];
    })
);
const MAIN = CARD_BY_ID.get(16498);
const S2 = CARD_BY_ID.get(20958);

/** ------------------------------------------------------------------ *
 * Name sets
 * ------------------------------------------------------------------ */

test('nameSetOf: the three primary names first, in AniList’s own order', () => {
  const names = nameSetOf(MAIN as never);
  assert.deepStrictEqual(names.slice(0, 3), ['Shingeki no Kyojin', 'Attack on Titan', '進撃の巨人']);
  assert.ok(names.length >= 18, 'the real main card carries 18 names');
});

test('nameSetOf: widening names come shortest-first, and never duplicate a primary key', () => {
  const names = nameSetOf(MAIN as never);
  const widening = names.slice(3);
  const keys = widening.map((n) => nameKey(n));
  assert.ok(new Set(keys).size === keys.length, 'no two names share a normalized key');
  const sorted = [...widening].sort((a, b) => (a.length - b.length) || a.localeCompare(b));
  assert.deepStrictEqual(widening, sorted, 'widening order is length then locale');
  const control = nameSetOf({
    id: 1,
    title: { romaji: 'Attack on Titan', english: 'Attack on Titan', native: null },
    synonyms: ['Attack on Titan', 'AoT']
  } as never);
  assert.deepStrictEqual(
    control,
    ['Attack on Titan', 'AoT'],
    'a duplicated name and a duplicate synonym collapse to one entry each'
  );
});

test('nameSetOf: no synonyms field, or an empty card, never throws', () => {
  assert.deepStrictEqual(nameSetOf({ id: 7, title: { romaji: 'X' } } as never), ['X']);
  assert.deepStrictEqual(nameSetOf({ id: 7, title: { romaji: '  ' }, synonyms: [null, ''] } as never), []);
});

/** ------------------------------------------------------------------ *
 * Keys: the measured decoration forms and nothing else
 * ------------------------------------------------------------------ */

test('titleKeys: measured season spellings collapse to one canonical key', () => {
  assert.ok(
    titleKeys('Attack on Titan 2nd Season').includes('attack on titan season 2'),
    'animeheaven ordinal form'
  );
  assert.ok(
    titleKeys('Attack on Titan 3rd Season: Part II').includes('attack on titan season 3 part 2'),
    'animeheaven ordinal + roman part'
  );
  assert.ok(
    titleKeys('Attack on Titan Final Season Part 2').includes('attack on titan final season part 2'),
    'the trailing Part marker stays distinguishable from the base title'
  );
});

test('titleKeys: an unrelated number never becomes a season marker', () => {
  assert.deepStrictEqual(titleKeys('Kaiou 3'), ['kaiou 3'], 'no "season 3" form invented');
  assert.deepStrictEqual(titleKeys('Dr. Stone 2023'), ['dr stone 2023'], 'a bare year is not a season');
});

test('titleKeys: a season marker is never dropped, so siblings cannot collide', () => {
  const base = titleKeys('Attack on Titan');
  const s2 = titleKeys('Attack on Titan Season 2');
  assert.ok(
    s2.every((k) => !base.includes(k)),
    'the Season 2 form is not a key of the base title — this is what keeps R2 honest'
  );
});

test('cardKeys: a card is only ever its own names', () => {
  const own = cardKeys(MAIN as never);
  assert.ok(own.has('attack on titan'), 'english name is a key');
  assert.ok(own.has('attack on titan season 2') === false, 'a season sibling is not a key');
  assert.ok(own.has('shingeki no kyojin season 2') === false, 'romaji sibling is not a key');
});

test('cardKeys: the sibling card does accept its own spelling', () => {
  const own = cardKeys(S2 as never);
  for (const spelling of [
    'Attack on Titan Season 2',
    'Attack on Titan 2nd Season',
    'Shingeki no Kyojin Season 2'
  ]) {
    const keys = titleKeys(spelling);
    assert.ok(keys.some((k) => own.has(k)), `${spelling} belongs to the Season 2 card`);
  }
});
/**
 * the names of a title that is ALREADY ON THE PAGE. The
 * provider knows nothing for some spellings ('Atak Tytanów', 'Ataque dos
 * Titãs' answer 0 rows today), and an empty page has no card to read names
 * from — the page the user was just looking at does. Only a name-set match
 * counts, so an unrelated search offers nothing.
 */
const SHOWN = [
  {
    title: 'Attack on Titan',
    altTitles: ['Shingeki no Kyojin', '\u9032\u6483\u306E\u5DE8\u4EBA', 'SnK', 'Atak Tytan\u00F3w']
  },
  {
    title: 'Naruto',
    altTitles: ['NARUTO']
  }
];

test('altNamesForShown: the typed text must be one of a shown title\u2019s names', () => {
  const names = altNamesForShown(SHOWN, 'Atak Tytan\u00F3w', 2);
  assert.deepEqual(names, ['Attack on Titan', 'Shingeki no Kyojin'],
    'the primary names come first, in the order the page declares them');
  assert.deepEqual(altNamesForShown(SHOWN, 'Attack on Titan', 2),
    ['Shingeki no Kyojin', '\u9032\u6483\u306E\u5DE8\u4EBA'],
    'the typed name itself is never searched again');
  assert.deepEqual(altNamesForShown(SHOWN, 'Naruto Shippuden', 2), [],
    'a title that is not on the page offers nothing, and nothing is invented');
  assert.deepEqual(altNamesForShown(SHOWN, '', 2), [], 'no text asks no names');
  assert.deepEqual(altNamesForShown([], 'SnK', 2), [], 'an empty page offers nothing');
  // The control that the cap means what it says: the widening names are
  // reachable when the cap allows them, and are not when it does not.
  assert.deepEqual(altNamesForShown(SHOWN, 'SnK', 4).length, 4);
  assert.ok(altNamesForShown(SHOWN, 'SnK', 1).length <= 1);
});
