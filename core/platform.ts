/**
 * The ONLY module that knows OS-specific things (data directory per OS,
 * anything else platform-dependent that comes up). Every other module calls
 * into here.
 *
 * Testability: the functions take an explicit PlatformEnv (platform name,
 * env vars, home dir) so the path logic can be exercised for all OSes on
 * any machine. currentEnv() reads the real process.
 */
import os from 'node:os';
import path from 'node:path';

import { spawn } from 'node:child_process';
export type PlatformName = 'linux' | 'darwin' | 'win32';

export interface PlatformEnv {
  platform: PlatformName;
  env: Record<string, string | undefined>;
  homedir: string;
}

export function currentEnv(): PlatformEnv {
  const p = process.platform;
  return {
    platform: (p === 'darwin' || p === 'win32' ? p : 'linux') as PlatformName,
    env: process.env,
    homedir: os.homedir()
  };
}

/**
 * Per-OS base directory that holds application data dirs:
 *  - Linux:   $XDG_CONFIG_HOME or ~/.config
 *  - macOS:   ~/Library/Application Support
 *  - Windows: %APPDATA% (falls back to %USERPROFILE%/AppData/Roaming)
 */
export function baseDataDir(p: PlatformEnv): string {
  switch (p.platform) {
    case 'darwin':
      return path.join(p.homedir, 'Library', 'Application Support');
    case 'win32':
      return (
        p.env.APPDATA ||
        path.join(p.env.USERPROFILE || p.homedir, 'AppData', 'Roaming')
      );
    case 'linux':
    default:
      return p.env.XDG_CONFIG_HOME || path.join(p.homedir, '.config');
  }
}

/** Default app data dir: <base>/Sakuga (SAKUGA_DATA_DIR overrides). */
export function dataDir(p: PlatformEnv): string {
  const override = p.env.SAKUGA_DATA_DIR;
  if (override) return override;
  return path.join(baseDataDir(p), 'Sakuga');
}

/** Legacy (pre-rename) data dir: <base>/WonWonAnime. */
export function legacyDataDir(p: PlatformEnv): string {
  return path.join(baseDataDir(p), 'WonWonAnime');
}

/**
 * OS file-manager launch command. The only place the app knows how to open a
 * folder on disk (Electron's shell.openPath is not used so this stays testable
 * without an electron import).
 */
export function fileManagerCommand(
  platform: PlatformName,
  dir: string
): [string, string[]] {
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', dir]];
  if (platform === 'darwin') return ['open', [dir]];
  return ['xdg-open', [dir]];
}

export function openInFileManager(dir: string): void {
  const [cmd, args] = fileManagerCommand(currentEnv().platform, dir);
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

/**
 * What the OS needs for a tray/status area. Used in log
 * messages when the tray cannot be created; the only place the app
 * describes per-OS tray requirements.
 */
export function traySupportHint(platform: PlatformName): string {
  if (platform === 'darwin') return 'macOS menu bar must be available';
  if (platform === 'win32')
    return 'Windows notification area must be available';
  return 'Linux needs a StatusNotifier host (e.g. a GNOME tray extension)';
}
