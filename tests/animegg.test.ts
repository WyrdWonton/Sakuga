/**
 * the ANIMEGG anime source. Offline parsers on saved pages
 * (tests/fixtures/animegg).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadExtensions } from '../core/extensions/loader';

const FIX = path.join(import.meta.dirname, 'fixtures', 'animegg');
const html = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ext = require('../extensions/animegg/index.js');
const P = ext._parse;

test('loads as an anime source', () => {
  const r = loadExtensions(path.join(import.meta.dirname, '..', 'extensions'), 30000);
  assert.ok(r.loaded.some((m) => m.metadata.id === 'animegg'), JSON.stringify(r.failures));
});

test('search cards: slug, title, cover', () => {
  const rows = P.parseSearch(html('search.html'));
  assert.ok(rows.length > 0);
  assert.ok(rows.some((r: { title: string }) => /frieren/i.test(r.title)));
  for (const r of rows) {
    assert.match(r.id, /^[a-z0-9-]+$/);
    assert.equal(r.url, 'https://www.animegg.org/series/' + r.id);
    assert.match(r.cover, /^https:\/\//);
  }
});

test('latest releases: one card per series', () => {
  const rows = P.parseReleases(html('releases.html'));
  assert.ok(rows.length > 0);
  assert.equal(new Set(rows.map((r: { id: string }) => r.id)).size, rows.length);
});

test('details and episodes of a series page', () => {
  const d = P.parseDetails(html('series.html'));
  assert.match(d.title, /bleach/i);
  assert.ok(d.description.length > 20);
  assert.ok(['ongoing', 'completed'].includes(d.status));
  const eps = P.parseEpisodes(html('series.html'), 'bleach');
  assert.ok(eps.length >= 366);
  assert.equal(eps[0].number, 1);
  assert.equal(eps[0].id, 'bleach:1');
  for (let i = 1; i < eps.length; i++) assert.ok(eps[i].number > eps[i - 1].number);
});

test('episode tabs say sub / dub, and the embed lists MP4 qualities', () => {
  const tabs = P.parseTabs(html('episode.html'));
  assert.ok(tabs.length > 0);
  assert.ok(tabs.every((t: { embed: string; version: string }) => /^[0-9]+$/.test(t.embed) && t.version));
  const src = P.parseSources(html('embed.html'));
  assert.ok(src.length > 0);
  for (const s of src) assert.match(s.file, /^https:\/\/www\.animegg\.org\/play\/[0-9]+\/video\.mp4/);
});

test('episode ids map to safe paths only', () => {
  assert.equal(P.episodePath('sousou-no-frieren:28'), '/sousou-no-frieren-episode-28');
  assert.equal(P.episodePath('../x:1'), null);
  assert.equal(P.episodePath('bleach:1;rm'), null);
  assert.equal(P.episodePath('nocolon'), null);
});

test('header rules name only the site and its video host', () => {
  const hosts = ext.mediaHeaders().map((r: { host: string }) => r.host).sort();
  assert.deepEqual(hosts, ['*.vidcache.net', 'vidcache.net', 'www.animegg.org']);
});

test('the popular-ongoing list fills the row (covers, unique)', () => {
  const rows = P.parsePopular(html('popular-ongoing.html'));
  assert.equal(rows.length, 25);
  assert.equal(new Set(rows.map((r: { id: string }) => r.id)).size, 25);
  for (const r of rows) {
    assert.match(r.cover, /^https:\/\//);
    assert.ok(r.title.length > 0);
  }
});
