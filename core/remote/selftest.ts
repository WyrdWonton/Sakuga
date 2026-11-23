/**
 * Remote-access connection self-test.
 *
 * WHY this exists: is the "my phone shows a white screen / the server
 * stopped responding" report, and from inside the app there was no way to tell
 * the two very different causes apart - (a) the request never reached this
 * machine (the phone's Tailscale is off, the firewall drops INPUT on
 * tailscale0, or the user typed the wrong URL) versus (b) the server is
 * listening but broken. The app log stayed silent in both cases.
 *
 * The self-test answers it in one click, from the machine's own point of view:
 *   1. is our Node server running, on which port, in which mode
 *   2. does it answer over loopback                      -> the server works
 *   3. does it answer over the 100.x tailnet address     -> the tailnet path works
 *   4. what does `tailscale serve` forward to            -> the URL form to use
 *   5. which connections were rejected here              -> traffic arrived but was refused
 *
 * Case 1 (wrong URL in the README) becomes VISIBLE here: when
 * `tailscale serve` forwards to a port other than the app's, that is flagged as
 * a mismatch, and the two URL forms are printed separately, because
 * `https://<name>.ts.net` (serve, port 443) and `http://100.x.y.z:47800`
 * (no serve at all) are different setups and only one fits a given machine.
 *
 * Security notes:
 * - read-only: it never changes settings, never opens a firewall hole and
 *   never runs `tailscale serve` itself
 * - the Tailscale probes are `execFile` (no shell), killed after 3 s, and an
 *   absent binary is reported as "not detected", not as an error
 * - client addresses in the rejection ring are masked here with the same
 *   maskRemoteAddress the diagnostics report uses; the only address shown in
 *   full is this machine's own tailnet address, read from `tailscale ip -4`,
 *   because the whole point is to tell the user which URL to type
 * - the channel is `deny` in core/remote/policy.ts: a paired phone can never
 *   run it (the bridge-channels name exists for desktop panel parity; the
 *   deny rule is the enforcement)
 */
import { execFile } from 'node:child_process';
import http from 'node:http';

import type { SelfTestCheck, SelfTestResult, SelfTestTailscale } from '../../shared/selftest';
import type { RemoteAddressesInfo } from '../../shared/ipc';
import { maskRemoteAddress, type RawRejection } from './diagnostics';
import type { RemoteMode } from '../../shared/remote';

const PROBE_TIMEOUT_MS = 3000;

export interface SelfTestDeps {
  status(): { running: boolean; port: number; error: string | null };
  connected(): number;
  mode(): RemoteMode;
  rejections(): RawRejection[];
  /** This machine's tailscale/lan addresses + MagicDNS name. */
  addresses(): Promise<RemoteAddressesInfo>;
  /** Injectable for tests: GET a URL, resolve with the HTTP status. */
  probe?: (url: string, timeoutMs: number) => Promise<{ status: number }>;
  /** Injectable for tests: run a CLI command (no shell). */
  run?: (
    cmd: string,
    args: string[],
    timeoutMs: number
  ) => Promise<{ missing: boolean; stdout: string }>;
  now?: () => number;
}

/** GET with a hard timeout. Non-2xx is still "the server answered". */
function defaultProbe(url: string, timeoutMs: number): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const status = res.statusCode ?? 0;
      res.resume(); // drain so the socket closes promptly
      resolve({ status });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (e) => reject(e));
  });
}

/** execFile (never a shell), killed after timeoutMs; missing binary -> missing. */
function defaultRun(
  cmd: string,
  args: string[],
  timeoutMs: number
): Promise<{ missing: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      if (!err) {
        resolve({ missing: false, stdout: String(stdout ?? '') });
        return;
      }
      const no =
        (err as NodeJS.ErrnoException).code === 'ENOENT' ||
        /ENOENT/i.test(String(err?.message ?? err));
      resolve({ missing: no, stdout: String(stdout ?? '') });
    });
  });
}

/** `tailscale ip -4` -> the first IPv4 in the output. */
export function parseTailscaleIp(stdout: string): string | null {
  const m = (stdout || '').match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
  return m ? m[1] : null;
}

/**
 * `tailscale serve status` -> MagicDNS name + backend port.
 * Real output (tailscale 1.104):
 *   https://cachyos-wonwon.tail73b578.ts.net (tailnet only)
 *   |-- / proxy http://127.0.0.1:47800
 */
export function parseServeStatus(stdout: string): {
  name: string | null;
  backendPort: number | null;
} {
  const s = stdout || '';
  const name = (s.match(/https:\/\/([a-z0-9.-]+\.ts\.net)/i) || [])[1] ?? null;
  const proxy = s.match(/proxy\s+https?:\/\/[^:/\s]+:(\d{1,5})/i);
  return { name, backendPort: proxy ? Number(proxy[1]) : null };
}

