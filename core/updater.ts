/**
 * App updates from the GitHub Releases of WyrdWonton/Sakuga
 * (electron-updater; the repository holds only release files, never source).
 *
 * Each release carries what the updater reads: `latest.yml` + the Windows
 * installer (+ its .blockmap) and `latest-linux.yml` + the AppImage. The app
 * checks a little after start and every 6 hours, says so in Settings > Updates
 * (and with a notice), downloads only when asked, and restarts into the new
 * version when asked. Library, settings and downloads are in the data folder
 * and are not touched.
 *
 * Where updating is not possible (running from source, a Linux build that is
 * not the AppImage) the status says so instead of offering a button.
 */
import { app } from 'electron';
import type { Logger } from './log/logger';

import type { UpdateStatus } from '../shared/updates';
export type { UpdateStatus, UpdateState } from '../shared/updates';

type Updater = import('electron-updater').AppUpdater;

let updater: Updater | null = null;
let status: UpdateStatus = { state: 'idle', current: '', latest: null, percent: 0, error: '', reason: '', checkedAt: null };
let emit: (s: UpdateStatus) => void = () => {};
let log: Logger | null = null;

function set(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch };
  emit(status);
}

/** Why this copy cannot update itself, or '' when it can. */
export function unsupportedReason(env: NodeJS.ProcessEnv, platform: string, packaged: boolean): string {
  if (env.SAKUGA_UPDATE_URL) return ''; // a test feed
  if (!packaged) return 'This copy runs from source; update it from there.';
  if (platform === 'win32') return '';
  if (platform === 'linux') return env.APPIMAGE ? '' : 'Updates work in the AppImage build; this copy is not the AppImage.';
  return 'Updates are not available on this system.';
}

/** Short words for an update error (network, no release yet, …). */
export function errorWords(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/404|Cannot find latest|No published versions|latest\.yml|latest-linux\.yml/i.test(m)) return 'No release is published yet.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|net::ERR|getaddrinfo|network/i.test(m)) return 'Could not reach GitHub. Check the connection and try again.';
  if (/sha512|checksum/i.test(m)) return 'The download did not match its checksum; try again.';
  return m.split('\n')[0].slice(0, 200);
}

export function initUpdater(opts: { logger: Logger; onStatus: (s: UpdateStatus) => void }): void {
  log = opts.logger;
  emit = opts.onStatus;
  status = { ...status, current: app.getVersion() };
  const reason = unsupportedReason(process.env, process.platform, app.isPackaged);
  if (reason) {
    set({ state: 'unsupported', reason });
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
  updater = autoUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = {
    info: (m: unknown) => log?.info('update', String(m)),
    warn: (m: unknown) => log?.warn('update', String(m)),
    error: (m: unknown) => log?.warn('update', String(m)),
    debug: () => {}
  };
  if (process.env.SAKUGA_UPDATE_URL) {
    // tests only: a local feed with the same files a release carries
    autoUpdater.setFeedURL({ provider: 'generic', url: process.env.SAKUGA_UPDATE_URL });
    autoUpdater.forceDevUpdateConfig = !app.isPackaged;
  }
  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: '' }));
  autoUpdater.on('update-not-available', () => set({ state: 'none', checkedAt: Date.now(), latest: null }));
  autoUpdater.on('update-available', (info) => set({ state: 'available', latest: String(info.version), checkedAt: Date.now() }));
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(Number(p.percent) || 0) }));
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', latest: String(info.version), percent: 100 }));
  autoUpdater.on('error', (e) => {
    log?.warn('update', 'update failed', { error: e instanceof Error ? e.message : String(e) });
    set({ state: 'error', error: errorWords(e) });
  });
  // a quiet check shortly after start, then every 6 hours
  setTimeout(() => void checkForUpdates(), 15_000);
  setInterval(() => void checkForUpdates(), 6 * 60 * 60 * 1000);
}

export function updateStatus(): UpdateStatus {
  return status;
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!updater || status.state === 'downloading' || status.state === 'ready') return status;
  try {
    await updater.checkForUpdates();
  } catch (e) {
    set({ state: 'error', error: errorWords(e) });
  }
  return status;
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  if (!updater) return status;
  if (status.state !== 'available' && status.state !== 'error') return status;
  try {
    set({ state: 'downloading', percent: 0, error: '' });
    await updater.downloadUpdate();
  } catch (e) {
    set({ state: 'error', error: errorWords(e) });
  }
  return status;
}

/** Restart into the downloaded version. */
export function installUpdate(): void {
  if (!updater || status.state !== 'ready') return;
  // isSilent: the Windows installer runs without its window; forceRunAfter: open again
  setImmediate(() => updater!.quitAndInstall(true, true));
}
