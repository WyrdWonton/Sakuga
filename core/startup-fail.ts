/**
 * Fatal startup reporting, shared by core/boot.ts (errors
 * while loading main) and core/main.ts (errors while starting).
 */
import { app, dialog } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startupDialogText, writeStartupReport } from './startup-guard';

let failed = false;

/** Report a fatal startup error once, then quit. */
export function failStartup(err: unknown): void {
  if (failed) return;
  failed = true;
  const dirs: string[] = [];
  const override = process.env.SAKUGA_DATA_DIR;
  try {
    dirs.push(path.join(override || path.join(app.getPath('appData'), 'Sakuga'), 'logs'));
  } catch {
    /* appData unavailable */
  }
  dirs.push(os.tmpdir());
  const file = writeStartupReport(err, {
    dirs,
    mkdir: (d) => fs.mkdirSync(d, { recursive: true }),
    writeFile: (f, t) => fs.writeFileSync(f, t, 'utf8'),
    now: () => new Date(),
    versions: { sakuga: app.getVersion(), electron: process.versions.electron, node: process.versions.node },
    platform: `${process.platform} ${process.arch}`
  });
  const show = (): void => {
    try {
      dialog.showErrorBox('Sakuga could not start', startupDialogText(err, file));
    } catch {
      /* no dialog available (headless) */
    }
    app.exit(1);
  };
  if (app.isReady()) show();
  else void app.whenReady().then(show);
}

