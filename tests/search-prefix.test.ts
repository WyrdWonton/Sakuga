/** partial words ("fri") find titles through Kitsu's word-start search. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { anilistIdsOf } from '../core/kitsu';
import { searchTitlesMerged } from '../core/anilist/search';

test('Kitsu answer -> AniList ids in Kitsu order, one per title, right medium only', () => {
  const body = {
    data: [
      { relationships: { mappings: { data: [{ id: 'm1' }, { id: 'm2' }] } } },
      { relationships: { mappings: { data: [{ id: 'm3' }] } } },
      { relationships: { mappings: { data: [{ id: 'm4' }] } } }
    ],
    included: [
      { type: 'mappings', id: 'm1', attributes: { externalSite: 'myanimelist/anime', externalId: '52991' } },
      { type: 'mappings', id: 'm2', attributes: { externalSite: 'anilist/anime', externalId: '154587' } },
      { type: 'mappings', id: 'm3', attributes: { externalSite: 'anilist/anime', externalId: '20527' } },
      { type: 'mappings', id: 'm4', attributes: { externalSite: 'anilist/manga', externalId: '118586' } }
    ]
  };
  assert.deepEqual(anilistIdsOf(body, 'ANIME'), [154587, 20527]);
  assert.deepEqual(anilistIdsOf(body, 'MANGA'), [118586]);
  assert.deepEqual(anilistIdsOf(null, 'ANIME'), []);
});

/** A fake AniList: a whole-word search finds nothing; id_in finds the titles. */
function fakeAnilist(asked: Array<Record<string, unknown>>) {
  return async (_url: string, init: { body?: string }) => {
    const vars = (JSON.parse(String(init.body ?? '{}')).variables ?? {}) as Record<string, unknown>;
    asked.push(vars);
    const media = Array.isArray(vars.id_in)
      ? (vars.id_in as number[]).map((id) => ({ id, type: 'ANIME', title: { romaji: `T${id}` }, popularity: id }))
      : [];
    return new Response(JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: false }, media } } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

test('nothing for the typed words: the word-start ids are asked of AniList, keeping filters', async () => {
  const asked: Array<Record<string, unknown>> = [];
  const got = await searchTitlesMerged(
    { query: 'zzfri', page: 1, sort: null, filters: { formats: ['TV'] }, media: 'ANIME' },
    {
      fetchImpl: fakeAnilist(asked) as never,
      useBreaker: false,
      prefixIds: async () => [3, 1, 2]
    } as never
  );
  assert.ok(got);
  assert.deepEqual(got.page.entries.map((e) => e.anilistId), [3, 1, 2], 'relevance = the word-start order');
  const second = asked[asked.length - 1];
  assert.deepEqual(second.id_in, [3, 1, 2]);
  assert.deepEqual(second.format_in, ['TV'], 'the filters still apply');
  assert.equal(second.search, undefined);
  assert.equal(got.page.hasNextPage, false);
});

test('a later page never asks for the word-start fallback', async () => {
  const asked: Array<Record<string, unknown>> = [];
  let called = false;
  await searchTitlesMerged(
    { query: 'zzfri', page: 2, sort: null, filters: {}, media: 'ANIME' },
    {
      fetchImpl: fakeAnilist(asked) as never,
      useBreaker: false,
      prefixIds: async () => {
        called = true;
        return [1];
      }
    } as never
  );
  assert.equal(called, false);
});
