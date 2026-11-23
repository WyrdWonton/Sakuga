/**
 * Can the app measure a playback position from what the extension returned?
 *
 *
 * The answer comes from the stream type the extension returned — never from a
 * list of source names. That is the requirement "modular in case a user adds an
 * extension themselves": an extension a user installs that returns `hls`/`mp4`
 * gets resume across sources on the first try, with no core change, and one
 * that only returns iframes does not, and nothing has to be known about either
 * one by name.
 *
 * The types are the shipped contract (`shared/extension-api.ts.Stream`): a
 * playlist, a direct file, or an embed page. An embed page hides the clock from
 * the app, which is why the player records only that the episode was opened
 * (`shared/watched.ts`'s `isOpenedOnly`: `position 0, duration 0, not
 * completed`) — a fact the position reader ignores rather than trusts.
 */
import { Stream } from '../shared/extension-api';

/** True when the app can seek and read `currentTime` for this stream. */
export function measurableStream(stream: Stream): boolean {
  const type = String(stream?.type ?? '').toLowerCase();
  // A stream the ad-free resolver produced from an embed page (`resolved`) is
  // played natively, so it is measurable; a resolver that FAILED left the
  // embed page as the url (`resolverFailed`), and that is the iframe path.
  if (stream?.resolverFailed) return false;
  return type === 'hls' || type === 'mp4';
}

/** The sentence the player shows when nothing is measurable. */
export function unmeasurableWords(): string {
  return "Exact resume position isn't tracked for embed servers; " +
    'the episode is recorded as opened.';
}
