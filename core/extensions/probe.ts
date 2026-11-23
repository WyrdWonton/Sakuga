/**
 * "Test this source" probe. Runs one search — and, when the
 * source implements it, one getLatest — through the same safe wrappers
 * production uses, so each leg also lands in the rolling call stats.
 */
import {
  isExtensionError,
  type AnimeEntry,
  type ExtensionProbeResult,
  type ProbeLeg,
  type Result
} from '../../shared/extension-api';
import type { LoadedExtension } from './loader';

/** Query sent for the search probe; any short, harmless string works. */
export const PROBE_QUERY = 'test';

function legFrom(res: Result<AnimeEntry[]>, ms: number): ProbeLeg {
  if (isExtensionError(res)) {
    return { ok: false, ms, error: res.message.slice(0, 300), count: null };
  }
  return {
    ok: true,
    ms,
    error: null,
    count: Array.isArray(res) ? res.length : null
  };
}

export async function probeExtension(
  ext: LoadedExtension
): Promise<ExtensionProbeResult> {
  const t0 = Date.now();
  const search = legFrom(await ext.search(PROBE_QUERY, 1), Date.now() - t0);
  let getLatest: ProbeLeg | null = null;
  if (typeof ext.getLatest === 'function') {
    const t1 = Date.now();
    getLatest = legFrom(await ext.getLatest(1), Date.now() - t1);
  }
  return { search, getLatest };
}
