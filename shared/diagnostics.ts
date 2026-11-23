/**
 * Diagnostics types. Shared so the renderer page and the
 * report generator can consume snapshots without importing core/.
 */

export interface DisplayInfo {
  width: number;
  height: number;
  scaleFactor: number;
}

export interface ExtensionHealth {
  /** Extension id (metadata.id, which defaults to the folder name). */
  id: string;
  name: string | null;
  version: string | null;
  /** 'user' when the extensions root is the data-dir install root. */
  source: 'bundled' | 'user';
  enabled: boolean;
  /** True when loaded in the main process right now. */
  loaded: boolean;
  /** why it did not load (bad code, a throw at require time). */
  loadError?: string | null;
  calls: number;
  errors: number;
  avgMs: number;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
}

export interface DbSnapshot {
  schemaVersion: number;
  migrationBackups: number;
  rowCount: Record<string, number>;
}

/** Step 3c: one paired device inside the remote diagnostics section. */
export interface RemoteDiagnosticsDevice {
  label: string;
  lastSeenAt: number | null;
}

/** Step 3c: a rejected remote request; address is ALWAYS masked. */
export interface RemoteDiagnosticsRejection {
  reason: string;
  /** Masked client address (e.g. 192.168.x.x) — never the full IP. */
  address: string;
  at: number;
}

/** Step 3c: cumulative StreamProxy counters. */
export interface RemoteDiagnosticsProxyStats {
  active: number;
  issued: number;
  served: number;
  failed: number;
}

/**
 * the connection self-test, embedded in the remote section so a
 * Diagnostics screenshot answers a "white screen on my phone" report by itself.
 * The strings come from core/remote/selftest.ts, which never emits a pairing
 * code, token or client address (client addresses are masked upstream); the one
 * name that DOES appear is this machine's own MagicDNS host, because without
 * it the user cannot see which URL to type.
 */
export interface RemoteDiagnosticsSelfTest {
  at: number;
  server: {
    running: boolean;
    port: number;
    mode: string;
    error: string | null;
    connections: number;
  };
  checks: Array<{ id: string; ok: boolean; skipped?: boolean; detail: string }>;
  urls: Array<{ label: string; url: string }>;
  tailscale?: {
    present: boolean;
    ip?: string;
    serveName?: string;
    serveBackendPort?: number;
    servePortMismatch?: boolean;
    note?: string;
  };
}

/** Step 3c: redacted "Remote access" diagnostics section. */
export interface RemoteDiagnostics {
  enabled: boolean;
  mode: string;
  port: number;
  running: boolean;
  /** The machine's own listening addresses (tailscale + lan). */
  addresses: string[];
  deviceCount: number;
  devices: RemoteDiagnosticsDevice[];
  rejections: RemoteDiagnosticsRejection[];
  proxy: RemoteDiagnosticsProxyStats;
  lastError: string | null;
  /** connection self-test summary (present when remote is on). */
  selftest?: RemoteDiagnosticsSelfTest;
}

export interface EnvSnapshot {
  app: {
    name: string;
    version: string;
    electron: string;
    chrome: string;
    node: string;
    v8: string;
  };
  os: { type: string; release: string; arch: string; locale: string | null };
  cpu: { model: string; cores: number };
  memory: { totalBytes: number; freeBytes: number };
  process: {
    pid: number;
    rssBytes: number;
    heapTotalBytes: number;
    heapUsedBytes: number;
    uptimeSec: number;
  };
  systemUptimeSec: number;
  gpu: { info: Record<string, unknown>; features: Record<string, unknown> } | null;
  displays: DisplayInfo[];
  dataDir: {
    path: string;
    sizes: {
      database: number | null;
      logs: number | null;
      cache: number | null;
      extensions: number | null;
    };
    db: DbSnapshot | null;
  };
  /** Settings with secrets masked (e.g. malClientId: 'set' | 'not set'). */
  settings: Record<string, unknown>;
  /** Step 3c: redacted "Remote access" diagnostics section. */
  remote?: RemoteDiagnostics;
  extensions: ExtensionHealth[];
  /**
   * Milliseconds since process start for each reached startup milestone.
   * null until the window milestone has been recorded.
   */
  startup: Partial<Record<'ready' | 'db' | 'extensions' | 'window', number>> | null;
  /** NAMES of SAKUGA_* env vars only — values are never included. */
  envVarNames: string[];
}

export interface RendererCapabilities {
  mediaSource: {
    h264: boolean;
    hevc: boolean;
    vp9: boolean;
    av1: boolean;
    aac: boolean;
    opus: boolean;
  } | null;
  nativeHls: boolean;
  pictureInPicture: boolean;
  hardwareConcurrency: number;
  onLine: boolean | null;
}

export interface NetworkCheckResult {
  /** Extension id, or 'anilist' / 'mal'. */
  name: string;
  kind: 'extension' | 'anilist' | 'mal';
  /** Human name for the row. Diagnostics must say which provider is which
 * — 'anilist'/'mal' alone read like two spellings. */
  label?: string;
  ok: boolean;
  ms: number;
  status?: number;
  count?: number;
  error?: string;
  /** Epoch ms until which the app is currently skipping this provider because
   * its breaker is open. A check can pass while the app still refuses to use
   * the provider, so Diagnostics shows both facts. */
  breakerDownUntil?: number;
}
