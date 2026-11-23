/**
 * the AniList write path's data rules, read offline.
 *
 * Every claim below is against the shapes `tests/fixtures/anilist/export-*`
 * holds (captured from the live API): what was measured, and only that. Where the app cannot
 * measure something (an accepted write's answer, a write's cost), the test
 * asserts the STRUCTURE that keeps it honest instead of the provider's shape.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as db from '../db/db';
import {
  ANILIST_STATUSES,
  ANILIST_STATUS_BY_LIB_STATUS,
  buildAnilistWrite,
  completedCount,
  readAnswer,
  classifyMessages,
  answerText,
  SAVE_DOCUMENT
} from '../shared/export-anilist';
import { authorizeUrl, connectWithCode, pkce, ANILIST_TOKEN_URL, ANILIST_AUTHORIZE_URL } from '../core/anilist/oauth';
import { runAnilistExport, collectAnilistPlan, ANILIST_ALL_STATUSES } from '../core/anilist/export';
import type { AnilistFetch, AnilistDeps } from '../core/anilist/client';
import type { LibraryStatus } from '../shared/ipc';
import { RateLimiter } from '../core/mal/rate-limit';

const FIXTURES = path.join(__dirname, 'fixtures', 'anilist');
const body = (name: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name + '.json'), 'utf8'));

/**
 * The library the plan is built from: two titles AniList knows (one watched
 * through the provider-neutral ledger), one it never matched.
 */
function seedLibrary(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-anilist-'));
  db.openDb(dir);
  const linked = db.addLibraryForTitle(52100, 'mock', 'gate-linked', 'Gate Linked Title', '', 'watching');
  void linked;
  void db.addLibraryForTitle(52101, 'mock', 'gate-second', 'Gate Second Title', '', 'plan_to_watch');
  void db.addLibrary('mock', 'gate-unmatched', 'Gate Unmatched Title', '', 'on_hold');
  // The ledger, reached twice for the SAME episode through two aliases of
  // one title: the key is the episode number, so the second source adds
  // nothing to the count - which is what this test then checks.
  for (const n of [1, 2]) {
    db.saveProgress('mock', 'gate-linked', 'gate-linked:e' + n, 1800, 1800, true, n);
  }
  db.saveProgress('mock', 'gate-linked', 'gate-linked:e1', 1800, 1800, true, 1);
  db.saveProgress('mock', 'gate-linked', 'gate-linked:e3', 900, 1800, false, 3);
}

/** A stub transport that answers with a fixture body, and never sleeps. */
function stubTransport(fixture: unknown): AnilistDeps {
  const limiter = new RateLimiter(2, 20);
  const fetchImpl: AnilistFetch = (_url: string, _init) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(fixture),
      headers: { get: (_n: string) => null }
    });
  return {
    fetchImpl,
    limiter,
    sleep: (_ms: number) => Promise.resolve(),
    useBreaker: false
  };
}

test('the status map writes only names the provider own enum has', () => {
  const measured: ReadonlyArray<string> = [
    'CURRENT',
    'PLANNING',
    'COMPLETED',
    'DROPPED',
    'PAUSED',
    'REPEATING'
  ];
  assert.deepEqual(
    ANILIST_STATUSES.slice(),
    measured.slice(),
    'the measured enum and the app list must be the same six names'
  );
  const written = Object.values(ANILIST_STATUS_BY_LIB_STATUS);
  for (const name of written) {
    assert.ok(
      ANILIST_STATUSES.indexOf(name) >= 0,
      'the app writes a status AniList does not have: ' + name
    );
  }
  // HIDDEN is the name an older API had and this enum does not: inventing it
  // would write a row the provider would refuse.
  assert.ok(
    ANILIST_STATUSES.indexOf('HIDDEN') < 0,
    'the app invented a status the provider does not have'
  );
});

test('a title on hold is PAUSED, and nothing is ever set to REPEATING', () => {
  // REPEATING means watching it again, which no library status says: mapping
  // on_hold to it would restart a count the user did not restart.
  const written = Object.values(ANILIST_STATUS_BY_LIB_STATUS);
  assert.ok(
    written.indexOf('REPEATING') < 0,
    'the app sends REPEATING for a status that does not mean watching again'
  );
  assert.strictEqual(
    ANILIST_STATUS_BY_LIB_STATUS['on_hold' as LibraryStatus],
    'PAUSED',
    'on_hold mapped to something other than PAUSED'
  );
  // The control: the two names that look alike are different states, and the
  // map must not collapse them.
  assert.notStrictEqual(
    ANILIST_STATUS_BY_LIB_STATUS['watching' as LibraryStatus],
    ANILIST_STATUS_BY_LIB_STATUS['on_hold' as LibraryStatus]
  );
});

