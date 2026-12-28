/**
 * Manga IPC. Everything the manga pages and the reader ask the main
 * process for. Kept out of core/ipc.ts so the anime and manga halves stay
 * apart: these handlers only ever touch `ctx.mangaById` (manga sources),
 * `db/manga.ts` (manga tables) and `ctx.mangaCache` (manga images).
 *
 * Images (covers and pages) are returned as `mangacache://<hash>` links; the
 * phone client turns them into `/mcache/<hash>` (ui/manga/img.ts).
 */
import { asUserCall } from './anilist/client';
import { ipcMain } from 'electron';
import { isExtensionError } from '../shared/extension-api';
import { sanitizeMangaPrefs, type MangaPrefs } from '../shared/manga-api';
import type { LibraryStatus } from '../db/db';
import {
  addManga,
  getMangaEntry,
  getMangaProgress,
  getMangaProgressForEntry,
  saveMangaProgress,
  setMangaChapterRead
} from '../db/manga';
import { loadSettings } from './settings';
import { toEntryInfo, backfillVariantsForList, type AppContext } from './ipc';
import type { LoadedMangaExtension } from './extensions/loader';
import { readUserRegistry } from './extensions/user-extensions';
import { findMangaRows } from './manga-find';

export function prefsOf(ctx: AppContext): MangaPrefs {
  const s = loadSettings(ctx.dataDirPath);
  return sanitizeMangaPrefs({ languages: s.mangaLanguages, adult: s.mangaAdult });
}

function source(ctx: AppContext, id: unknown): LoadedMangaExtension {
  const ext = ctx.mangaById.get(String(id ?? ''));
  if (!ext) throw new Error('This manga source is not loaded.');
  return ext;
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v === '' || v.length > 400) throw new Error(`bad ${name}`);
  return v;
}

function img(ctx: AppContext, url: string, key?: string, headers?: Record<string, string>): string {
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) return url;
  if (!ctx.mangaCache) return url;
  // a source whose images require a Referer (MangaK) states it per page; the
  // cache sends it when it fetches, exactly as the downloader already does.
  const referer = headers?.Referer ?? headers?.referer;
  return ctx.mangaCache.urlFor(url, key, typeof referer === 'string' && referer ? referer : undefined);
}

const posInt = (v: unknown): number | null => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

