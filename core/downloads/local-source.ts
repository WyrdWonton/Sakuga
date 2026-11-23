/**
 * Downloads as an app-internal source, id `local`.
 *
 * It answers the same methods as an extension, from the download records, so
 * the player, resume, next-episode, subtitles, Anime4K and the manga reader
 * treat a download like any direct source. It is not an extension file, is
 * never listed on the Sources page, and has no Browse row.
 *
 * Ids:
 *   title   = "a<anilistId>" (every folder's copies of one AniList title)
 *             or "t<titleFolderId>" (a title saved without an AniList id)
 *   episode = "<title>:<number>"
 *   server  = the item's opaque id (one per downloaded file)
 * Media URLs are `sakugalocal://media/<opaque id>`.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LoadedExtension, LoadedMangaExtension } from '../extensions/loader';
import type { DownloadIndex, IndexEntry } from './records';
import type { DownloadedItem, DownloadMedia } from '../../shared/downloads';

export const LOCAL_ID = 'local';
export const LOCAL_SCHEME = 'sakugalocal';

export function mediaUrl(id: string): string {
  return id ? `${LOCAL_SCHEME}://media/${id}` : '';
}

export function titleKeyOf(e: IndexEntry): string {
  return e.title.anilistId ? `a${e.title.anilistId}` : `t${e.title.id}`;
}

function entriesFor(index: DownloadIndex, media: DownloadMedia, key: string): IndexEntry[] {
  return index.titles.filter((e) => e.title.media === media && titleKeyOf(e) === key);
}

function itemsFor(index: DownloadIndex, media: DownloadMedia, key: string): DownloadedItem[] {
  return entriesFor(index, media, key).flatMap((e) => e.title.items.filter((i) => i.present));
}

function err(message: string): { error: true; message: string } {
  return { error: true, message };
}

function splitEpisode(id: string): { key: string; n: number } | null {
  const i = id.lastIndexOf(':');
  if (i <= 0) return null;
  const n = Number(id.slice(i + 1));
  return Number.isFinite(n) ? { key: id.slice(0, i), n } : null;
}

function coverOf(entries: IndexEntry[]): string {
  const c = entries.find((e) => e.title.coverId)?.title.coverId ?? '';
  return mediaUrl(c);
}

export function localAnimeSource(index: () => DownloadIndex): LoadedExtension {
  return {
    metadata: { id: LOCAL_ID, name: 'Downloads', version: '1', baseUrl: '', audio: ['sub', 'dub'], player: 'app' },
    async search(query: string) {
      const q = query.trim().toLowerCase();
      const seen = new Set<string>();
      const out = [];
      for (const e of index().titles) {
        if (e.title.media !== 'anime') continue;
        const key = titleKeyOf(e);
        if (seen.has(key) || (q && !e.title.title.toLowerCase().includes(q))) continue;
        seen.add(key);
        out.push({ id: key, title: e.title.title, url: '', cover: mediaUrl(e.title.coverId), anilistId: e.title.anilistId });
      }
      return out;
    },
    async getDetails(id: string) {
      const es = entriesFor(index(), 'anime', id);
      if (!es.length) return err('This download is not on this computer any more.');
      return { title: es[0].title.title, description: 'Downloaded to this computer.', cover: coverOf(es), genres: [], status: 'unknown', anilistId: es[0].title.anilistId };
    },
    async getEpisodes(id: string) {
      const items = itemsFor(index(), 'anime', id);
      if (!items.length) return err('No downloaded episodes of this title are on this computer.');
      const nums = [...new Set(items.map((i) => i.number))].sort((a, b) => a - b);
      return nums.map((n) => ({ number: n, title: `Episode ${n}`, id: `${id}:${n}` }));
    },
    async getServers(episodeId: string) {
      const p = splitEpisode(episodeId);
      if (!p) return err('Unknown downloaded episode.');
      const items = itemsFor(index(), 'anime', p.key).filter((i) => i.number === p.n);
      if (!items.length) return err('This episode is not downloaded on this computer.');
      return items.map((i) => ({
        id: i.id,
        name: ['Downloaded', [i.audio === 'dub' ? 'Dub' : i.audio === 'sub' ? 'Sub' : '', i.quality].filter(Boolean).join(' ')].filter(Boolean).join(' · '),
        ...(i.audio ? { variant: i.audio } : {})
      }));
    },
    async getStream(serverId: string) {
      const hit = index().item(serverId);
      if (!hit || !hit.item.present) return err('This downloaded file is not on this computer any more.');
      return {
        url: mediaUrl(hit.item.id),
        type: 'mp4' as const,
        headers: {},
        subtitles: (hit.item.subtitles ?? []).map((s) => ({ url: mediaUrl(index().idOf(path.join(hit.entry.dir, s.file))), lang: s.lang, label: s.label }))
      };
    }
  };
}

export function localMangaSource(index: () => DownloadIndex): LoadedMangaExtension {
  return {
    metadata: { id: LOCAL_ID, name: 'Downloads', version: '1', baseUrl: '', type: 'manga' },
    async search(query: string) {
      const q = query.trim().toLowerCase();
      const seen = new Set<string>();
      const out = [];
      for (const e of index().titles) {
        if (e.title.media !== 'manga') continue;
        const key = titleKeyOf(e);
        if (seen.has(key) || (q && !e.title.title.toLowerCase().includes(q))) continue;
        seen.add(key);
        out.push({ id: key, title: e.title.title, url: '', cover: mediaUrl(e.title.coverId), anilistId: e.title.anilistId });
      }
      return out;
    },
    async getDetails(id: string) {
      const es = entriesFor(index(), 'manga', id);
      if (!es.length) return err('This download is not on this computer any more.');
      return { title: es[0].title.title, description: 'Downloaded to this computer.', cover: coverOf(es), genres: [], status: 'unknown', anilistId: es[0].title.anilistId };
    },
    async getChapters(id: string) {
      const items = itemsFor(index(), 'manga', id);
      if (!items.length) return err('No downloaded chapters of this title are on this computer.');
      const seen = new Set<number>();
      return items
        .filter((i) => (seen.has(i.number) ? false : (seen.add(i.number), true)))
        .sort((a, b) => a.number - b.number)
        .map((i) => ({ id: `${id}:${i.number}`, number: i.number, title: `Chapter ${i.number}`, volume: null, language: 'en', group: 'Downloaded', publishedAt: null }));
    },
    async getPages(chapterId: string) {
      const p = splitEpisode(chapterId);
      if (!p) return err('Unknown downloaded chapter.');
      for (const e of entriesFor(index(), 'manga', p.key)) {
        const it = e.title.items.find((i) => i.present && i.number === p.n);
        if (!it) continue;
        const dir = path.join(e.dir, it.file);
        return { pages: (it.pages ?? []).map((pg) => ({ url: mediaUrl(index().idOf(path.join(dir, pg))) })) };
      }
      return err('This chapter is not downloaded on this computer.');
    }
  };
}

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif'
};

export interface FileAnswer {
  status: number;
  headers: Record<string, string>;
  file: string | null;
  start: number;
  end: number;
}

/**
 * How to answer a request for one recorded file, with byte ranges (shared by
 * the desktop scheme and the phone's /local/ route). Only ids the scan listed
 * are served.
 */
export function answerFile(index: DownloadIndex, id: string, rangeHeader: string | null): FileAnswer {
  const p = /^[0-9a-f]{32}$/.test(id) ? index.pathOf(id) : null;
  let size = 0;
  try {
    if (p) size = fs.statSync(p).size;
  } catch {
    size = -1;
  }
  if (!p || size < 0) return { status: 404, headers: {}, file: null, start: 0, end: 0 };
  const type = TYPES[path.extname(p).toLowerCase()] ?? 'application/octet-stream';
  const base = { 'content-type': type, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'cache-control': 'private, max-age=3600' };
  const m = /^bytes=(\d*)-(\d*)$/.exec((rangeHeader ?? '').trim());
  if (!m || (m[1] === '' && m[2] === '')) {
    return { status: 200, headers: { ...base, 'content-length': String(size) }, file: p, start: 0, end: size - 1 };
  }
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) {
    return { status: 416, headers: { ...base, 'content-range': `bytes */${size}` }, file: null, start: 0, end: 0 };
  }
  return {
    status: 206,
    headers: { ...base, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` },
    file: p,
    start,
    end
  };
}