export async function runSelfTest(deps: SelfTestDeps): Promise<SelfTestResult> {
  const probe = deps.probe ?? defaultProbe;
  const run = deps.run ?? defaultRun;
  const now = deps.now ?? (() => Date.now());
  const st = deps.status();
  const mode = deps.mode();
  const checks: SelfTestCheck[] = [];
  const urls: SelfTestResult['urls'] = [];

  // 1. our own server state
  checks.push({
    id: 'server',
    ok: st.running,
    detail: st.running
      ? `listening on port ${st.port} (mode ${mode}, ${deps.connected()} open connection(s))`
      : st.error
        ? `not running: ${st.error}`
        : 'not running (Remote access is off in settings)'
  });

  let addrs: RemoteAddressesInfo = { tailscale: [], lan: [], magicDns: null };
  try {
    addrs = await deps.addresses();
  } catch {
    /* diagnostics only: leave the lists empty */
  }

  const tailIp = addrs.tailscale[0] ?? null;

  // 2 + 3: does the server ANSWER, from this machine, over loopback and over
  // the tailnet interface. A rejected/unauthorized status still counts as an
  // answer: it proves the bytes arrived and the server spoke.
  if (!st.running) {
    checks.push({
      id: 'loopback',
      ok: false,
      skipped: true,
      detail: 'skipped: the server is not running'
    });
    checks.push({
      id: 'tailnet-interface',
      ok: false,
      skipped: true,
      detail: 'skipped: the server is not running'
    });
  } else {
    for (const [id, host, label] of [
      ['loopback', '127.0.0.1', 'loopback'],
      ['tailnet-interface', tailIp, 'tailnet interface']
    ] as const) {
      if (!host) {
        checks.push({
          id: id as SelfTestCheck['id'],
          ok: false,
          skipped: true,
          detail:
            id === 'tailnet-interface'
              ? 'no 100.x tailnet address on this machine (is tailscale up?)'
              : 'unavailable'
        });
        continue;
      }
      try {
        const r = await probe(`http://${host}:${st.port}/api/hello`, PROBE_TIMEOUT_MS);
        const answered = r.status > 0 && r.status < 600;
        checks.push({
          id: id as SelfTestCheck['id'],
          ok: answered,
          detail: answered
            ? `${label} ${host}:${st.port} answered HTTP ${r.status}`
            : `${label} ${host}:${st.port} gave no HTTP status`
        });
      } catch (e) {
        checks.push({
          id: id as SelfTestCheck['id'],
          ok: false,
          detail: `${label} ${host}:${st.port} unreachable: ${
            e instanceof Error ? e.message : String(e)
          }`
        });
      }
    }
  }

  // 4. what Tailscale itself says
  let ts: SelfTestTailscale | undefined;
  const ipOut = await run('tailscale', ['ip', '-4'], PROBE_TIMEOUT_MS);
  if (ipOut.missing) {
    checks.push({
      id: 'tailscale-cli',
      ok: false,
      skipped: true,
      detail: 'tailscale not detected on this machine'
    });
    ts = { present: false, note: 'tailscale binary not found' };
  } else {
    const cliIp = parseTailscaleIp(ipOut.stdout);
    ts = { present: true, ip: cliIp ?? undefined };
    checks.push({
      id: 'tailscale-cli',
      ok: !!cliIp,
      detail: cliIp ? `this machine's tailnet address is ${cliIp}` : 'tailscale is up but reported no IPv4'
    });

    const serveOut = await run('tailscale', ['serve', 'status'], PROBE_TIMEOUT_MS);
    const serve = parseServeStatus(serveOut.stdout);
    if (serve.name) {
      ts.serveName = serve.name;
      ts.serveBackendPort = serve.backendPort ?? undefined;
      const mismatch =
        st.running && serve.backendPort !== null && serve.backendPort !== st.port;
      ts.servePortMismatch = mismatch;
      checks.push({
        id: 'tailscale-serve',
        ok: !mismatch,
        detail: mismatch
          ? `tailscale serve forwards / to port ${serve.backendPort}, but Sakuga listens on ${st.port} - ` +
            `run: tailscale serve --bg ${st.port}`
          : serve.backendPort !== null
            ? `serve forwards / to port ${serve.backendPort}; MagicDNS ${serve.name}`
            : `serve is configured for ${serve.name} (no HTTPS backend port reported)`
      });
    } else {
      checks.push({
        id: 'tailscale-serve',
        ok: false,
        skipped: true,
        detail: 'no tailscale serve configuration found (use the http://<tailnet-ip> URL instead)'
      });
    }
  }

  // 5. did traffic reach us and get refused? (masked)
  const rejects = deps.rejections().map((r) => ({
    reason: r.reason,
    ip: maskRemoteAddress(r.ip),
    at: r.at
  }));
  checks.push({
    id: 'rejections',
    ok: rejects.length === 0,
    skipped: rejects.length === 0,
    detail:
      rejects.length === 0
        ? 'no connections have been rejected by the address/host checks'
        : `${rejects.length} rejected connection(s)/request(s); most recent: ${rejects[0].reason} from ${rejects[0].ip}`
  });

  // URLs to try - the README's old advice was the wrong form, so print both.
  if (st.running) {
    if (ts?.serveName) {
      urls.push({
        label: 'Tailscale Serve (HTTPS, no port)',
        url: `https://${ts.serveName}`,
        why: 'tailscale serve terminates TLS on 443 and forwards to this app'
      });
    }
    const ip = tailIp ?? ts?.ip ?? null;
    if (ip) {
      urls.push({
        label: 'Tailnet address (plain HTTP)',
        url: `http://${ip}:${st.port}`,
        why: 'reaches the app directly; needs no tailscale serve at all'
      });
    }
  }

  return {
    at: now(),
    server: {
      running: st.running,
      port: st.port,
      mode,
      error: st.error,
      connections: deps.connected()
    },
    checks,
    tailscale: ts,
    rejections: rejects,
    urls
  };
}