export function registerMangaIpc(ctx: AppContext): void {
  // Every manga source the app knows: loaded ones, and switched-off or
  // broken ones from the registry (so the Sources page can turn them back on).
  ipcMain.handle('manga:sources', () => {
    const userList = readUserRegistry(ctx.dataDirPath);
    const user = new Set(userList.map((m) => m.id));
    const fromRepo = new Set(userList.filter((m) => m.repo).map((m) => m.id));
    const out = ctx.mangaLoaded.map((m) => ({
      userInstalled: user.has(m.metadata.id),
      fromRepo: fromRepo.has(m.metadata.id),
      id: m.metadata.id,
      name: m.metadata.name,
      version: String(m.metadata.version ?? ''),
      baseUrl: m.metadata.baseUrl,
      hasLatest: typeof m.getLatest === 'function',
      enabled: true,
      loadError: undefined as string | undefined
    }));
    for (const reg of ctx.registry) {
      if (reg.kind !== 'manga' || ctx.mangaById.has(reg.folder)) continue;
      out.push({
        userInstalled: user.has(reg.folder),
        fromRepo: fromRepo.has(reg.folder),
        id: reg.folder,
        name: reg.name || reg.folder,
        version: reg.version || '',
        baseUrl: '',
        hasLatest: false,
        enabled: reg.enabled,
        loadError: ctx.failures[reg.folder]
      });
    }
    return out;
  });

  // Covers stay raw http links: the renderer asks `covers:url`, which sends a
  // manga source's images through the manga cache (core/ipc.ts).
  const entries = (list: Array<{ id: string; title: string; url: string; cover: string; anilistId?: number | null }>) =>
    list.map((e) => ({ id: e.id, title: e.title, url: e.url, cover: e.cover, anilistId: posInt(e.anilistId) }));

  ipcMain.handle('manga:search', async (_e, sourceId: unknown, query: unknown, page: unknown) => {
    const ext = source(ctx, sourceId);
    const r = await ext.search(String(query ?? '').slice(0, 200), Math.max(1, Number(page) || 1), prefsOf(ctx));
    if (isExtensionError(r)) throw new Error(r.message);
    return entries(r);
  });

  ipcMain.handle('manga:latest', async (_e, sourceId: unknown, page: unknown) => {
    const ext = source(ctx, sourceId);
    if (!ext.getLatest) return [];
    const r = await ext.getLatest(Math.max(1, Number(page) || 1), prefsOf(ctx));
    if (isExtensionError(r)) throw new Error(r.message);
    return entries(r);
  });

  ipcMain.handle('manga:details', async (_e, sourceId: unknown, mangaId: unknown) => {
    const ext = source(ctx, sourceId);
    const id = str(mangaId, 'manga id');
    const r = await ext.getDetails(id, prefsOf(ctx));
    if (isExtensionError(r)) throw new Error(r.message);
    let entry = getMangaEntry(ext.metadata.id, id);
    // An entry learns the ids its source states (the add's own rule: a title
    // another entry already claims is not taken).
    if (entry && (r.anilistId || r.malId)) {
      addManga({ sourceId: ext.metadata.id, mangaId: id, title: r.title, cover: r.cover, anilistId: r.anilistId ?? null, malId: r.malId ?? null });
      entry = getMangaEntry(ext.metadata.id, id);
    }
    return {
      ...r,
      cover: r.cover,
      coverRaw: r.cover,
      library: entry ? toEntryInfo(entry) : null
    };
  });

  ipcMain.handle('manga:chapters', async (_e, sourceId: unknown, mangaId: unknown) => {
    const ext = source(ctx, sourceId);
    const id = str(mangaId, 'manga id');
    const r = await ext.getChapters(id, prefsOf(ctx));
    if (isExtensionError(r)) throw new Error(r.message);
    const progress: Record<string, { page: number; pageCount: number; completed: boolean }> = {};
    for (const p of getMangaProgress(ext.metadata.id, id)) {
      progress[p.chapter_id] = { page: p.page, pageCount: p.page_count, completed: p.completed };
    }
    return { chapters: r, progress };
  });

  ipcMain.handle('manga:pages', async (_e, sourceId: unknown, chapterId: unknown) => {
    const ext = source(ctx, sourceId);
    const r = await ext.getPages(str(chapterId, 'chapter id'), prefsOf(ctx));
    if (isExtensionError(r)) throw new Error(r.message);
    return r.pages.map((p) => ({ src: img(ctx, p.url, p.key, p.headers) }));
  });

  ipcMain.handle('manga:library:get', async (_e, sourceId: unknown, mangaId: unknown) => {
    const r = getMangaEntry(str(sourceId, 'source'), str(mangaId, 'manga id'));
    if (!r) return null;
    // matched manga entries get their AniList title variants once (the
    // title-language setting), like the anime library handlers.
    if (r.anilist_id !== null && r.title_variants_at === null)
      await backfillVariantsForList(ctx, 'manga');
    return toEntryInfo(r);
  });

  // One entry per AniList title: adding a second source's row joins the entry.
  ipcMain.handle(
    'manga:library:add',
    (_e, p: { sourceId: unknown; mangaId: unknown; title: unknown; cover: unknown; status?: unknown; anilistId?: unknown; malId?: unknown; totalChapters?: unknown }) => {
      const sourceId = str(p?.sourceId, 'source');
      source(ctx, sourceId);
      const r = addManga({
        sourceId,
        mangaId: str(p?.mangaId, 'manga id'),
        title: String(p?.title ?? '').slice(0, 400),
        cover: typeof p?.cover === 'string' && /^https?:\/\//.test(p.cover) ? p.cover : '',
        status: typeof p?.status === 'string' ? (p.status as LibraryStatus) : undefined,
        anilistId: posInt(p?.anilistId),
        malId: posInt(p?.malId),
        totalChapters: posInt(p?.totalChapters)
      });
      return { added: !r.alreadyInLibrary, libraryId: r.libraryId, alreadyInLibrary: r.alreadyInLibrary, joinedExisting: r.joinedExisting, anilistId: r.anilistId };
    }
  );

  // "Where to read" on a title page (core/manga-find.ts).
  ipcMain.handle('manga:find', async (_e, anilistId: unknown, names: unknown, refresh: unknown) => {
    const id = posInt(anilistId);
    if (id === null) throw new Error('A manga title needs its AniList id.');
    const list = Array.isArray(names) ? names.map((n) => String(n ?? '').slice(0, 300)).slice(0, 8) : [];
    // a person is waiting on this title page: its AniList lookups go first
    return await asUserCall(() => findMangaRows({ anilistId: id, names: list, sources: ctx.mangaLoaded, prefs: prefsOf(ctx), refresh: refresh === true }));
  });

  // Chapters read / in progress under an entry, by chapter number (any row).
  ipcMain.handle('manga:title:progress', (_e, libraryId: unknown) => {
    const id = posInt(libraryId);
    return id === null ? {} : getMangaProgressForEntry(id);
  });

  ipcMain.handle(
    'manga:progress:save',
    (_e, p: { sourceId: unknown; mangaId: unknown; chapterId: unknown; chapterNumber: unknown; chapterLabel: unknown; page: unknown; pageCount: unknown; completed: unknown }) => {
      const n = Number(p?.chapterNumber);
      saveMangaProgress({
        sourceId: str(p?.sourceId, 'source'),
        mangaId: str(p?.mangaId, 'manga id'),
        chapterId: str(p?.chapterId, 'chapter id'),
        chapterNumber: p?.chapterNumber === null || !Number.isFinite(n) ? null : n,
        chapterLabel: String(p?.chapterLabel ?? '').slice(0, 200),
        page: Number(p?.page) || 0,
        pageCount: Number(p?.pageCount) || 0,
        completed: p?.completed === true
      });
      if (p?.completed === true) void ctx.downloads?.auto.kick();
    }
  );

  ipcMain.handle('manga:chapter:read', (_e, sourceId: unknown, mangaId: unknown, chapterId: unknown, chapterNumber: unknown, read: unknown) => {
    const n = Number(chapterNumber);
    setMangaChapterRead(str(sourceId, 'source'), str(mangaId, 'manga id'), str(chapterId, 'chapter id'), Number.isFinite(n) ? n : null, read !== false);
    if (read !== false) void ctx.downloads?.auto.kick();
  });

  ipcMain.handle('manga:cache:info', () => ctx.mangaCache?.info() ?? { sizeBytes: 0, fileCount: 0, capBytes: 0 });
  ipcMain.handle('manga:cache:clear', () => ctx.mangaCache?.clear() ?? 0);
}
