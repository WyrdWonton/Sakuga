/**
 * Downloads in the running app: the index, the queue, the `local`
 * source, and the IPC the Downloads page, the title page, the player and the
 * phone call.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  formatBytes,
  type DownloadAudio,
  type DownloadMedia,
  type DownloadRequest,
  type PlayChoice,
  type QualityPref,
  type RecordItem
} from '../../shared/downloads';
import { libraryIdFor, watchedNumbers, type DownloadJob } from '../../db/downloads';
import { attachAlias } from '../../db/db';
import type { Stream } from '../../shared/extension-api';
import type { LoadedExtension, LoadedMangaExtension } from '../extensions/loader';
import { DownloadIndex, removeItems, isReachable } from './records';
import { DownloadManager } from './manager';
import { LOCAL_ID, localAnimeSource, localMangaSource, mediaUrl, titleKeyOf } from './local-source';
import type { DlFetch } from './fetchers';
import type { SettingsData } from '../../shared/ipc';

export interface DownloadSettings {
  folders: string[];
  defaultFolder: string | null;
  concurrency: number;
  quality: QualityPref;
  audio: DownloadAudio | null;
  playChoice: PlayChoice;
}

export function downloadSettingsOf(s: SettingsData): DownloadSettings {
  const folders = Array.isArray(s.downloadFolders) ? s.downloadFolders.filter((f) => typeof f === 'string' && path.isAbsolute(f)) : [];
  const def = typeof s.downloadDefaultFolder === 'string' && folders.includes(s.downloadDefaultFolder) ? s.downloadDefaultFolder : (folders[0] ?? null);
  const q = s.downloadQuality;
  return {
    folders,
    defaultFolder: def,
    concurrency: Math.max(1, Math.min(3, Number(s.downloadConcurrency) || 2)),
    quality: q === '1080p' || q === '720p' || q === '480p' ? q : 'highest',
    audio: s.downloadAudio === 'sub' || s.downloadAudio === 'dub' ? s.downloadAudio : null,
    playChoice: s.downloadPlayChoice === 'download' || s.downloadPlayChoice === 'stream' ? s.downloadPlayChoice : 'ask'
  };
}

export interface DownloadServiceDeps {
  dataDir: string;
  settings(): SettingsData;
  saveSettings(next: SettingsData): void;
  anime(id: string): LoadedExtension | undefined;
  /** the stream to download (site-player servers go through the resolver) */
  streamFor?(sourceId: string, serverId: string): Promise<Stream | { error: true; message: string }>;
  manga(id: string): LoadedMangaExtension | undefined;
  learnedServers(): string[];
  /** the app session's fetch (plain), and a capture partition's for resolved streams */
  netFetch: DlFetch;
  partitionFetch(url: string): DlFetch | null;
  /** the header rules every source declared, applied to one URL (core/media-headers) */
  planFor(url: string): { remove: string[]; set: Record<string, string> } | null;
  emit(channel: string, payload: unknown): void;
  log(msg: string, data?: Record<string, unknown>): void;
}

export class DownloadService {
  readonly index: DownloadIndex;
  readonly manager: DownloadManager;
  readonly localAnime: LoadedExtension;
  readonly localManga: LoadedMangaExtension;

  constructor(private readonly d: DownloadServiceDeps) {
    this.index = new DownloadIndex(secretOf(d.dataDir));
    this.localAnime = localAnimeSource(() => this.index);
    this.localManga = localMangaSource(() => this.index);
    this.manager = new DownloadManager({
      getServers: async (src, ep) => {
        const ext = this.d.anime(src);
        if (!ext) return { error: true, message: `the source "${src}" is not installed or is off` };
        return (await ext.getServers(ep)) as never;
      },
      getStream: async (src, id) => {
        if (this.d.streamFor) return (await this.d.streamFor(src, id)) as never;
        const ext = this.d.anime(src);
        if (!ext) return { error: true, message: `the source "${src}" is not installed or is off` };
        return (await ext.getStream(id)) as never;
      },
      getPages: async (src, ch) => {
        const ext = this.d.manga(src);
        if (!ext) return { error: true, message: `the source "${src}" is not installed or is off` };
        const r = await ext.getPages(ch, { languages: ['en'] } as never);
        if ((r as { error?: boolean }).error) return r as never;
        const referer = ext.metadata.baseUrl ? ext.metadata.baseUrl.replace(/\/?$/, '/') : '';
        return (r as { pages: Array<{ url: string }> }).pages.map((p) => ({ url: p.url, headers: (referer ? { Referer: referer } : {}) as Record<string, string> }));
      },
      fetchFor: (src, stream) => this.fetchFor(src, stream),
      learnedServers: () => this.d.learnedServers(),
      concurrency: () => downloadSettingsOf(this.d.settings()).concurrency,
      alreadyHave: (r) => this.have(r.media, r.anilistId, r.sourceId, r.animeId, r.number, r.audio),
      onFinished: (job, dir, item) => this.finished(job, dir, item),
      onChange: () => this.d.emit('downloads:changed', null),
      log: (m, data) => this.d.log(m, data)
    });
  }

