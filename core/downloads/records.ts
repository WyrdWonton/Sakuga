/**
 * Download records on disk.
 *
 * Each title folder holds a `sakuga.json` (shared/downloads.ts: TitleRecord).
 * The app lists only what those records name: files it did not make are never
 * listed or touched. Ids handed to the UI are opaque (a keyed hash of the
 * path), so nothing outside the main process ever names a path to serve.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  parseTitleRecord,
  titleFolderName,
  type DownloadedItem,
  type DownloadedTitle,
  type DownloadFolderInfo,
  type DownloadMedia,
  type RecordItem,
  type TitleRecord
} from '../../shared/downloads';

export const RECORD_FILE = 'sakuga.json';
export const ROOT_DIR = 'Sakuga';
export const PARTIAL_DIR = '.partial';

export function mediaDir(folder: string, media: DownloadMedia): string {
  return path.join(folder, ROOT_DIR, media === 'manga' ? 'Manga' : 'Anime');
}

export function partialDir(folder: string): string {
  return path.join(folder, ROOT_DIR, PARTIAL_DIR);
}

export function titleDir(folder: string, media: DownloadMedia, title: string, anilistId: number | null, origin: { sourceId: string; animeId: string } | null): string {
  return path.join(mediaDir(folder, media), titleFolderName(title, anilistId, origin));
}

export function readRecord(dir: string): TitleRecord | null {
  try {
    return parseTitleRecord(JSON.parse(fs.readFileSync(path.join(dir, RECORD_FILE), 'utf8')));
  } catch {
    return null;
  }
}

/** Write atomically (temp file + rename), so a crash never leaves half a record. */
export function writeRecord(dir: string, rec: TitleRecord): void {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${RECORD_FILE}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
  fs.renameSync(tmp, path.join(dir, RECORD_FILE));
}

/** Add or replace one item in a title's record (creating the record). */
export function upsertItem(dir: string, base: Omit<TitleRecord, 'items' | 'format'>, item: RecordItem): TitleRecord {
  const cur = readRecord(dir);
  const rec: TitleRecord = cur ?? { format: 1, ...base, items: [] };
  if (!rec.cover && base.cover) rec.cover = base.cover;
  if (!rec.coverUrl && base.coverUrl) rec.coverUrl = base.coverUrl;
  if (rec.anilistId === null && base.anilistId) rec.anilistId = base.anilistId;
  rec.items = rec.items.filter((x) => x.key !== item.key).concat([item]);
  rec.items.sort((a, b) => a.number - b.number || a.key.localeCompare(b.key));
  writeRecord(dir, rec);
  return rec;
}

/** The files an item owns (video + subtitles, or the chapter folder). */
export function itemPaths(dir: string, it: RecordItem): string[] {
  const out = [path.join(dir, it.file)];
  for (const s of it.subtitles ?? []) out.push(path.join(dir, s.file));
  return out;
}

/** Remove items (files and record lines); the folder goes when nothing is left. */
export function removeItems(dir: string, keys: string[]): number {
  const rec = readRecord(dir);
  if (!rec) return 0;
  const drop = new Set(keys);
  let freed = 0;
  for (const it of rec.items) {
    if (!drop.has(it.key)) continue;
    for (const p of itemPaths(dir, it)) {
      try {
        const st = fs.statSync(p);
        freed += st.isDirectory() ? dirBytes(p) : st.size;
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* already gone */
      }
    }
  }
  rec.items = rec.items.filter((x) => !drop.has(x.key));
  if (rec.items.length === 0) {
    // only our own files: the record and the cover; anything else keeps the folder
    for (const f of [RECORD_FILE, rec.cover].filter(Boolean)) {
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmdirSync(dir); // fails (and keeps it) when something else is inside
    } catch {
      /* not empty: leave it */
    }
  } else {
    writeRecord(dir, rec);
  }
  return freed;
}

function dirBytes(p: string): number {
  let n = 0;
  try {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const q = path.join(p, e.name);
      if (e.isDirectory()) n += dirBytes(q);
      else {
        try {
          n += fs.statSync(q).size;
        } catch {
          /* gone */
        }
      }
    }
  } catch {
    /* unreadable */
  }
  return n;
}

