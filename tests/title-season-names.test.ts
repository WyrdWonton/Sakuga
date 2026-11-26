/**
 * Sites that name a season differently from AniList: base-name searches and
 * rows named as another season that another row on the site already is.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { baseNameOf, unclaimedSeasonRows, verifyCandidate, type AniCard } from '../shared/title-identity';

const part2: AniCard = {
  id: 127720,
  title: { romaji: 'Mushoku Tensei: Isekai Ittara Honki Dasu Part 2' },
  synonyms: ['Mushoku Tensei: Jobless Reincarnation Cour 2', 'Mushoku Tensei: Jobless Reincarnation Part 2'],
  episodes: 12,
  relations: {
    edges: [
      { relationType: 'Prequel', node: { id: 108465, title: { romaji: 'Mushoku Tensei: Isekai Ittara Honki Dasu' }, synonyms: ['Mushoku Tensei: Jobless Reincarnation'], episodes: 11 } },
      {
        relationType: 'Sequel',
        node: {
          id: 146065,
          title: { romaji: 'Mushoku Tensei II: Isekai Ittara Honki Dasu' },
          synonyms: ['Mushoku Tensei: Jobless Reincarnation Season 2', 'Mushoku Tensei: Isekai Ittara Honki Dasu 2nd Season'],
          episodes: 13
        }
      }
    ]
  }
};

test('base names', () => {
  assert.equal(baseNameOf('Mushoku Tensei: Jobless Reincarnation Cour 2'), 'Mushoku Tensei');
  assert.equal(baseNameOf('Attack on Titan Season 2'), 'Attack on Titan');
  assert.equal(baseNameOf('Overlord II'), 'Overlord');
  assert.equal(baseNameOf('Frieren'), '');
});

test('a roman-numeral part matches', () => {
  assert.equal(verifyCandidate(part2, { sourceId: 's', animeId: 'a', title: 'Mushoku Tensei: Jobless Reincarnation - Part II' }).verdict, 'match');
});

test('a "2nd Season" row is this title when the site lists season 2 under its own title', () => {
  const titles = ['Mushoku Tensei: Isekai Ittara Honki Dasu 2nd Season', 'Mushoku Tensei II: Isekai Ittara Honki Dasu', 'Mushoku Tensei: Isekai Ittara Honki Dasu'];
  const v = titles.map((t) => verifyCandidate(part2, { sourceId: 's', animeId: t, title: t }));
  assert.equal(v[0].reason, 'season');
  assert.equal(v[0].siblingId, 146065);
  assert.deepEqual(unclaimedSeasonRows(part2, titles, v), [0]);
});

test('without another row for season 2, a "2nd Season" row stays season 2', () => {
  const titles = ['Mushoku Tensei: Isekai Ittara Honki Dasu 2nd Season'];
  const v = titles.map((t) => verifyCandidate(part2, { sourceId: 's', animeId: t, title: t }));
  assert.deepEqual(unclaimedSeasonRows(part2, titles, v), []);
});
