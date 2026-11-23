/**
 * Pure ordering logic for automatic server fallback.
 *
 * Given the servers a source lists for an episode, this computes the order in
 * which the player should try them when a stream fails:
 *   1. the last server that worked on this source (last_good_server),
 *   2. the user's preferred server (Settings > Default server),
 *   3. the remaining non-embed servers in listed order,
 *   4. embed servers last — unless they are the only ones available.
 * The result is capped at `maxAttempts` (default 4).
 *
 * Embed-ness is only known after a getStream() call (stream.type ===
 * 'embed'), so callers pass in the ids they have already observed. Servers
 * not in the set are treated as hls/mp4.
 *
 * No I/O, no DOM: runs in renderer, main, and node tests.
 */
import type { Server } from './extension-api';

export interface ServerOrderInput {
  /** All servers for the episode, in the source's listed order. */
  servers: Server[];
  /** Last server id that played successfully on this source, or null. */
  lastGoodServerId: string | null;
  /** Preferred server name (Settings), '' = none. */
  preferredServerName: string;
  /** Server ids known to serve embed streams. */
  embedServerIds: string[];
  /**
 * Prefer ad-free servers: known embed servers are
   * tried last. When off, embed servers keep their listed position.
   */
  preferAdFree?: boolean;
  /** Max attempts to return (default 4). */
  maxAttempts?: number;
}

/**
 * Compute the fallback attempt order. Returns a new array of at most
 * `maxAttempts` servers. Servers not in the input list are never invented.
 */
export function orderServerAttempts(input: ServerOrderInput): Server[] {
  const { servers } = input;
  if (servers.length === 0) return [];
  const max = Math.min(
    Math.max(1, Math.floor(input.maxAttempts ?? 4)),
    servers.length
  );
  const embed = new Set(input.embedServerIds);
  const allEmbed = servers.every((s) => embed.has(s.id));
  const preferAdFree = input.preferAdFree ?? true;
  const score = (s: Server): number => {
    if (input.lastGoodServerId && s.id === input.lastGoodServerId) return 0;
    if (input.preferredServerName && s.name === input.preferredServerName)
      return 1;
    if (preferAdFree && !allEmbed && embed.has(s.id)) return 3;
    return 2;
  };
  return servers
    .map((s, i) => ({ s, i, r: score(s) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, max)
    .map((x) => x.s);
}

/**
 * Order servers for display (the server picker): with "prefer
 * ad-free" on, known embed servers move to the back; otherwise the input
 * order is kept. Returns a new array.
 */
export function orderServersForDisplay(
  servers: Server[],
  embedServerIds: string[],
  preferAdFree: boolean
): Server[] {
  if (!preferAdFree) return servers.slice();
  const embed = new Set(embedServerIds);
  return [
    ...servers.filter((s) => !embed.has(s.id)),
    ...servers.filter((s) => embed.has(s.id))
  ];
}
