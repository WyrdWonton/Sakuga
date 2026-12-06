/**
 * Filler lists (core/filler.ts), offline: the real animefillerlist.com index
 * and a real show page (trimmed to 60 episodes) in tests/fixtures/filler/,
 * with the page fetch stubbed.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { fillerFor, fillerNameKey, parseShowIndex, parseShowPage, resetFillerState } from '../core/filler';

const fx = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'filler', name), 'utf8');

function fresh(): void {
  resetFillerState();
  db.closeDb();
  db.openDb(fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-filler-')));
}

/** pages by path; anything else answers 404 */
function site(pages: Record<string, string>): { fetchText: (url: string) => Promise<string>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetchText: async (url: string) => {
      const p = new URL(url).pathname;
      asked.push(p);
      if (pages[p] === undefined) throw new Error('HTTP 404');
      return pages[p];
    }
  };
}

const NARUTO_SHIPPUDEN = ['Naruto: Shippuuden', 'Naruto Shippuden', 'NARUTO -ナルト- 疾風伝'];

test('the index lists shows with both of their names', () => {
  const shows = parseShowIndex(fx('shows.html'));
  assert.ok(shows.length > 300, String(shows.length));
  const mha = shows.find((s) => s.slug === 'my-hero-academia');
  assert.deepEqual(mha?.names, ['My Hero Academia', 'Boku no Hero Academia']);
});

test('a show page gives every episode a kind, leaving manga canon out', () => {
  const page = parseShowPage(fx('naruto-shippuden.html'));
  assert.ok(page);
  assert.equal(page.show, 'Naruto Shippuden');
  assert.equal(page.total, 60);
  const kinds = Object.values(page.kinds);
  assert.equal(kinds.filter((k) => k === 'filler').length, 4);
  assert.equal(kinds.filter((k) => k === 'mixed').length, 26);
  assert.equal(kinds.filter((k) => k === 'anime-canon').length, 1);
  assert.equal(page.kinds['1'], 'mixed');
});

test('a title is found by an exact name, and its Japanese name is not shortened into another show', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  const got = await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s.fetchText });
  assert.ok(got);
  assert.equal(got.url, 'https://www.animefillerlist.com/shows/naruto-shippuden');
  assert.ok(!s.asked.includes('/shows/naruto'), 'plain Naruto was never asked for');
});

test('a season with its own name finds nothing (never the first season\'s list)', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html') });
  const got = await fillerFor(['Boku no Hero Academia 2', 'My Hero Academia Season 2'], 25, { fetchText: s.fetchText });
  assert.equal(got, null);
  assert.deepEqual(s.asked, ['/shows'], 'no show page was read');
});

test('a show page whose heading names another show is refused', async () => {
  fresh();
  // the real index links "Fractale" to a Boruto list
  const boruto = fx('naruto-shippuden.html').replace('<h1>Naruto Shippuden Filler List</h1>', '<h1>Boruto: Naruto Next Generations Filler List</h1>');
  const s = site({ '/shows': fx('shows.html'), '/shows/boruto-naruto-next-generations-manga-canon': boruto });
  assert.equal(await fillerFor(['Fractale'], 11, { fetchText: s.fetchText }), null);
});

test('episodes past the title\'s own count are left out', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  const got = await fillerFor(NARUTO_SHIPPUDEN, 20, { fetchText: s.fetchText });
  assert.ok(got);
  assert.ok(Object.keys(got.kinds).every((n) => Number(n) <= 20));
});

test('pages are kept: a second title asks for nothing it already has', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s.fetchText });
  const n = s.asked.length;
  await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s.fetchText });
  assert.equal(s.asked.length, n);
});

test('an unreachable site is no answer, not an error', async () => {
  fresh();
  const s = site({});
  assert.equal(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s.fetchText }), null);
});

test('pages asking at the same time share one fetch', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  const slow = async (url: string) => {
    await new Promise((r) => setTimeout(r, 20));
    return s.fetchText(url);
  };
  const [a, b] = await Promise.all([
    fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: slow }),
    fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: slow })
  ]);
  assert.ok(a && b);
  assert.deepEqual(s.asked, ['/shows', '/shows/naruto-shippuden']);
});

test('after a failed fetch the site is left alone for a while', async () => {
  fresh();
  let t = 1_000_000;
  let downAsked = 0;
  const down = async (): Promise<string> => {
    downAsked++;
    throw new Error('The operation was aborted due to timeout');
  };
  assert.equal(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: down, now: () => t }), null);
  assert.equal(downAsked, 1);
  // a minute later: not asked again
  t += 60_000;
  const up = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  assert.equal(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: up.fetchText, now: () => t }), null);
  assert.equal(up.asked.length, 0);
  // eleven minutes later: asked again, and answered
  t += 10 * 60_000;
  assert.ok(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: up.fetchText, now: () => t }));
});

test('a missing page is not a site that is down', async () => {
  fresh();
  const s = site({ '/shows': fx('shows.html') });
  assert.equal(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s.fetchText }), null);
  const s2 = site({ '/shows': fx('shows.html'), '/shows/naruto-shippuden': fx('naruto-shippuden.html') });
  assert.ok(await fillerFor(NARUTO_SHIPPUDEN, 500, { fetchText: s2.fetchText }));
});

test('names compare without case, accents or punctuation', () => {
  assert.equal(fillerNameKey('Pokémon: The Series!'), fillerNameKey('pokemon the series'));
  assert.equal(fillerNameKey('Frieren: Beyond Journey&#039;s End'), fillerNameKey("Frieren Beyond Journey's End"));
});
