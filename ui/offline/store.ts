/**
 * The phone's own storage: what is saved for offline use.
 *
 * Files live in the browser's private file storage (OPFS, `media/<id>`; the
 * id is the computer's opaque id for the same file), the list of what is
 * saved, the last copy of the library and the progress recorded offline in
 * IndexedDB (`sakuga-offline`). Only an installed phone app on the HTTPS
 * address has these (secure pages only).
 */

export interface PhoneTitle {
  /** `${media}:${titleKey}` */
  key: string;
  media: 'anime' | 'manga';
  /** the `local` source's title id on the computer ("a<anilistId>" / "t<id>") */
  titleKey: string;
  anilistId: number | null;
  title: string;
  /** file id of the saved cover ('' = none) */
  coverId: string;
  savedAt: number;
}

export interface PhoneItem {
  /** the computer's item id (also the file name for a video) */
  id: string;
  media: 'anime' | 'manga';
  titleKey: string;
  number: number;
  audio: 'sub' | 'dub' | null;
  quality: string;
  bytes: number;
  bytesDone: number;
  complete: boolean;
  /** manga: page file ids in order */
  pages?: string[];
  subtitles?: Array<{ id: string; lang: string; label: string }>;
  addedAt: number;
}

export interface OutboxEvent {
  seq?: number;
  channel: 'progress:save' | 'manga:progress:save';
  args: unknown[];
  at: number;
}

const DB = 'sakuga-offline';

export function offlineCapable(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof indexedDB !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!navigator.storage &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

/** Opened from the home screen (not a browser tab). */
export function isInstalled(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('titles')) d.createObjectStore('titles', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await db()).transaction(name, mode).objectStore(name);
}

export async function allTitles(): Promise<PhoneTitle[]> {
  return req((await store('titles', 'readonly')).getAll() as IDBRequest<PhoneTitle[]>);
}
export async function putTitle(t: PhoneTitle): Promise<void> {
  await req((await store('titles', 'readwrite')).put(t));
}
export async function deleteTitle(key: string): Promise<void> {
  await req((await store('titles', 'readwrite')).delete(key));
}
export async function allItems(): Promise<PhoneItem[]> {
  return req((await store('items', 'readonly')).getAll() as IDBRequest<PhoneItem[]>);
}
export async function getItem(id: string): Promise<PhoneItem | undefined> {
  return req((await store('items', 'readonly')).get(id) as IDBRequest<PhoneItem | undefined>);
}
export async function putItem(i: PhoneItem): Promise<void> {
  await req((await store('items', 'readwrite')).put(i));
}
export async function deleteItem(id: string): Promise<void> {
  await req((await store('items', 'readwrite')).delete(id));
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return req((await store('kv', 'readonly')).get(key) as IDBRequest<T | undefined>);
}
export async function kvSet(key: string, value: unknown): Promise<void> {
  await req((await store('kv', 'readwrite')).put(value, key));
}

export async function outboxAll(): Promise<OutboxEvent[]> {
  return req((await store('outbox', 'readonly')).getAll() as IDBRequest<OutboxEvent[]>);
}
export async function outboxAdd(e: OutboxEvent): Promise<void> {
  await req((await store('outbox', 'readwrite')).add(e));
}
export async function outboxRemove(seqs: number[]): Promise<void> {
  const s = await store('outbox', 'readwrite');
  await Promise.all(seqs.map((q) => req(s.delete(q))));
}

// ---------------------------------------------------------------- files

async function mediaDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('media', { create: true });
}

export async function fileOf(id: string): Promise<File | null> {
  try {
    return await (await (await mediaDir()).getFileHandle(id)).getFile();
  } catch {
    return null;
  }
}

export async function removeFile(id: string): Promise<void> {
  try {
    await (await mediaDir()).removeEntry(id);
  } catch {
    /* already gone */
  }
}

const urls = new Map<string, string>();
/** A playable address for a saved file (kept until the next one for the same id). */
export async function blobUrl(id: string): Promise<string | null> {
  const old = urls.get(id);
  if (old) return old;
  const f = await fileOf(id);
  if (!f) return null;
  const u = URL.createObjectURL(f);
  urls.set(id, u);
  return u;
}
export function releaseUrls(): void {
  for (const u of urls.values()) URL.revokeObjectURL(u);
  urls.clear();
}

export async function storageInfo(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  let usage = 0;
  let quota = 0;
  let persisted = false;
  try {
    const e = await navigator.storage.estimate();
    usage = e.usage ?? 0;
    quota = e.quota ?? 0;
  } catch {
    /* unknown */
  }
  try {
    persisted = await navigator.storage.persisted();
  } catch {
    persisted = false;
  }
  return { usage, quota, persisted };
}

export async function askPersist(): Promise<boolean> {
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
