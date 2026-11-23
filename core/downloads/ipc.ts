/**
 * Downloads IPC. Every channel is also allowed for paired phones
 * (core/remote/policy.ts) except adding folders, which needs the computer's
 * folder picker.
 */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { DownloadService } from './service';
import type { DownloadMedia, DownloadRequest } from '../../shared/downloads';

const media = (m: unknown): DownloadMedia | null => (m === 'anime' || m === 'manga' ? m : null);

export function registerDownloadIpc(svc: DownloadService): void {
  ipcMain.handle('downloads:list', (_e, m: unknown) => svc.snapshot(media(m)));
  ipcMain.handle('downloads:for', (_e, m: unknown, anilistId: unknown) => {
    const id = Number(anilistId);
    const md = media(m);
    if (!md || !Number.isInteger(id) || id <= 0) return [];
    return svc.forTitle(md, id);
  });
  ipcMain.handle('downloads:add', (_e, req: unknown) => svc.add((req ?? {}) as DownloadRequest));
  ipcMain.handle('downloads:job', (_e, action: unknown, id: unknown) => {
    const n = Number(id);
    if (!Number.isInteger(n)) throw new Error('bad job id');
    switch (action) {
      case 'pause':
        return svc.manager.pause(n);
      case 'resume':
        return svc.manager.resume(n);
      case 'retry':
        return svc.manager.retry(n);
      case 'cancel':
        return svc.manager.cancel(n);
      default:
        throw new Error('unknown action');
    }
  });
  ipcMain.handle('downloads:switch', (_e, id: unknown, to: unknown) => {
    const n = Number(id);
    const t = (to ?? {}) as { sourceId?: unknown; animeId?: unknown; episodeId?: unknown };
    if (!Number.isInteger(n) || typeof t.sourceId !== 'string' || typeof t.animeId !== 'string' || typeof t.episodeId !== 'string') throw new Error('bad switch');
    if (t.sourceId === 'local') throw new Error('That is already a download.');
    svc.manager.switchSource(n, { sourceId: t.sourceId.slice(0, 100), animeId: t.animeId.slice(0, 400), episodeId: t.episodeId.slice(0, 400) });
  });
  ipcMain.handle('downloads:all', (_e, action: unknown) => {
    if (action === 'pause') return svc.manager.pauseAll();
    if (action === 'resume') return svc.manager.resumeAll();
    if (action === 'clear') return svc.manager.clearFinished();
    throw new Error('unknown action');
  });
  ipcMain.handle('downloads:delete', (_e, p: unknown) => svc.remove((p ?? {}) as { titleId: string; keys?: string[]; watchedOnly?: boolean; all?: boolean }));
  ipcMain.handle('downloads:folders:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = win
      ? await dialog.showOpenDialog(win, { title: 'Choose a download folder', properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ title: 'Choose a download folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    svc.addFolder(r.filePaths[0]);
    return r.filePaths[0];
  });
  ipcMain.handle('downloads:folders:set', (_e, folders: unknown, def: unknown) => {
    svc.setFolders(Array.isArray(folders) ? folders.map(String) : [], typeof def === 'string' ? def : null);
  });
  ipcMain.handle('downloads:settings', (_e, patch: unknown) => svc.setSettings((patch ?? {}) as never));
  ipcMain.handle('downloads:rule:get', (_e, m: unknown, sourceId: unknown, animeId: unknown) =>
    svc.ruleOf(m === 'manga' ? 'manga' : 'anime', String(sourceId ?? ''), String(animeId ?? ''))
  );
  ipcMain.handle('downloads:rule:set', (_e, input: unknown) => svc.setRule((input ?? {}) as never));
  ipcMain.handle('downloads:rule:remove', (_e, id: unknown) => svc.dropRule(Number(id)));
  ipcMain.handle('downloads:auto:pause', (_e, paused: unknown) => svc.setAutoPaused(paused === true));
  ipcMain.handle('downloads:rescan', () => {
    svc.rescan();
    return svc.snapshot(null);
  });
}
