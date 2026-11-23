/**
 * Strict-mode sandboxing of the embedded player document.
 *
 * In Strict mode the embed's own document response gets a
 * `Content-Security-Policy: sandbox ...` header, applied through the
 * session-hooks dispatcher's onHeadersReceived (see the 'embed-strict'
 * handler registered in core/main.ts). Sandboxing via the response header
 * (instead of the iframe `sandbox` attribute) matters because many players
 * detect the attribute and refuse to play; the renderer falls back to the
 * attribute only when the header was not observed (wasHeaderApplied false).
 * Standard mode never sandboxes.
 *
 * The module state (current embed, header-applied flag) lives here; the
 * decision helpers are pure and unit tested in tests/embed-strict.test.ts.
 */

import { effectiveProtectionLevel } from '../shared/protection-level';
import { hostIsExempt } from './embed-guard';
import { hostOf } from './adblock/engine';

/** CSP applied to the embed document in Strict mode. */
export const STRICT_CSP =
  'sandbox allow-scripts allow-same-origin allow-forms allow-presentation';

/** The embed document the player currently loads. */
export interface CurrentEmbed {
  /** Embed document URL (the iframe src). */
  url: string;
  /** Server key used for the per-server protection choice. */
  serverKey: string;
}

let current: CurrentEmbed | null = null;
let headerApplied = false;

/** Set the current embed (null when no embed is loading). */
export function setCurrentEmbed(embed: CurrentEmbed | null): void {
  current = embed;
  headerApplied = false;
}

export function getCurrentEmbed(): CurrentEmbed | null {
  return current;
}

/** True once the initial embed document response passed our headers hook. */
export function wasHeaderApplied(): boolean {
  return headerApplied;
}

export function markHeaderApplied(): void {
  headerApplied = true;
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Minimal shape of the response we inspect (subset of hook details). */
export interface EmbedDocRequest {
  url: string;
  resourceType: string;
  isMainFrame: boolean;
}

/**
 * Whether this response should receive the strict sandbox CSP: only the
 * current embed's own document (sub-frame, same origin as the embed URL),
 * and only when Strict mode is effective. Pure — unit tested.
 */
export function wantsStrictCsp(
  d: EmbedDocRequest,
  embed: CurrentEmbed | null,
  strict: boolean
): boolean {
  if (!strict || embed === null) return false;
  if (d.resourceType !== 'document' || d.isMainFrame) return false;
  return sameOrigin(d.url, embed.url);
}

/**
 * Whether the Strict sandbox applies to this embed right now: the effective
 * protection level (per-server DB choice, then the app setting; a
 * "protection off" host always wins with 'off') is 'strict'. Pure —
 * unit tested.
 */
export function isStrictEffective(
  embed: CurrentEmbed | null,
  setting: unknown,
  serverChoice: string | null,
  exemptHosts: Set<string>
): boolean {
  if (embed === null) return false;
  const hostOff = hostIsExempt(hostOf(embed.url), exemptHosts);
  return (
    effectiveProtectionLevel(hostOff, serverChoice, setting) === 'strict'
  );
}
