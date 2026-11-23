/**
 * Remote access setting sanitizers. Shared by the
 * settings:save handler and the server.
 */
export const REMOTE_DEFAULT_PORT = 47800;

export function clampRemotePort(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : NaN;
  if (Number.isNaN(n)) return REMOTE_DEFAULT_PORT;
  return Math.min(65535, Math.max(1, n));
}

/** The three reachability modes: loopback only, tailnet, or LAN. */
export type RemoteMode = 'local' | 'tailscale' | 'lan';

export function remoteModeOf(v: unknown): RemoteMode {
  if (v === 'local' || v === 'lan') return v;
  return 'tailscale';
}

export function sanitizeRemoteExtraHosts(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const h = item.trim().toLowerCase();
    // hostname chars only, capped length; max 20 entries
    if (!h || h.length > 253 || out.includes(h)) continue;
    if (!/^[a-z0-9.-]+$/.test(h)) continue;
    if (out.length < 20) out.push(h);
  }
  return out;
}

/**
 * Step 3a: hold the power save blocker only while remote access is enabled
 * AND the keep-awake setting is on. Pure so it is unit-testable offline.
 */
export function shouldHoldRemotePowerSave(
  s: { remoteEnabled?: boolean; remoteKeepAwake?: boolean }
): boolean {
  return s.remoteEnabled === true && s.remoteKeepAwake === true;
}
