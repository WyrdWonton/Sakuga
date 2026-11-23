/**
 * Address collection for the Settings > Remote access panel.
 * Main process only: reads os.networkInterfaces() and (when a Tailscale
 * address is present) optionally runs `tailscale status --json` with a 2 s
 * timeout to read the MagicDNS name. Failures are ignored — a missing
 * MagicDNS name is not an error.
 */
import { execFile } from 'node:child_process';
import os from 'node:os';
import type { RemoteAddressesInfo } from '../../shared/ipc';
import { classifyRemoteAddresses, magicDnsFromTailscaleStatus } from '../../shared/remote-addr';

const TAILSCALE_STATUS_TIMEOUT_MS = 2000;

function tailscaleMagicDns(): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null): void => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    execFile(
      'tailscale',
      ['status', '--json'],
      { timeout: TAILSCALE_STATUS_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => {
        if (err) return finish(null);
        finish(magicDnsFromTailscaleStatus(stdout ?? ''));
      }
    );
  });
}

export async function collectRemoteAddresses(): Promise<RemoteAddressesInfo> {
  const { tailscale, lan } = classifyRemoteAddresses(
    os.networkInterfaces()
  );
  let magicDns: string | null = null;
  if (tailscale.length > 0) {
    magicDns = await tailscaleMagicDns();
  }
  return { tailscale, lan, magicDns };
}