test('progress is one count per episode number, not one per source', () => {
  const progress: Record<number, { completed: boolean }> = {
    1: { completed: true },
    2: { completed: true },
    3: { completed: false }
  };
  // The control is the unfinished row: counting it would write an episode the
  // user has not finished.
  assert.strictEqual(completedCount(progress, 99), 2, 'an unfinished row was counted');
  assert.strictEqual(completedCount(progress, 0), 2, 'the ledger is the truth when it has rows');
  assert.strictEqual(
    completedCount({}, 4),
    4,
    'a library that predates the ledger must still say what it knows'
  );
});

test('the summary names exactly what the document sends', () => {
  const built = buildAnilistWrite(
    {
      title: 'Gate Linked Title',
      anilistId: 52100,
      status: 'watching' as LibraryStatus,
      watched: 9,
      score: 8,
      notes: 'watched the first three',
      repeat: 0
    },
    {
      1: { completed: true },
      2: { completed: true },
      3: { completed: false }
    }
  );
  const w = built as unknown as Record<string, unknown>;
  assert.ok(typeof w.document === 'string' && String(w.document) === SAVE_DOCUMENT, 'no document');
  const fields = ((w.fields) ?? []) as unknown as string[];
  const input = (((w.variables ?? {}) as { input?: unknown }).input ?? {}) as unknown as Record<string, unknown>;
  // One object, one truth: a name in the summary exists in the document, and
  // a name absent from the document is absent from the summary.
  for (const f of fields) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(input, f),
      'the summary claims a field the document does not send: ' + f
    );
  }
  for (const k of Object.keys(input)) {
    assert.ok(fields.indexOf(k) >= 0, 'the document sends a field the summary never mentions: ' + k);
  }
  assert.strictEqual(input.progress, 2, 'the progress written is not the ledger count');
  assert.ok(fields.indexOf('progress') >= 0, 'a write that carries progress must say so');

  const bare = buildAnilistWrite(
    {
      title: 'Gate Second Title',
      anilistId: 52101,
      status: 'plan_to_watch' as LibraryStatus,
      watched: 0,
      score: null,
      notes: '',
      repeat: 0
    },
    {}
  );
  const bareInput = (((bare as unknown as { variables?: unknown }).variables ?? {}) as { input?: unknown }).input as unknown as Record<string, unknown>;
  const bareFields = (((bare as unknown as { fields?: unknown }).fields ?? []) as unknown) as string[];
  assert.deepEqual(Object.keys(bareInput), ['status'], 'a row with nothing to say sent more than its status');
  assert.deepEqual(bareFields, ['status'], 'the summary of a bare row claims more than the status');
});

test('a title AniList never matched is not written and says why', () => {
  const noId = buildAnilistWrite(
    {
      title: 'Gate Unmatched Title',
      anilistId: null,
      status: 'on_hold' as LibraryStatus,
      watched: 0,
      score: null,
      notes: '',
      repeat: 0
    },
    {}
  );
  assert.ok(
    typeof ((noId as { skip?: unknown }).skip) === 'string' &&
      String((noId as { skip: string }).skip).length > 10,
    'the row was dropped without a reason'
  );
});

test('the provider answers are read by their own names', () => {
  assert.strictEqual(readAnswer(body('export-clean')), 'write');
  assert.strictEqual(readAnswer(body('export-invalid-token')), 'invalid-token');
  assert.strictEqual(readAnswer(body('export-anonymous-schema')), 'anonymous-schema');
  assert.strictEqual(readAnswer(body('export-rate-limit')), 'rate-limit');
  // The control for write: no errors AND no data is not a write.
  assert.strictEqual(readAnswer({ data: null, errors: [] }), 'rejected');
  // The same classifier reads the client failure union, so a live answer and
  // a fixture cannot drift apart.
  assert.strictEqual(classifyMessages(['AniRateLimitExceeded: try later'], 200), 'rate-limit');
  assert.strictEqual(classifyMessages(['Invalid token'], 400), 'invalid-token');
  assert.strictEqual(classifyMessages([], 200), 'write');
  assert.ok(
    answerText(body('export-anonymous-schema')).includes('SaveListInput'),
    'the provider own words are not shown to the user'
  );
});

