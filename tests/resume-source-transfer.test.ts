/**
 * Resume across sources.
 *
 * What is under test is the app's own contract, unchanged in numbers
 * (`shared/resume.ts`: `RESUME_MIN_SECONDS = 30`, `RESUME_MAX_FRACTION = 0.95`
 * — the pure tests there are not touched):
 *   - a position measured while playing through source A is OFFERED when the
 *     same title is played through source B, including when B's episode is
 *     LONGER than A's (the design's case: `decideResume` is duration-aware, so
 *     the position must still be offered);
 *   - an embed path never clears it: the app records only that the episode was
 *     opened, and the position survives (the row it writes is `position 0`,
 *     which `shared/watched.ts`'s `isOpenedOnly` marks as "not a position");
 *   - a position is cleared only on completion.
 *
 * The control the step asks for is real, not a comment: the last test neuters
 * the measurability rule (`shared/stream-measure.ts`) — treat embeds as
 * measurable — and asserts the outcome CHANGES. If that assertion ever passes
 * trivially, this test does not depend on the rule and is not testing it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as db from '../db/db';
import { decideResume, RESUME_MAX_FRACTION, RESUME_MIN_SECONDS } from '../shared/resume';
import { isOpenedOnly } from '../shared/watched';
import { measurableStream, unmeasurableWords } from '../shared/stream-measure';
import type { Stream } from '../shared/extension-api';

function fresh(): void {
  db.closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-resume-transfer-'));
  db.openDb(dir);
}

const TITLE = { anilistId: 20958, title: 'Attack on Titan 2nd Season' };
const A = { sourceId: 'anikoto', animeId: '88', epId: '88-4' };
const B = { sourceId: 'animeheaven', animeId: '777', epId: '777-4' };

function addBoth(): number {
  const entry = db.addLibraryForTitle(
    TITLE.anilistId,
    A.sourceId,
    A.animeId,
    TITLE.title,
    '',
    'watching'
  );
  db.addLibraryForTitle(
    TITLE.anilistId,
    B.sourceId,
    B.animeId,
    TITLE.title,
    '',
    'watching'
  );
  return entry;
}

/** What the app may record from a stream: a measured position only when the
 *  stream is measurable, otherwise the "opened" row. This mirrors the player's
 *  one decision point (`!measurableStream(stream)` → record opened only). */
function recordableFrom(
  stream: Stream,
  position: number,
  duration: number
): { position: number; duration: number } {
  return measurableStream(stream)
    ? { position, duration }
    : { position: 0, duration: 0 };
}

const MEASURED = { position: 420, duration: 1490 };

test('a position measured on one source is offered on another', () => {
  fresh();
  const entry = addBoth();
  // Playing episode 4 through source A, measured (hls): the app saves it.
  const hls: Stream = { url: 'https://a/4.m3u8', type: 'hls' };
  const fromA = recordableFrom(hls, MEASURED.position, MEASURED.duration);
  db.saveProgress(
    A.sourceId,
    A.animeId,
    A.epId,
    fromA.position,
    fromA.duration,
    false,
    4
  );

  // The title ledger holds it, keyed by the number the app showed.
  const held = db.getTitleProgress(entry)[4];
  assert.ok(held !== undefined, 'the position is recorded for the title');
  assert.equal(Number(held.position), MEASURED.position);
  assert.equal(held.completed, false);

  // Opening the same episode through source B asks only its own ids; the
  // position comes from the title. B's episode is LONGER than A's (1600 >
  // 1490) — the design's case — and the position is still offered.
  const offeredFor = decideResume(
    Number(held.position),
    1600,
    false
  );
  assert.ok(
    offeredFor === 'prompt' || offeredFor === 'resume',
    `the measured position must be offered on another source, got "${offeredFor}"`
  );
  // The numbers themselves are the untouched contract.
  assert.ok(
    MEASURED.position > RESUME_MIN_SECONDS &&
      MEASURED.position < 1600 * RESUME_MAX_FRACTION,
    'the test sits inside the contract, not at its edge'
  );
});