// ---------------------------------------------------------------- the index

export interface IndexEntry {
  title: DownloadedTitle;
  dir: string;
  record: TitleRecord;
}

/** What the scan found, with the opaque-id -> path maps that serve files. */
export class DownloadIndex {
  titles: IndexEntry[] = [];
  folders: DownloadFolderInfo[] = [];
  private files = new Map<string, string>();
  private items = new Map<string, { entry: IndexEntry; item: DownloadedItem }>();

  constructor(private readonly secret: string) {}

  idOf(p: string): string {
    return crypto.createHmac('sha256', this.secret).update(p).digest('hex').slice(0, 32);
  }

  /** The path for an opaque id, only when the scan listed it. */
  pathOf(id: string): string | null {
    return this.files.get(id) ?? null;
  }

  item(id: string): { entry: IndexEntry; item: DownloadedItem } | null {
    return this.items.get(id) ?? null;
  }

  titleById(id: string): IndexEntry | null {
    return this.titles.find((t) => t.title.id === id) ?? null;
  }

  /** Every present item for an AniList title (anime or manga). */
  forAnilist(media: DownloadMedia, anilistId: number): Array<{ entry: IndexEntry; item: DownloadedItem }> {
    const out: Array<{ entry: IndexEntry; item: DownloadedItem }> = [];
    for (const e of this.titles) {
      if (e.title.media !== media || e.title.anilistId !== anilistId) continue;
      for (const it of e.title.items) if (it.present) out.push({ entry: e, item: it });
    }
    return out;
  }

  /** Re-read every folder's records. Unreachable folders keep nothing and say so. */
  scan(folders: string[], defaultFolder: string | null): void {
    this.titles = [];
    this.files.clear();
    this.items.clear();
    this.folders = [];
    for (const folder of folders) {
      const connected = isReachable(folder);
      let used = 0;
      if (connected) {
        for (const media of ['anime', 'manga'] as const) {
          const md = mediaDir(folder, media);
          let names: string[] = [];
          try {
            names = fs.readdirSync(md);
          } catch {
            names = [];
          }
          for (const name of names) {
            const dir = path.join(md, name);
            const rec = readRecord(dir);
            if (!rec || rec.media !== media) continue;
            const entry = this.entryOf(folder, dir, rec);
            used += entry.title.bytes;
            this.titles.push(entry);
          }
        }
      }
      this.folders.push({ path: folder, isDefault: folder === defaultFolder, connected, used, free: connected ? freeBytes(folder) : null });
    }
    this.titles.sort((a, b) => a.title.title.localeCompare(b.title.title));
  }

  private entryOf(folder: string, dir: string, rec: TitleRecord): IndexEntry {
    const items: DownloadedItem[] = [];
    let bytes = 0;
    const entry: IndexEntry = {
      dir,
      record: rec,
      title: { id: this.idOf(dir), media: rec.media, anilistId: rec.anilistId, title: rec.title, coverId: '', folder, bytes: 0, items }
    };
    if (rec.cover) {
      const cp = path.join(dir, rec.cover);
      if (fs.existsSync(cp)) {
        entry.title.coverId = this.idOf(cp);
        this.files.set(entry.title.coverId, cp);
      }
    }
    for (const it of rec.items) {
      const p = path.join(dir, it.file);
      let present = false;
      try {
        const st = fs.statSync(p);
        present = rec.media === 'manga' ? st.isDirectory() : st.isFile() && (it.bytes === 0 || st.size === it.bytes);
      } catch {
        present = false;
      }
      const id = this.idOf(p);
      const di: DownloadedItem = { ...it, id, present };
      items.push(di);
      if (present) {
        bytes += it.bytes;
        this.files.set(id, p);
        for (const s of it.subtitles ?? []) {
          const sp = path.join(dir, s.file);
          this.files.set(this.idOf(sp), sp);
        }
        for (const pg of it.pages ?? []) {
          const pp = path.join(p, pg);
          this.files.set(this.idOf(pp), pp);
        }
      }
      this.items.set(id, { entry, item: di });
    }
    entry.title.bytes = bytes;
    return entry;
  }
}

export function isReachable(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

export function freeBytes(folder: string): number | null {
  try {
    const s = fs.statfsSync(folder);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}
