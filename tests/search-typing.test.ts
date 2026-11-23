/**
 * the Search section's live-typing policy (hermetic).
 *
 * The point of every case below is the request *count* and the request *text*:
 * a grid that re-requests on every keystroke is a grid that pays the provider
 * per character, and a grid that answers for a prefix the user has not
 * finished typing answers a question they did not ask.
 *
 * The clock is virtual, so the window is asserted at exact milliseconds rather
 * than raced against real timers.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import {
  SEARCH_TYPING_DEBOUNCE_MS,
  SEARCH_TYPING_MAX_REQUESTS_PER_SECOND,
  createSearchTyping,
  type SearchTypingScheduler
} from '../shared/search-typing';

/** A scheduler the test advances, so a debounce window is measured, not raced. */
function virtual(): { sched: SearchTypingScheduler; advance: (ms: number) => void } {
  let now = 0;
  let id = 0;
  const queued = new Map<number, { at: number; fn: () => void }>();
  const advance = (ms: number): void => {
    const target = now + ms;
    while (true) {
      const next = [...queued.entries()]
        .filter(([, t]) => t.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      if (next.length === 0) break;
      const [key, t] = next[0];
      queued.delete(key);
      now = Math.max(now, t.at);
      t.fn();
    }
    now = target;
  };
  return {
    advance,
    sched: {
      set: (fn: () => void, ms: number) => {
        id++;
        queued.set(id, { at: now + ms, fn });
        return id;
      },
      clear: (timer: unknown) => void queued.delete(timer as unknown as number)
    }
  };
}

/** A recorder, so "what did the page ask for" is an assertion. */
function recorder(): { got: string[]; ask: (q: string) => void } {
  const got: string[] = [];
  return { got, ask: (q: string) => void got.push(q) };
}

function mute(): { ask: (q: string) => void } {
  return { ask: () => void 0 };
}

test('a burst inside one window is ONE request, for the text paused on', async () => {
  const clock = virtual();
  const rec = recorder();
  const sink = createSearchTyping(rec, clock.sched);
  const full = 'attack on titan';
  for (let i = 1; i <= full.length; i++) {
    sink.key(full.slice(0, i));
    clock.advance(30); // a fast typist: 30 ms a character
  }
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS);
  assert.deepEqual(
    rec.got,
    [full],
    'the one question asked is the text the user stopped on, not a prefix'
  );
  assert.equal(sink.counts.requests, 1, 'twelve keystrokes are one request');
  assert.equal(sink.pending(), '', 'nothing is queued after the window fired');
});

test('control: typing across two windows is TWO requests', async () => {
  const clock = virtual();
  const sink = createSearchTyping(mute(), clock.sched);
  sink.key('att');
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS); // the user paused: "att" is asked
  sink.key('attack');
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS);
  assert.equal(sink.counts.requests, 2, 'two pauses are two questions');
  assert.equal(sink.counts.requests, 2, 'two pauses are two questions');
  const seconds = (2 * SEARCH_TYPING_DEBOUNCE_MS) / 1000;
  assert.ok(
    sink.counts.requests <= Math.ceil(seconds * SEARCH_TYPING_MAX_REQUESTS_PER_SECOND),
    `2 s of typing costs at most ${SEARCH_TYPING_MAX_REQUESTS_PER_SECOND} a second`
  );
});

test('Enter while typing asks now and cancels the window', async () => {
  const clock = virtual();
  const rec = recorder();
  const sink = createSearchTyping(rec, clock.sched);
  sink.key('attack');
  sink.flush('attack on');
  assert.deepEqual(rec.got, ['attack on'], 'pressing Enter is answered now');
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS);
  assert.deepEqual(rec.got, ['attack on'], 'the cancelled window never fires');
  assert.equal(sink.counts.requests, 1, 'the cancelled window is not a request');
});

test('an in-flight request is stale once the text changes or a control moves', async () => {
  const sink = createSearchTyping(mute(), virtual().sched);
  const sent = sink.beginRequest();
  assert.ok(sink.isCurrent(sent), 'a request nothing followed is current');
  sink.key('a different text');
  assert.notEqual(sink.isCurrent(sent), true, 'its answer is not shown');
  const second = sink.beginRequest();
  sink.invalidate(); // a filter moved
  assert.notEqual(sink.isCurrent(second), true, 'a control change cancels it too');
  const third = sink.beginRequest();
  assert.equal(sink.isCurrent(third), true, 'the newest request still is shown');
});

test('an empty query is never a request', async () => {
  const clock = virtual();
  const sink = createSearchTyping(mute(), clock.sched);
  sink.key('   ');
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS);
  sink.key('');
  sink.flush('');
  clock.advance(SEARCH_TYPING_DEBOUNCE_MS);
  assert.equal(sink.counts.requests, 0, 'blank queries cost nothing');
});