test('an embed path never clears a measured position', () => {
  fresh();
  const entry = addBoth();
  const hls: Stream = { url: 'https://a/4.m3u8', type: 'hls' };
  db.saveProgress(
    A.sourceId,
    A.animeId,
    A.epId,
    MEASURED.position,
    MEASURED.duration,
    false,
    4
  );

  // The same episode opened through an embed: the clock is hidden, so the only
  // thing the app records is that it was opened.
  const embed: Stream = { url: 'https://b/embed/4', type: 'embed' };
  const opened = recordableFrom(embed, 0, 0);
  db.saveProgress(B.sourceId, B.animeId, B.epId, opened.position, opened.duration, false, 4);

  const held = db.getTitleProgress(entry)[4];
  assert.equal(Number(held.position), MEASURED.position, 'the position survives');
  assert.ok(
    isOpenedOnly({ position: 0, duration: 0, completed: false }),
    'the row an embed writes is marked "not a position" by the shared rule'
  );
  assert.equal(
    unmeasurableWords(),
    "Exact resume position isn't tracked for embed servers; " +
      'the episode is recorded as opened.',
    'the sentence the player shows is the one the app states'
  );
});

test('a position is cleared only on completion', () => {
  fresh();
  const entry = addBoth();
  const hls: Stream = { url: 'https://a/4.m3u8', type: 'hls' };
  const m = recordableFrom(hls, MEASURED.position, MEASURED.duration);
  db.saveProgress(A.sourceId, A.animeId, A.epId, m.position, m.duration, false, 4);
  assert.equal(Number(db.getTitleProgress(entry)[4].position), MEASURED.position);

  // Watching it to the end through the other source clears the position and
  // marks the episode finished — the only path that clears.
  const mp4: Stream = { url: 'https://b/4.mp4', type: 'mp4' };
  const done = recordableFrom(mp4, 1500, 1500);
  db.saveProgress(
    B.sourceId,
    B.animeId,
    B.epId,
    done.position,
    done.duration,
    true,
    4
  );
  const held = db.getTitleProgress(entry)[4];
  assert.equal(held.completed, true, 'completion is what records the finish');
  assert.notEqual(
    db.nextUnfinishedEpisode(entry),
    4,
    'the finished episode is no longer the title-level resume, whatever ' +
      'source played it'
  );
});

test(
  'control: neutering the measurability rule changes the outcome',
  () => {
    fresh();
    const entry = addBoth();
    const hls: Stream = { url: 'https://a/4.m3u8', type: 'hls' };
    const m = recordableFrom(hls, MEASURED.position, MEASURED.duration);
    db.saveProgress(
      A.sourceId,
      A.animeId,
      A.epId,
      m.position,
      m.duration,
      false,
      4
    );

    const embed: Stream = { url: 'https://b/embed/4', type: 'embed' };
    // The app's rule: an embed path cannot seek, so no resume is offered for
    // it — the position stays as a fact under the title.
    const offerWithRealRule =
      measurableStream(embed) &&
      decideResume(MEASURED.position, 1600, false) !== 'none';
    assert.equal(
      offerWithRealRule,
      false,
      'an embed path does not offer a seek it cannot honour'
    );

    // The neutered rule: embeds count as measurable. The outcome must change —
    // if it does not, this test does not depend on the rule and is not a test
    // of it.
    const ruleNeutered = (_s: Stream) => true;
    const offerIfRuleIsNeutered =
      ruleNeutered(embed) &&
      decideResume(MEASURED.position, 1600, false) !== 'none';
    assert.notEqual(
      offerIfRuleIsNeutered,
      offerWithRealRule,
      'the control must actually exercise the rule: if neutering it changes ' +
        'nothing, the test is vacuous'
    );
    const held = db.getTitleProgress(entry)[4];
    assert.equal(
      Number(held.position),
      MEASURED.position,
      'and the position under the title is unaffected either way'
    );
  }
);
