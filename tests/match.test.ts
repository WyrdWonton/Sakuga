/**
 * Cross-source matching tests (phase 6): pure title normalization,
 * similarity, grouping, and the session cross-link table. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  normalizeTitle,
  titleSim,
  groupMatches,
  isCrossSourceGroup
} from '../ui/match';
import {
  recordSearch,
  findMatches,
  clearCrossLinks,
  crossLinkCount
} from '../ui/cross-links';

test('normalizeTitle: case, punctuation, diacritics, spacing', () => {
  assert.equal(
    normalizeTitle("Frieren: Beyond Journey's End"),
    'frieren beyond journey s end'
  );
  assert.equal(normalizeTitle('NARUTO SHIPPUDEN'), 'naruto shippuden');
  assert.equal(normalizeTitle('  Éon   Flux!! '), 'eon flux');
  assert.equal(normalizeTitle('one-piece'), 'one piece');
  assert.equal(normalizeTitle(''), '');
});

test('titleSim: identical, partial, disjoint', () => {
  assert.equal(titleSim('Naruto', 'Naruto'), 1);
  assert.equal(titleSim("Naruto", "NARUTO"), 1);
  assert.equal(titleSim('Naruto', 'Naruto Shippuden'), 0.5);
  assert.equal(titleSim('Naruto', 'One Piece'), 0);
  // Punctuation differences do not matter.
  assert.equal(
    titleSim("Frieren: Beyond Journey's End", "Frieren Beyond Journey's End"),
    1
  );
  // Shared first word with a longer title is only a partial match.
  assert.ok(titleSim('Naruto', 'Naruto X Rock Lee') < 0.5);
});

test('groupMatches: buckets same title across sources, keeps distinct shows apart', () => {
  const items = [
    { sourceId: 'renaime', animeId: 'a1', title: 'Naruto' },
    { sourceId: 'anikoto', animeId: '958', title: 'Naruto' },
    { sourceId: 'anikoto', animeId: '960', title: 'Naruto Shippuden' },
    { sourceId: 'mock', animeId: 'm1', title: 'Naruto' }
  ];
  const groups = groupMatches('naruto', items);
  const naruto = groups.find((g) => g.key === 'naruto');
  assert.ok(naruto, 'naruto group exists');
  assert.equal(naruto!.items.length, 3);
  assert.equal(naruto!.queryScore, 1);
  assert.ok(isCrossSourceGroup(naruto!));
  const ship = groups.find((g) => g.key === 'naruto shippuden');
  assert.ok(ship, 'naruto shippuden is its own group');
  assert.equal(ship!.items.length, 1);
  assert.ok(!isCrossSourceGroup(ship!));
  // Groups are ranked by query score: exact matches first.
  assert.equal(groups[0].key, 'naruto');
});

test('groupMatches: fuzzy titles within a group join together', () => {
  const items = [
    { sourceId: 'a', animeId: '1', title: "Frieren: Beyond Journey's End" },
    { sourceId: 'b', animeId: '2', title: 'Frieren: Beyond Journey’s End' }
  ];
  const groups = groupMatches('frieren beyond journey end', items);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
  assert.ok(isCrossSourceGroup(groups[0]));
});

test('groupMatches: empty query or items yield no groups', () => {
  assert.deepEqual(groupMatches('', []), []);
  assert.deepEqual(
    groupMatches('   ', [{ sourceId: 'a', animeId: '1', title: 'X' }]),
    []
  );
});

test('cross-links: record, dedup, find with source exclusion', () => {
  clearCrossLinks();
  recordSearch([
    { sourceId: 'a', animeId: '1', title: 'Naruto' },
    { sourceId: 'b', animeId: '2', title: 'Naruto' },
    // same source+anime again: dedup, title updated
    { sourceId: 'a', animeId: '1', title: 'Naruto' },
    { sourceId: 'a', animeId: '3', title: 'Naruto Shippuden' }
  ]);
  assert.equal(crossLinkCount(), 3);
  // From source "a" the other source carrying "Naruto" is "b" only;
  // "Naruto Shippuden" is a distinct show and must not match.
  const found = findMatches('Naruto', 'a');
  assert.equal(found.length, 1);
  assert.equal(found[0].sourceId, 'b');
  const all = findMatches('NARUTO');
  assert.equal(all.length, 2);
  clearCrossLinks();
  assert.equal(crossLinkCount(), 0);
  assert.equal(findMatches('Naruto').length, 0);
});
