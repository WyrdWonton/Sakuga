/**
 * which library entries Browse's Continue watching row shows.
 *
 * An entry is on the row while it is Watching. "Remove from Continue watching"
 * stamps the entry with the time it was hidden (`cwHiddenAt`, epoch ms) and
 * changes nothing else. The card comes back as soon as the entry is watched
 * again — `lastWatchedAt` moves past the stamp — so there is nothing to
 * clear and no second flag to forget.
 */
export interface ContinueCandidate {
  status: string;
  lastWatchedAt: number;
  cwHiddenAt?: number;
}

export function inContinueWatching(e: ContinueCandidate): boolean {
  if (e.status !== 'watching') return false;
  const hidden = Number(e.cwHiddenAt ?? 0);
  if (!(hidden > 0)) return true;
  return Number(e.lastWatchedAt ?? 0) > hidden;
}
