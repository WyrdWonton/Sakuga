import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { verifyCandidate, chooseCandidate, unionCandidates } from '../shared/title-identity';

const cards: unknown[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/resolve/cards.json'), 'utf8')
);
const CARD = new Map<number, unknown>(cards.map((c) => [(c as { id: number }).id, c]));
const search: Record<string, unknown> = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/resolve/search-anikoto.json'), 'utf8')
);
const hebrew = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/resolve/search-reanime.json'), 'utf8')
);
const ah: Record<string, unknown> = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/resolve/search-animeheaven.json'), 'utf8')
);

/** ------------------------------------------------------------------ *
 * the season trap, in both directions
 * ------------------------------------------------------------------ */

test('a source that carries the show resolves to one row, and it is the show', () => {
  const main = CARD.get(16498) as never;
  for (const sid of ['anikoto', 'reanime', 'animeheaven']) {
    const src = sid === 'animeheaven' ? ah : sid === 'reanime' ? hebrew : search;
    const rows = (src['Attack on Titan'] as { id: string; title: string }[]).map((r) => ({ sourceId: sid, animeId: r.id, title: r.title }));
    assert.ok(rows.length > 0, sid + ': the source returned rows at all');
    const verdicts = rows.map((c) => verifyCandidate(main, c as never));
    const accepted = verdicts.filter((v) => v.verdict === 'match');
    assert.ok(accepted.length >= 1, sid + ': the show is on this source, so it may not be missing (R1)');
    const pick = chooseCandidate(verdicts);
    assert.equal(pick.verdict, 'pick', sid + ': one copy per source is never made ambiguous');
    const chosen = rows[pick.index ?? 0];
    assert.equal(chosen.title, 'Attack on Titan', sid + ': the row chosen is the show itself, not a sibling (R2)');
  }
});

test('the main card rejects a season sibling, named by reason', () => {
  const main = CARD.get(16498) as never;
  const cases = [
    { title: 'Attack on Titan 2nd Season', want: 'season' },
    { title: 'Attack on Titan Season 2', want: 'season' },
    { title: 'Attack on Titan: Junior High', want: 'season' },
    { title: 'Attack on Titan Picture Drama', want: 'season' },
    { title: 'Attack on Titan OVA', want: 'season' },
    { title: 'Attack on Titan Final Season', want: 'title' }
  ];
  for (const c of cases) {
    const v = verifyCandidate(main, { sourceId: 'anikoto', animeId: 'x', title: c.title } as never);
    assert.equal(v.verdict, 'reject', `${c.title} was accepted`);
    assert.equal(v.reason, c.want, `${c.title}: reason ${v.reason}, wanted ${c.want}`);
  }
});

test('the control: those same rows are accepted for their own cards', () => {
  const pairs = [
    { card: 20958, title: 'Attack on Titan 2nd Season' },
    { card: 20958, title: 'Attack on Titan Season 2' },
    { card: 110277, title: 'Attack on Titan Final Season' }
  ];
  for (const p of pairs) {
    const v = verifyCandidate(CARD.get(p.card) as never, { sourceId: 'x', animeId: 'y', title: p.title } as never);
    assert.equal(v.verdict, 'match', `${p.card} rejected its own title`);
  }
});

/** ------------------------------------------------------------------ *
 * noise from a widening name never becomes a match
 * ------------------------------------------------------------------ */

test('anikoto rows reached only through a foreign-script name are not the show', () => {
  const noise = search['Ataque a los Titanes'] as { id: string; title: string }[];
  assert.ok(noise.length > 0, 'the fixture carries the measured noise rows');
  const main = CARD.get(16498) as never;
  const verdicts = noise.map((r) =>
    verifyCandidate(main, { sourceId: 'anikoto', animeId: r.id, title: r.title } as never)
  );
  const accepted = verdicts.filter((v) => v.verdict === 'match');
  assert.equal(accepted.length, 0, 'no unrelated row may be accepted for the main card');
});

/** ------------------------------------------------------------------ *
 * Counts and years are signals, never rejections (R1 keeps its rows)
 * ------------------------------------------------------------------ */

test('the merged-parts count lowers confidence with a note, it never rejects', () => {
  const s3 = CARD.get(99147) as never;
  const merged = (search['Attack on Titan Season 2'] as { title: string; id: string }[])
    .find((r) => r.title === 'Attack on Titan Season 3');
  assert.ok(merged, 'anikoto lists Season 3 under the Season 2 query (measured)');
  const v = verifyCandidate(s3, {
    sourceId: 'anikoto',
    animeId: merged.id,
    title: merged.title,
    episodeCountKnown: 22
  } as never);
  assert.equal(v.verdict, 'match', 'the right row must not be rejected for its count');
  assert.ok((v.notes ?? []).includes('merged-parts'), 'and the mismatch is recorded');
});

test('a source with fewer episodes than the card still matches (no false empty)', () => {
  const v = verifyCandidate(CARD.get(16498) as never, {
    sourceId: 'x',
    animeId: 'y',
    title: 'Attack on Titan',
    episodeCountKnown: 24
  } as never);
  assert.equal(v.verdict, 'match');
  assert.ok((v.notes ?? []).includes('count-mismatch'));
});

test('confidence only reaches its top with independent agreements', () => {
  const exact = verifyCandidate(CARD.get(16498) as never, {
    sourceId: 'x',
    animeId: 'y',
    title: 'Attack on Titan',
    episodeCountKnown: 25,
    yearKnown: 2013
  } as never);
  assert.equal(exact.confidence, 1);
  const titleOnly = verifyCandidate(CARD.get(16498) as never, {
    sourceId: 'x',
    animeId: 'y',
    title: 'Attack on Titan'
  } as never);
  assert.ok(titleOnly.confidence < 1, 'a single signal is never a certain match');
});

/** ------------------------------------------------------------------ *
 * Ambiguity is shown, never decided for the user
 * ------------------------------------------------------------------ */

test('two rows that both verify exactly are ambiguous, not a coin flip', () => {
  const a = verifyCandidate(CARD.get(16498) as never, { sourceId: 'anikoto', animeId: 'a', title: 'Attack on Titan' } as never);
  const b = verifyCandidate(CARD.get(16498) as never, { sourceId: 'anikoto', animeId: 'b', title: 'Attack on Titan !!' } as never);
  const pick = chooseCandidate([a, b]);
  assert.equal(pick.verdict, 'ambiguous');
  assert.equal((pick.indexes ?? []).length, 2);
});

/** ------------------------------------------------------------------ *
 * the union keeps every row a source returned
 * ------------------------------------------------------------------ */

test('unionCandidates: a row reached by any name is present exactly once', () => {
  const names = ['Shingeki no Kyojin', 'Attack on Titan', '進撃の巨人', 'AoT'];
  const perName = names.map((n) => ({
    name: n,
    candidates: ((hebrew[n] as { id: string; title: string }[]) ?? []).map((r) => ({ sourceId: 'reanime', animeId: r.id, title: r.title }))
  }));
  const union = unionCandidates(perName);
  const main = union.filter((c) => c.title === 'Attack on Titan');
  assert.ok(main.length === 1, 'the show is in the union exactly once');
  const firstOnly = unionCandidates([perName[2]]);
  assert.ok(firstOnly.some((c) => c.title === 'Attack on Titan'), 'the native name alone still reaches it');
  assert.equal(union.length, new Set(union.map((c) => c.sourceId + ' ' + c.animeId)).size, 'no duplicate source rows');
});