  start(): void {
    this.rescan();
    this.manager.start();
  }

  stop(): void {
    this.manager.stop();
  }

  settings(): DownloadSettings {
    return downloadSettingsOf(this.d.settings());
  }

  rescan(): void {
    const s = this.settings();
    this.index.scan(s.folders, s.defaultFolder);
  }

  private fetchFor(sourceId: string, stream: Stream | null): DlFetch {
    const base = (stream?.resolved && this.d.partitionFetch(stream.url)) || this.d.netFetch;
    void sourceId;
    return (url, init) => {
      const plan = this.d.planFor(url);
      const headers: Record<string, string> = { ...init.headers };
      if (plan) {
        for (const [k, v] of Object.entries(plan.set)) headers[k] = v;
        for (const k of plan.remove) {
          for (const h of Object.keys(headers)) if (h.toLowerCase() === k) delete headers[h];
        }
      }
      return base(url, { ...init, headers });
    };
  }

  private have(media: DownloadMedia, anilistId: number | null, sourceId: string, animeId: string, n: number, audio: DownloadAudio | null): boolean {
    for (const e of this.index.titles) {
      if (e.title.media !== media) continue;
      const same = anilistId ? e.title.anilistId === anilistId : e.title.items.some((i) => i.origin?.sourceId === sourceId && i.origin.animeId === animeId);
      if (!same) continue;
      if (e.title.items.some((i) => i.present && i.number === n && (audio === null || i.audio === null || i.audio === audio))) return true;
    }
    return false;
  }

