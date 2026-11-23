/**
 * Pure helpers for embedded-player protection levels.
 *
 * The effective protection for an embed is resolved from three sources,
 * most specific first:
 *   1. the host is in the "protection off" list (settings or chosen from
 *      the player) -> 'off'
 *   2. the per-server choice remembered in the DB (server_protection)
 *   3. the global setting (embedProtectionLevel)
 */

/** Standard/Strict protection levels (the two enforceable modes). */
export type ProtectionLevel = 'standard' | 'strict';

/** A server protection choice: an enforceable level, or 'off'. */
export type ServerProtectionChoice = ProtectionLevel | 'off';

export function isProtectionLevel(v: unknown): v is ProtectionLevel {
  return v === 'standard' || v === 'strict';
}

export function isServerProtectionChoice(
  v: unknown
): v is ServerProtectionChoice {
  return isProtectionLevel(v) || v === 'off';
}

/** The other enforceable level (for "use the other protection level"). */
export function otherLevel(level: ProtectionLevel): ProtectionLevel {
  return level === 'standard' ? 'strict' : 'standard';
}

/**
 * Resolve the effective protection choice for an embed.
 * Pure — unit tested in tests/protection-level.test.ts.
 */
export function effectiveProtectionLevel(
  hostOff: boolean,
  choice: string | null,
  setting: unknown
): ServerProtectionChoice {
  if (hostOff) return 'off';
  if (isServerProtectionChoice(choice)) return choice;
  return isProtectionLevel(setting) ? setting : 'standard';
}

// ---------------------------------------------------------------------------
// Remote: a phone browser has no Electron guard, so its protection
// is the iframe sandbox enforced by the browser itself. The per-server choice
// is stored separately from the desktop one.
// ---------------------------------------------------------------------------

/** Remote protection choices: sandboxed (default) or off. */
export type RemoteProtectionChoice = 'sandboxed' | 'off';

export function isRemoteProtectionChoice(
  v: unknown
): v is RemoteProtectionChoice {
  return v === 'sandboxed' || v === 'off';
}

/**
 * The iframe sandbox token list for remote embeds. Deliberately
 * WITHOUT allow-popups / allow-popups-to-escape-sandbox /
 * allow-top-navigation / allow-modals / allow-downloads, so the browser
 * blocks the pop-ups that a player's ads would open.
 */
export const REMOTE_EMBED_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-presentation';

/**
 * Resolve the effective remote protection choice. The per-server
 * remote choice wins; anything else defaults to sandboxed. Pure — tested.
 */
export function effectiveRemoteProtection(
  choice: string | null
): RemoteProtectionChoice {
  return isRemoteProtectionChoice(choice) ? choice : 'sandboxed';
}
