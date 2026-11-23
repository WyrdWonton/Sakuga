/**
 * Remote-access connection self-test.
 *
 * Result shape shared by the main-process runner and the desktop Settings /
 * Diagnostics UI. Desktop-only: `remote:selftest` is classified `deny` in
 * core/remote/policy.ts, so a paired phone can never call it. The name IS in
 * shared/bridge-channels.ts (like remote:status / remote:devices / remote:qr)
 * because those are desktop panels that the bridge also exposes - the deny
 * rule, not the absence of a name, is what keeps it off the phone.
 *
 * Privacy: every CLIENT address in the result is masked (maskRemoteAddress);
 * the machine's own tailnet address - which the user has to read in order to
 * fix their URL - comes from `tailscale ip -4`, not from a connection. Pairing
 * codes, tokens and device secrets never appear.
 */

import type { RemoteMode } from './remote';

export interface SelfTestCheck {
  /** Stable id so the UI can label and order rows. */
  id:
    | 'server'
    | 'loopback'
    | 'tailnet-interface'
    | 'tailscale-cli'
    | 'tailscale-serve'
    | 'rejections';
  ok: boolean;
  /** Skip is neither pass nor fail: e.g. remote access is off. */
  skipped?: boolean;
  /** One human-readable line. Never contains a secret. */
  detail: string;
}

export interface SelfTestTailscale {
  /** Was the `tailscale` binary found at all? */
  present: boolean;
  /** This machine's own tailnet address (its own address, not a client's). */
  ip?: string;
  /** MagicDNS name served by `tailscale serve`, when serve is configured. */
  serveName?: string;
  /** Port `tailscale serve` forwards to, when it is configured. */
  serveBackendPort?: number;
  /** Serve is configured to forward somewhere else than this app. */
  servePortMismatch?: boolean;
  note?: string;
}

export interface SelfTestResult {
  at: number;
  server: {
    running: boolean;
    port: number;
    mode: RemoteMode;
    error: string | null;
    connections: number;
  };
  checks: SelfTestCheck[];
  tailscale?: SelfTestTailscale;
  /** Recent rejected connections/requests, addresses masked. */
  rejections: { reason: string; ip: string; at: number }[];
  /**
   * URLs to actually try, in the order most likely to work. This is the part
   * that settles the "white screen" report: `https://<name>.ts.net` (serve,
   * port 443 - NO :47800) and `http://<tailnet-ip>:<port>` (no serve needed)
   * are different setups, and only one of them matches a given machine.
   */
  urls: { label: string; url: string; why: string }[];
}
