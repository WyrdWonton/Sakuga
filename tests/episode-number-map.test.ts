import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { episodeNumberMap } from '../shared/title-identity';

const EPISODES: Record<string, unknown> = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/resolve/episodes.json'), 'utf8')
);
const main = EPISODES['anikoto/attack-on-titan-bgaoa'] as { number: number; id?: string }[];
const season3 = EPISODES['anikoto/attack-on-titan-season-3-3jgrx'] as { number: number }[];
const broken = EPISODES['anikoto/giant-gorg-eligf'] as { number: number }[];

/** The fixtures carry the numbers only; ids are the sites' own opaque ids, so
 *  the test derives a stable one and only ever asserts "this episode or none". */
const withIds = (list: { number: number }[]) =>
  list.map((e, i) => ({ number: e.number, id: 'ep' + (i + 1) }));

/** ------------------------------------------------------------------ *
 * the number is the contract, position is a recorded fallback
 * ------------------------------------------------------------------ */

test('a real 1..N list maps by number, and its last episode is the last row', () => {
  const map = episodeNumberMap(25, withIds(main));
  assert.equal(map.mapping, 'number');
  assert.equal(map.known, 25);
  assert.equal(map.at(1), 'ep1');
  assert.equal(map.at(25), 'ep25');
});

test('a number the source does not have maps to nothing, never to a neighbour', () => {
  const map = episodeNumberMap(25, withIds(main));
  assert.equal(map.at(26), null);
  assert.equal(map.at(0), null);
  assert.equal(map.at(-3), null);
  const shortList = episodeNumberMap(null, withIds(main.slice(0, 12)));
  assert.equal(shortList.at(13), null, 'a source that carries fewer episodes says so');
});

test('the control: the measured broken numbering never maps by number', () => {
  // anikoto/giant-gorg-eligf is numbered [1..7, 9..26] (25 rows, 8 missing).
  const map = episodeNumberMap(null, withIds(broken));
  assert.equal(map.mapping, 'position');
  assert.ok(/numbers-not-1\.\.n/.test(map.note ?? ''), 'the deviation is recorded, not hidden');
  assert.equal(map.known, broken.length);
  assert.equal(map.at(broken.length + 1), null);
});

test('a strict list is not called positional (previously-working input passes)', () => {
  const map = episodeNumberMap(null, withIds(season3));
  assert.equal(map.mapping, 'number');
  assert.equal(map.note, undefined);
});

test('an empty episode list is not a mapping, and asks nothing of the caller', () => {
  const map = episodeNumberMap(25, []);
  assert.equal(map.mapping, 'position');
  assert.equal(map.note, 'no-episodes');
  assert.equal(map.known, 0);
  assert.equal(map.at(1), null);
});

/** ------------------------------------------------------------------ *
 * The number and the card's count are different facts
 * ------------------------------------------------------------------ */

test('the app never offers an episode number past what the card states', () => {
  // AniList says Season 3 has 12 episodes; anikoto lists 22 (the parts merged).
  // The picker may offer 1..12; the rows beyond that exist only if the user
  // asked the source directly, so the caller clamps — and the mapping is not
  // allowed to invent a mapping for a number that has no row.
  const map = episodeNumberMap(12, withIds(season3));
  assert.equal(map.at(12), 'ep12');
  assert.equal(map.mapping, 'number');
});