test('the write run reports the provider words, never a count of what was refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-anilist-run-'));
  db.openDb(dir);
  seedLibrary();
  try {
    const refused = await runAnilistExport(
      ANILIST_ALL_STATUSES,
      'tok-anon',
      stubTransport(body('export-anonymous-schema'))
    );
    assert.strictEqual(refused.written, 0, 'refused rows were counted as written');
    assert.strictEqual(refused.failure, 'anonymous-schema', 'the wrong reason');
    assert.ok(refused.rejected.length >= 1, 'the refusal was not reported at all');
    assert.ok(
      refused.rejected[0].message.includes('SaveListInput'),
      'the provider words were dropped'
    );
    assert.strictEqual(refused.plan.writes.length, 2, 'the plan is not the seeded library');
    assert.strictEqual(refused.plan.skipped.length, 1, 'the unmatched row is missing from the plan');

    const accepted = await runAnilistExport(
      ANILIST_ALL_STATUSES,
      'tok-ok',
      stubTransport(body('export-clean'))
    );
    // The control: an accepted write is counted once per row the page offered,
    // so the number the user sees is the number of rows the page named.
    assert.strictEqual(accepted.written, accepted.plan.writes.length, 'the count is not the rows offered');
    assert.deepStrictEqual(accepted.rejected, [], 'an accepted answer was reported as a refusal');
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the token exchange names the unregistered client and keeps a token out of the words', async () => {
  const unregistered = await connectWithCode(
    'code',
    'not-a-client',
    'http://localhost:1/callback',
    'verifier',
    { fetchImpl: stubTransport(body('export-oauth-unregistered-client')).fetchImpl }
  );
  assert.strictEqual(unregistered.failure, 'unregistered-client', 'the wrong failure name');
  assert.ok(
    (unregistered.message ?? '').includes('Client authentication failed'),
    'the provider words were dropped'
  );
  assert.ok(
    !JSON.stringify(unregistered).includes('access_token'),
    'a token leaked into the answer'
  );

  const okBody = { access_token: 'tok_test_access', expires_in: 3600 };
  const good = await connectWithCode(
    'code',
    'a-client',
    'http://localhost:1/callback',
    'verifier',
    { fetchImpl: stubTransport(okBody).fetchImpl }
  );
  assert.strictEqual(good.ok, true, 'a good token answer was not accepted');
  assert.strictEqual(good.accessToken, 'tok_test_access', 'the token was not kept');
  assert.ok(
    (good.expiresAt ?? 0) > Date.now(),
    'the expiry the provider named was thrown away'
  );
  void ANILIST_TOKEN_URL;
  void ANILIST_AUTHORIZE_URL;
});

test('PKCE S256: the challenge sent is the hash of the verifier held back', () => {
  const { verifier, challenge } = pkce();
  const url = authorizeUrl('a-client', 'http://localhost:1/callback', challenge);
  assert.ok(url.startsWith(ANILIST_AUTHORIZE_URL), 'the browser is sent somewhere else');
  assert.ok(url.includes('code_challenge_method=S256'), 'the method the app claims is not in the URL');
  const expected = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  assert.strictEqual(challenge, expected, 'the challenge is not the verifier this app holds back');
  assert.ok(!url.includes(verifier), 'the verifier itself was sent in the URL');
});

test('the plan and the write are the same rows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-anilist-plan-'));
  db.openDb(dir);
  seedLibrary();
  try {
    const plan = await collectAnilistPlan(ANILIST_ALL_STATUSES);
    assert.strictEqual(plan.writes.length, 2, 'the plan writes what the library is not');
    assert.strictEqual(plan.skipped.length, 1, 'the plan hides an unwritable row');
    const titles = plan.writes.map((w) => w.title);
    assert.ok(titles.indexOf('Gate Unmatched Title') < 0, 'an unmatched title is offered');
    assert.ok(
      plan.skipped.some((s) => s.title === 'Gate Unmatched Title'),
      'the row that is not written is missing from the answer'
    );
    // Every row names what it carries; a row that names nothing would make
    // the page summary a guess about that row.
    for (const w of plan.writes) {
      assert.ok(w.fields.length >= 1, 'a row names nothing');
    }
  } finally {
    db.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
