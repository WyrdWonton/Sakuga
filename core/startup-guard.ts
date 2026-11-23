/**
 * a failed start says what happened and where the details
 * are, instead of Electron's raw "A JavaScript error occurred in the main
 * process" stack box.
 *
 * Pure (no electron import): the writer, the clock and the directories are
 * injected, so tests/startup-guard.test.ts drives it offline. core/boot.ts and
 * core/main.ts pass the real ones.
 */
import path from 'node:path';

export interface StartupReportDeps {
  /** Candidate directories for the report, best first (data dir logs, temp). */
  dirs: string[];
  mkdir(dir: string): void;
  writeFile(file: string, text: string): void;
  now(): Date;
  versions: Record<string, string | undefined>;
  platform: string;
}

export const STARTUP_LOG_NAME = 'startup-error.log';

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.stack || `${err.name}: ${err.message}`;
  return String(err);
}

/** First line of the error, short enough for a dialog. */
export function errorHeadline(err: unknown): string {
  const first = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).split('\n')[0];
  return first.length > 300 ? `${first.slice(0, 297)}...` : first;
}

/** Writes the report into the first directory that accepts it; returns the
 *  file path, or null when no directory could be written. Never throws. */
export function writeStartupReport(err: unknown, deps: StartupReportDeps): string | null {
  const text = [
    `Sakuga could not start (${deps.now().toISOString()})`,
    `platform: ${deps.platform}`,
    `versions: ${Object.entries(deps.versions)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}`,
    '',
    errorText(err),
    ''
  ].join('\n');
  for (const dir of deps.dirs) {
    try {
      deps.mkdir(dir);
      const file = path.join(dir, STARTUP_LOG_NAME);
      deps.writeFile(file, text);
      return file;
    } catch {
      /* try the next directory */
    }
  }
  return null;
}

/** The dialog body shown to the user. */
export function startupDialogText(err: unknown, reportPath: string | null): string {
  return [
    errorHeadline(err),
    '',
    reportPath
      ? `The details were saved to:\n${reportPath}\n\nPlease include that file when you report this.`
      : 'The details could not be saved to disk.'
  ].join('\n');
}
