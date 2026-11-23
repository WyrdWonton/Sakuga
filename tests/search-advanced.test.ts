/** the dub filter (MAL-Dubs list) and AniList's advanced filters. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchVariables, SEARCH_RANGES } from '../shared/search-surface';
import { getDubList, parseDubInfo, resetDubListMemory, DUB_LIST_MAX_AGE_MS } from '../core/dubs';
import { SEARCH_FILTERED_DOCUMENT, MANGA_SEARCH_FILTERED_DOCUMENT } from '../core/anilist/documents';

test('dub list: dubbed + incomplete ids, nothing else', () => {
  assert.deepEqual(parseDubInfo({ dubbed: [5, 1, 'x', -2], incomplete: [7, 5] }), [1, 5, 7]);
  assert.equal(parseDubInfo({ nope: [] }), null);
  assert.equal(parseDubInfo({ dubbed: [] }), null);
});

test('dub list: saved, refreshed when stale, the old copy kept when the download fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-dubs-'));
  try {
    resetDubListMemory();
    let calls = 0;
    const ok = async () => {
      calls++;
      return { ok: true, json: async () => ({ dubbed: [1, 2, 3] }) };
    };
    const first = await getDubList(dir, { now: 1000, fetchImpl: ok });
    assert.deepEqual(first?.ids, [1, 2, 3]);
    assert.ok(fs.existsSync(path.join(dir, 'dub-list.json')));
    await getDubList(dir, { now: 2000, fetchImpl: ok });
    assert.equal(calls, 1, 'fresh copy: no download');
    resetDubListMemory();
    const fail = async () => ({ ok: false, json: async () => null });
    const stale = await getDubList(dir, { now: 1000 + DUB_LIST_MAX_AGE_MS + 1, fetchImpl: fail });
    assert.deepEqual(stale?.ids, [1, 2, 3], 'the saved copy, however old');
    fs.unlinkSync(path.join(dir, 'dub-list.json'));
    resetDubListMemory();
    assert.equal(await getDubList(dir, { now: 5, fetchImpl: fail }), null);
  } finally {
    resetDubListMemory();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dub filter becomes idMal_in / idMal_not_in (anime only)', () => {
  assert.deepEqual(searchVariables({ dub: 'dub', dubIds: [1, 2] }, 'popularity', 1, 24).variables.idMal_in, [1, 2]);
  assert.deepEqual(searchVariables({ dub: 'nodub', dubIds: [3] }, 'popularity', 1, 24).variables.idMal_not_in, [3]);
  const none = searchVariables({ dub: 'dub', dubIds: [] }, 'popularity', 1, 24);
  assert.equal(none.variables.idMal_in, undefined);
  assert.equal(none.rejected[0].control, 'dub');
  assert.equal(searchVariables({ dub: 'dub', dubIds: [1] }, 'popularity', 1, 24, 'MANGA').rejected[0].reason, 'unknown-control');
});

test('advanced: ranges send only moved ends, widened by one (strict bounds)', () => {
  const v = searchVariables(
    {
      yearRange: { min: 2010, max: 2019 },
      countRange: { min: 10, max: SEARCH_RANGES.episodes.max },
      sizeRange: { min: SEARCH_RANGES.duration.min, max: 30 },
      licensedBy: [5, 0],
      source: ['MANGA', 'NOPE'],
      doujin: true,
      minTagRank: 60,
      country: 'JP'
    },
    'popularity',
    1,
    24
  );
  assert.equal(v.variables.startDate_greater, 20100000);
  assert.equal(v.variables.startDate_lesser, 20200000);
  assert.equal(v.variables.episodes_greater, 9);
  assert.equal(v.variables.episodes_lesser, undefined, 'the top end means "and more"');
  assert.equal(v.variables.duration_greater, undefined);
  assert.equal(v.variables.duration_lesser, 31);
  assert.deepEqual(v.variables.licensedById_in, [5]);
  assert.deepEqual(v.variables.source_in, ['MANGA']);
  assert.ok(v.rejected.some((r) => r.control === 'source' && r.value === 'NOPE'));
  assert.equal(v.variables.isLicensed, false);
  assert.equal(v.variables.minimumTagRank, 60);
  assert.equal(v.variables.countryOfOrigin, 'JP', 'anime can ask the country now');
});

test('advanced (manga): chapters / volumes; year range intersects the single Year', () => {
  const v = searchVariables(
    { year: 2015, yearRange: { min: 2000, max: 2012 }, countRange: { min: 50, max: 100 }, sizeRange: { min: 2, max: 50 } },
    'popularity',
    1,
    24,
    'MANGA'
  );
  assert.equal(v.variables.chapters_greater, 49);
  assert.equal(v.variables.chapters_lesser, 101);
  assert.equal(v.variables.volumes_greater, 1);
  assert.equal(v.variables.volumes_lesser, undefined);
  assert.equal(v.variables.startDate_greater, 20150000);
  assert.equal(v.variables.startDate_lesser, 20130000, 'the narrower end wins (nothing matches both)');
});

test('documents declare every advanced argument they use', () => {
  for (const [doc, names] of [
    [SEARCH_FILTERED_DOCUMENT, ['idMal_in', 'idMal_not_in', 'episodes_greater', 'duration_lesser', 'licensedById_in', 'source_in', 'isLicensed', 'minimumTagRank', 'countryOfOrigin', 'startDate_greater']],
    [MANGA_SEARCH_FILTERED_DOCUMENT, ['chapters_greater', 'volumes_lesser', 'licensedById_in', 'source_in', 'isLicensed', 'minimumTagRank']]
  ] as Array<[string, string[]]>) {
    for (const n of names) {
      assert.match(doc, new RegExp(`\\$${n}:`), `${n} declared`);
      assert.match(doc, new RegExp(`${n}: \\$${n}`), `${n} used`);
    }
  }
});
