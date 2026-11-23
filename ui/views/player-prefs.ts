/**
 * In-memory playback preferences shared across player re-renders.
 *
 * The player view is recreated on every hash change (all playback state
 * lives in the URL), so this tiny module carries the one piece of state
 * the URL doesn't encode: the name of the server the user is currently
 * using. Next/previous-episode switches look for a server with the same
 * name on the new episode and continue on it automatically.
 */
export const playerPrefs: { serverName: string | null } = {
  serverName: null
};