  /** A download finished: rescan, and make Downloads one of the title's source rows. */
  private finished(job: DownloadJob, _dir: string, _item: RecordItem): void {
    this.rescan();
    if (job.anilistId) {
      const lib = libraryIdFor(job.media, job.anilistId);
      if (lib !== null) {
        try {
          attachAlias(lib, LOCAL_ID, `a${job.anilistId}`, job.title, '', 'user', 1);
        } catch (e) {
          this.d.log('download: linking the title failed', { error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
    this.d.emit('downloads:changed', null);
  }

  // ---------------------------------------------------------------- IPC answers

  snapshot(media: DownloadMedia | null): unknown {
    const titles = this.index.titles
      .filter((e) => !media || e.title.media === media)
      .map((e) => {
        const watched = e.title.anilistId ? watchedNumbers(e.title.media, e.title.anilistId) : new Set<number>();
        return {
          ...e.title,
          key: titleKeyOf(e),
          cover: mediaUrl(e.title.coverId),
          items: e.title.items.map((i) => ({ ...i, watched: watched.has(i.number) }))
        };
      });
    const s = this.settings();
    return {
      jobs: this.manager.list().filter((j) => !media || j.media === media),
      titles,
      folders: this.index.folders,
      total: this.index.folders.reduce((a, f) => a + f.used, 0),
      settings: s
    };
  }

  /** The downloaded items of one AniList title (title page, play choice). */
  forTitle(media: DownloadMedia, anilistId: number): Array<{ id: string; number: number; audio: DownloadAudio | null; quality: string; key: string }> {
    return this.index.forAnilist(media, anilistId).map(({ entry, item }) => ({ id: item.id, number: item.number, audio: item.audio, quality: item.quality, key: titleKeyOf(entry) }));
  }

  add(req: DownloadRequest): { added: number; skipped: number; folder: string } {
    const s = this.settings();
    const folder = req.folder && s.folders.includes(req.folder) ? req.folder : s.defaultFolder;
    if (!folder) throw new Error('Choose a download folder first (Downloads page, Folders).');
    if (!isReachable(folder)) throw new Error(`The download folder is not reachable: ${folder}`);
    if (req.media === 'anime' ? !this.d.anime(req.sourceId) : !this.d.manga(req.sourceId)) throw new Error('That source is not installed or is turned off.');
    if (req.sourceId === LOCAL_ID) throw new Error('That is already a download.');
    const items = (Array.isArray(req.items) ? req.items : [])
      .filter((i) => i && typeof i.episodeId === 'string' && Number.isFinite(Number(i.number)))
      .slice(0, 2000)
      .map((i) => ({ episodeId: String(i.episodeId).slice(0, 400), number: Number(i.number) }));
    const clean: DownloadRequest = {
      media: req.media === 'manga' ? 'manga' : 'anime',
      sourceId: String(req.sourceId).slice(0, 100),
      animeId: String(req.animeId).slice(0, 400),
      title: String(req.title || 'Untitled').slice(0, 300),
      anilistId: Number.isInteger(req.anilistId) && Number(req.anilistId) > 0 ? Number(req.anilistId) : null,
      cover: typeof req.cover === 'string' && /^https?:\/\//.test(req.cover) ? req.cover : '',
      items,
      audio: req.audio === 'sub' || req.audio === 'dub' ? req.audio : s.audio,
      quality: req.quality === '1080p' || req.quality === '720p' || req.quality === '480p' || req.quality === 'highest' ? req.quality : s.quality,
      folder
    };
    return { ...this.manager.add(clean, folder), folder };
  }

  /** Delete episodes/chapters (or a whole title, or its watched ones). */
  remove(p: { titleId: string; keys?: string[]; watchedOnly?: boolean; all?: boolean }): { removed: number; freed: string } {
    const e = this.index.titleById(String(p.titleId));
    if (!e) throw new Error('That download is not listed any more.');
    let keys: string[];
    if (p.all) keys = e.record.items.map((i) => i.key);
    else if (p.watchedOnly) {
      const w = e.title.anilistId ? watchedNumbers(e.title.media, e.title.anilistId) : new Set<number>();
      keys = e.record.items.filter((i) => w.has(i.number)).map((i) => i.key);
    } else keys = (p.keys ?? []).map(String);
    const freed = keys.length ? removeItems(e.dir, keys) : 0;
    this.rescan();
    this.d.emit('downloads:changed', null);
    return { removed: keys.length, freed: formatBytes(freed) };
  }

  setFolders(folders: string[], defaultFolder: string | null): void {
    const s = this.d.settings();
    const clean = [...new Set(folders.filter((f) => typeof f === 'string' && path.isAbsolute(f)))].slice(0, 20);
    this.d.saveSettings({ ...s, downloadFolders: clean, downloadDefaultFolder: defaultFolder && clean.includes(defaultFolder) ? defaultFolder : (clean[0] ?? null) });
    this.rescan();
    this.d.emit('downloads:changed', null);
  }

  addFolder(folder: string): void {
    if (!path.isAbsolute(folder)) throw new Error('Not a folder path.');
    fs.mkdirSync(folder, { recursive: true });
    const s = this.settings();
    this.setFolders([...s.folders, folder], s.defaultFolder ?? folder);
  }

  setSettings(patch: Partial<DownloadSettings>): void {
    const s = this.d.settings();
    const next = { ...s };
    if (patch.concurrency !== undefined) next.downloadConcurrency = Math.max(1, Math.min(3, Number(patch.concurrency) || 2));
    if (patch.quality !== undefined) next.downloadQuality = patch.quality;
    if (patch.audio !== undefined) next.downloadAudio = patch.audio ?? 'none';
    if (patch.playChoice !== undefined) next.downloadPlayChoice = patch.playChoice;
    this.d.saveSettings(next);
    this.d.emit('downloads:changed', null);
  }
}

/** A per-install secret for the opaque file ids (stable across restarts). */
function secretOf(dataDir: string): string {
  const f = path.join(dataDir, 'downloads-secret');
  try {
    const s = fs.readFileSync(f, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch {
    /* first run */
  }
  const s = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(f, s, { mode: 0o600 });
  } catch {
    /* kept for this run */
  }
  return s;
}
