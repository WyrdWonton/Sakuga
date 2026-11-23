/**
 * Step 6e/6f: MAL export data rules + XML (offline; output is verified by
 * parsing it with a minimal XML parser below).
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import type { LibraryStatus, ProgressMap } from '../db/db';
import {
  buildMalXml,
  cdata,
  collectExportRows,
  computeWatched,
  formatMalDate,
  resolveEntry,
  resolveExport
} from '../core/mal/export';

// ---- minimal XML parser (well-formed subset + CDATA; throws on malformed) ----

interface XmlNode {
  name: string;
  children: XmlNode[];
  text: string;
}

function parseXml(src: string): XmlNode {
  let pos = 0;
  const fail = (msg: string): never => {
    throw new Error(`${msg} (offset ${pos})`);
  };
  const skipWs = (): void => {
    while (pos < src.length && /\s/.test(src[pos] ?? '')) pos++;
  };
  const readName = (): string => {
    const m = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(src.slice(pos));
    if (!m) fail('invalid element name');
    pos += m[0].length;
    return m[0];
  };
  const unescapeXml = (s: string): string =>
    s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) =>
      e === 'amp'
        ? '&'
        : e === 'lt'
          ? '<'
          : e === 'gt'
            ? '>'
            : e === 'quot'
              ? '"'
              : "'"
    );
  const readElement = (): XmlNode => {
    if (src[pos] !== '<') fail('expected <');
    pos++;
    const name = readName();
    skipWs();
    if (src[pos] !== '>') fail('expected >');
    pos++;
    const node: XmlNode = { name, children: [], text: '' };
    for (;;) {
      if (src.startsWith('</', pos)) {
        pos += 2;
        const close = readName();
        skipWs();
        if (src[pos] !== '>') fail('expected > in closing tag');
        pos++;
        if (close !== name) fail(`mismatched close: expected </${name}>`);
        return node;
      }
      if (src.startsWith('<![CDATA[', pos)) {
        const end = src.indexOf(']]>', pos + 9);
        if (end < 0) fail('unterminated CDATA section');
        node.text += src.slice(pos + 9, end);
        pos = end + 3;
        continue;
      }
      if (src[pos] === '<') {
        node.children.push(readElement());
        continue;
      }
      const start = pos;
      while (pos < src.length && src[pos] !== '<') pos++;
      node.text += unescapeXml(src.slice(start, pos));
    }
  };
  skipWs();
  if (src.startsWith('<?xml')) {
    const end = src.indexOf('?>', pos);
    if (end < 0) fail('unterminated declaration');
    pos = end + 2;
  }
  skipWs();
  const root = readElement();
  skipWs();
  if (pos !== src.length) fail('trailing content after root element');
  return root;
}

function child(node: XmlNode, name: string): XmlNode | undefined {
  return node.children.find((c) => c.name === name);
}

function prog(
  entries: Array<[string, number | null, boolean?]>
): ProgressMap {
  const m: ProgressMap = {};
  for (const [id, n, done] of entries) {
    m[id] = { position: 0, duration: 600, completed: done ?? true, episode_number: n };
  }
  return m;
}

// ---- 6e rules ----

test('computeWatched: contiguous prefix, gaps, clamping, null numbers', () => {
  // No progress -> 0, never negative.
  assert.equal(computeWatched({}, 10), 0);
  // Contiguous 1..3.
  assert.equal(
    computeWatched(prog([['a', 1], ['b', 2], ['c', 3]]), 10),
    3
  );
  // Gap after 3 (5 watched) -> use the contiguous run 3.
  assert.equal(
    computeWatched(prog([['a', 1], ['b', 2], ['c', 3], ['d', 5]]), 10),
    3
  );
  // No episode 1 -> fall back to the marked count.
  assert.equal(computeWatched(prog([['a', 2], ['b', 3]]), 10), 2);
  // Rows without a stored episode number count as marked only.
  assert.equal(computeWatched(prog([['a', null]]), 10), 1);
  // Unwatched rows never count.
  assert.equal(computeWatched(prog([['a', 1, false]]), 10), 0);
  // Clamped to the known total (contiguous 1..12 > total 10).
  const many = prog(
    Array.from({ length: 12 }, (_, i): [string, number] => [`e${i + 1}`, i + 1])
  );
  assert.equal(computeWatched(many, 10), 10);
  // Unknown total -> no clamp.
  assert.equal(computeWatched(prog([['a', 1], ['b', 2]]), null), 2);
});

test('resolveExport: status mapping + completed/airing edges', () => {
  assert.equal(resolveExport('watching', 3, 12).malStatus, 'Watching');
  assert.equal(resolveExport('on_hold', 3, 12).malStatus, 'On-Hold');
  assert.equal(resolveExport('dropped', 3, 12).malStatus, 'Dropped');
  assert.equal(resolveExport('plan_to_watch', 0, 12).malStatus, 'Plan to Watch');
  // completed + total known -> Completed with watched = total.
  const c = resolveExport('completed', 3, 12);
  assert.equal(c.malStatus, 'Completed');
  assert.equal(c.watched, 12);
  // completed + total unknown (airing) -> Watching, watched kept.
  const c2 = resolveExport('completed', 7, null);
  assert.equal(c2.malStatus, 'Watching');
  assert.equal(c2.watched, 7);
  // Every episode watched + known total (from watching) -> Completed.
  const w = resolveExport('watching', 12, 12);
  assert.equal(w.malStatus, 'Completed');
  assert.equal(w.watched, 12);
  // dropped / on_hold / plan_to_watch are never promoted to Completed.
  assert.equal(resolveExport('on_hold', 12, 12).malStatus, 'On-Hold');
  assert.equal(resolveExport('dropped', 12, 12).malStatus, 'Dropped');
  assert.equal(resolveExport('plan_to_watch', 12, 12).malStatus, 'Plan to Watch');
});

test('resolveEntry combines watched + status per the rules', () => {
  const r = resolveEntry({
    malId: 52991,
    title: 'Sousou no Frieren',
    episodesTotal: 28,
    status: 'watching',
    progress: prog([
      ['e1', 1],
      ['e2', 2],
      ['e3', 3],
      ['e5', 5]
    ]),
    score: 8,
    notes: '',
    tags: [],
    startedAt: null,
    finishedAt: null
  });
  assert.equal(r.watched, 3); // gap at 4 -> contiguous run
  assert.equal(r.malStatus, 'Watching');
});

// ---- 6f: XML structure + escaping (verified by parsing) ----

test('XML matches the reference structure', () => {
  const xml = buildMalXml(
    [
      {
        malId: 52991,
        title: 'Sousou no Frieren',
        episodesTotal: 28,
        malStatus: 'Watching',
        watched: 9,
        score: null,
        notes: '',
        tags: [],
        startDate: null,
        finishDate: null
      },
      {
        malId: 1910,
        title: 'One Piece',
        episodesTotal: null,
        malStatus: 'Plan to Watch',
        watched: 0,
        score: null,
        notes: '',
        tags: [],
        startDate: null,
        finishDate: null
      }
    ],
    true
  );
  const root = parseXml(xml);
  assert.equal(root.name, 'myanimelist');
  assert.equal(child(root, 'myinfo')!.text.trim(), '');
  assert.equal(
    child(child(root, 'myinfo')!, 'user_export_type')!.text.trim(),
    '1'
  );
  const animes = root.children.filter((c) => c.name === 'anime');
  assert.equal(animes.length, 2);
  const a = animes[0];
  assert.equal(child(a, 'series_animedb_id')!.text.trim(), '52991');
  assert.equal(child(a, 'series_title')!.text.trim(), 'Sousou no Frieren');
  assert.equal(child(a, 'series_episodes')!.text.trim(), '28');
  assert.equal(child(a, 'my_watched_episodes')!.text.trim(), '9');
  assert.equal(child(a, 'my_status')!.text.trim(), 'Watching');
  assert.equal(child(a, 'update_on_import')!.text.trim(), '1');
  // Unknown totals are exported as 0.
  assert.equal(child(animes[1], 'series_episodes')!.text.trim(), '0');
  assert.equal(child(animes[1], 'my_status')!.text.trim(), 'Plan to Watch');
  // update_on_import=0 when the option is off; empty export stays valid.
  const off = buildMalXml(
    [{ malId: 1, title: 'x', episodesTotal: 1, malStatus: 'Watching', watched: 0, score: null, notes: '', tags: [], startDate: null, finishDate: null }],
    false
  );
  assert.equal(
    child(child(parseXml(off), 'anime')!, 'update_on_import')!.text.trim(),
    '0'
  );
  const empty = buildMalXml([], true);
  const er = parseXml(empty);
  assert.equal(er.children.filter((c) => c.name === 'anime').length, 0);
  assert.equal(child(er, 'myinfo') !== undefined, true);
});

test('CDATA escaping: hostile titles round-trip exactly', () => {
  const hostile =
    'a]]>b <script>alert("x")</script> &amp; "q" \u00e9\u00fc ]]>';
  const xml = buildMalXml(
    [
      {
        malId: 1,
        title: hostile,
        episodesTotal: 5,
        malStatus: 'Dropped',
        watched: 1,
        score: null,
        notes: '',
        tags: [],
        startDate: null,
        finishDate: null
      }
    ],
    true
  );
  const root = parseXml(xml);
  assert.equal(child(child(root, 'anime')!, 'series_title')!.text.trim(), hostile);
  // cdata() itself never leaves a raw ]]> inside one section.
  const wrapped = cdata(']]>');
  assert.equal(wrapped, '<![CDATA[]]]]><![CDATA[>]]>');
});

// ---- collectExportRows (hermetic temp dir) ----

function fresh(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-export-'));
  db.openDb(dir);
}

function finish(): void {
  db.closeDb();
}

test('collectExportRows: an AniList-space match is never exported', () => {
  // mal_map.mal_id is not NULL even when there is no MyAnimeList entry: the
  // AniList id sits in that column and id_space says so. Exporting it would
  // write the AniList number into the XML as if it were a MyAnimeList id —
  // which belongs to some other, unrelated title.
  fresh();
  const ALL: LibraryStatus[] = [
    'watching',
    'completed',
    'on_hold',
    'dropped',
    'plan_to_watch'
  ];
  db.addLibrary('mock', 'anilist-only', 'Only On AniList', '', 'watching');
  const idA = db
    .listLibrary(null)
    .find((r) => r.anime_id === 'anilist-only')!.id;
  db.upsertMalMap(idA, 77001, 'Only On AniList', 12, {
    verdict: 'matched',
    candidates: [],
    idSpace: 'anilist'
  });
  db.addLibrary('mock', 'linked', 'Linked Both Ways', '', 'watching');
  const idB = db.listLibrary(null).find((r) => r.anime_id === 'linked')!.id;
  db.upsertMalMap(idB, 5114, 'Linked Both Ways', 13, {
    verdict: 'matched',
    candidates: [],
    anilistId: 1
  });

  const rows = collectExportRows(new Set(ALL));
  assert.deepEqual(
    rows.map((r) => r.malId),
    [5114],
    'only the MAL-space match reaches the XML'
  );
  // The AniList row is still a real row for the rest of the app.
  const stored = db.listMalMap().find((m) => m.library_id === idA)!;
  assert.equal(stored.id_space, 'anilist');
  assert.equal(stored.mal_id, 77001, 'the AniList id is kept in mal_id, not NULLed');
  assert.equal(stored.anilist_id, 77001, 'and named in anilist_id as well');
  assert.equal(
    db.listMalMap().find((m) => m.library_id === idB)!.anilist_id,
    1,
    'a MAL-space row can still carry the AniList id'
  );
  finish();
});

test('collectExportRows: skipped/unmatched excluded, status filter, rules applied', () => {
  fresh();
  const ALL: LibraryStatus[] = [
    'watching',
    'completed',
    'on_hold',
    'dropped',
    'plan_to_watch'
  ];
  // Row 1: confirmed but skipped -> excluded.
  db.addLibrary('mock', 'one', 'Title One', 'https://c/1.png', 'watching');
  const id1 = db.listLibrary(null).find((r) => r.anime_id === 'one')!.id;
  db.upsertMalMap(id1, 1001, 'Title One', 12, {
    confirmed: true,
    verdict: 'matched',
    candidates: []
  });
  db.skipMalEntry(id1);
  // Row 2: matched, watching, 1..5 of 12 watched.
  db.addLibrary('mock', 'two', 'Title Two', 'https://c/2.png', 'watching');
  const id2 = db.listLibrary(null).find((r) => r.anime_id === 'two')!.id;
  db.upsertMalMap(id2, 1002, 'Title Two', 12, {
    verdict: 'matched',
    candidates: []
  });
  for (let i = 1; i <= 5; i++)
    db.setEpisodeWatched('mock', 'two', `ep-${i}`, true, i);
  // Row 3: no MAL row (unmatched) -> excluded.
  db.addLibrary('mock', 'three', 'Title Three', 'https://c/3.png', 'watching');
  // Row 4: matched, completed, total unknown (airing) -> Watching.
  db.addLibrary('mock', 'four', 'Title Four', 'https://c/4.png', 'completed');
  const id4 = db.listLibrary(null).find((r) => r.anime_id === 'four')!.id;
  db.upsertMalMap(id4, 1004, 'Title Four', null, {
    verdict: 'matched',
    candidates: []
  });
  for (let i = 1; i <= 9; i++)
    db.setEpisodeWatched('mock', 'four', `ep-${i}`, true, i);
  // Row 5: matched, on_hold, all 12 of 12 watched -> stays On-Hold.
  db.addLibrary('mock', 'five', 'Title Five', 'https://c/5.png', 'on_hold');
  const id5 = db.listLibrary(null).find((r) => r.anime_id === 'five')!.id;
  db.upsertMalMap(id5, 1005, 'Title Five', 12, {
    verdict: 'uncertain',
    candidates: []
  });
  for (let i = 1; i <= 12; i++)
    db.setEpisodeWatched('mock', 'five', `ep-${i}`, true, i);

  const rows = collectExportRows(new Set(ALL));
  assert.equal(rows.length, 3); // skipped + unmatched excluded
  const ids = rows.map((r) => r.malId).sort((a, b) => a - b);
  assert.deepEqual(ids, [1002, 1004, 1005]);
  const two = rows.find((r) => r.malId === 1002)!;
  assert.equal(two.watched, 5);
  assert.equal(two.malStatus, 'Watching');
  const four = rows.find((r) => r.malId === 1004)!;
  assert.equal(four.malStatus, 'Watching'); // completed + unknown total
  assert.equal(four.watched, 9);
  const five = rows.find((r) => r.malId === 1005)!;
  assert.equal(five.malStatus, 'On-Hold'); // never promoted
  assert.equal(five.watched, 12);
  // Status filter: only completed rows.
  const onlyCompleted = collectExportRows(new Set(['completed'] as LibraryStatus[]));
  assert.deepEqual(
    onlyCompleted.map((r) => r.malId),
    [1004]
  );
  // Full round-trip: build the XML and parse it.
  const xml = buildMalXml(rows, true);
  const root = parseXml(xml);
  assert.equal(root.children.filter((c) => c.name === 'anime').length, 3);
  finish();
});

// ---- 12g: score, notes, tags, dates in the export ----

test('formatMalDate: UTC formatting, null/invalid handling', () => {
  // 2024-03-05 23:59:59 UTC.
  assert.equal(formatMalDate(1709629199), '2024-03-05');
  assert.equal(formatMalDate(null), null);
  assert.equal(formatMalDate(undefined), null);
  assert.equal(formatMalDate(0), null);
  assert.equal(formatMalDate(-5), null);
  assert.equal(formatMalDate(Number.NaN), null);
});

test('buildMalXml: extras included by default, unset fields omitted', () => {
  const full = {
    malId: 1,
    title: 'Full',
    episodesTotal: 12,
    malStatus: 'Completed' as const,
    watched: 12,
    score: 9,
    notes: 'Notes with ]]> and <tags> & "quotes"',
    tags: ['action', 'i like this'],
    startDate: '2024-01-02',
    finishDate: '2024-03-05'
  };
  const bare = {
    malId: 2,
    title: 'Bare',
    episodesTotal: null,
    malStatus: 'Watching' as const,
    watched: 3,
    score: null,
    notes: '   ',
    tags: [],
    startDate: null,
    finishDate: null
  };
  const xml = buildMalXml([full, bare], true);
  const animes = parseXml(xml).children.filter((c) => c.name === 'anime');
  const a = animes[0];
  assert.equal(child(a, 'my_score')!.text.trim(), '9');
  assert.equal(
    child(a, 'my_comments')!.text.trim(),
    'Notes with ]]> and <tags> & "quotes"'
  );
  assert.equal(child(a, 'my_tags')!.text.trim(), 'action, i like this');
  assert.equal(child(a, 'my_start_date')!.text.trim(), '2024-01-02');
  assert.equal(child(a, 'my_finish_date')!.text.trim(), '2024-03-05');
  const b = animes[1];
  assert.equal(child(b, 'my_score'), undefined);
  assert.equal(child(b, 'my_comments'), undefined);
  assert.equal(child(b, 'my_tags'), undefined);
  assert.equal(child(b, 'my_start_date'), undefined);
  assert.equal(child(b, 'my_finish_date'), undefined);
  // Option off: no extra elements at all.
  const off = buildMalXml([full], true, false);
  const oa = child(parseXml(off), 'anime')!;
  for (const name of ['my_score', 'my_comments', 'my_tags', 'my_start_date', 'my_finish_date']) {
    assert.equal(child(oa, name), undefined);
  }
});

test('collectExportRows: depth fields flow into the export rows', () => {
  fresh();
  db.addLibrary('mock', 'deep', 'Deep', '', 'completed');
  const id = db.listLibrary(null).find((r) => r.anime_id === 'deep')!.id;
  db.updateLibraryFields('mock', 'deep', {
    score: 8,
    notes: 'A note.',
    startedAt: 1704067200, // 2024-01-01 00:00:00 UTC
    finishedAt: 1714953600, // 2024-05-06 00:00:00 UTC
    favorite: false
  });
  db.addLibraryTag('mock', 'deep', 'Adventure');
  db.addLibraryTag('mock', 'deep', 'Slice of Life');
  db.upsertMalMap(id, 2001, 'Deep', 10, {
    verdict: 'matched',
    candidates: []
  });
  for (let i = 1; i <= 10; i++)
    db.setEpisodeWatched('mock', 'deep', `ep-${i}`, true, i);
  const rows = collectExportRows(new Set(['completed'] as LibraryStatus[]));
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.score, 8);
  assert.equal(r.notes, 'A note.');
  assert.deepEqual([...r.tags].sort(), ['Adventure', 'Slice of Life']);
  assert.equal(r.startDate, '2024-01-01');
  assert.equal(r.finishDate, '2024-05-06');
  const xml = buildMalXml(rows, true);
  const a = child(parseXml(xml), 'anime')!;
  assert.equal(child(a, 'my_score')!.text.trim(), '8');
  assert.equal(child(a, 'my_comments')!.text.trim(), 'A note.');
  assert.equal(child(a, 'my_tags')!.text.trim(), r.tags.join(', '));
  assert.equal(child(a, 'my_start_date')!.text.trim(), '2024-01-01');
  assert.equal(child(a, 'my_finish_date')!.text.trim(), '2024-05-06');
  finish();
});
