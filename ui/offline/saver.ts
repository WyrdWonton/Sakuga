/**
 * Save to phone: copies the computer's downloads into the phone's
 * own storage, one file at a time, through ui/offline/save-worker.ts. Runs
 * only while the app is open (iPhone has no background downloads).
 */
import { askPersist, getItem, putItem, putTitle, removeFile, deleteItem, allItems, allTitles, deleteTitle, type PhoneItem, type PhoneTitle } from './store';
import type { SnapshotTitle } from '../views/downloads-types';

type Listener = () => void;
const listeners = new Set<Listener>();
export function onSaverChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function changed(): void {
  for (const l of [...listeners]) {
    try {
      l();
    } catch {
      /* ignore */
    }
  }
}

interface Task {
  fileId: string;
  url: string;
  /** the item this file belongs to (progress is counted on it) */
  itemId: string;
}

const queue: Task[] = [];
let worker: Worker | null = null;
let running: Task | null = null;
export const live = new Map<string, { done: number; total: number; error?: string }>();

function localUrl(id: string): string {
  return `/local/${id}`;
}

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./save-worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent) => {
    const m = e.data as { id: string; type: string; done?: number; total?: number; message?: string };
    const t = running;
    if (!t || m.id !== t.fileId) return;
    if (m.type === 'progress') {
      void onFileProgress(t, m.done ?? 0, m.total ?? 0);
    } else if (m.type === 'done') {
      void onFileProgress(t, m.done ?? 0, m.total ?? 0, true).finally(next);
    } else if (m.type === 'error' || m.type === 'cancelled') {
      live.set(t.itemId, { ...(live.get(t.itemId) ?? { done: 0, total: 0 }), error: m.message ?? 'stopped' });
      changed();
      next();
    }
  };
  return worker;
}

async function onFileProgress(t: Task, done: number, total: number, finished = false): Promise<void> {
  const it = await getItem(t.itemId);
  if (!it) return;
  if (t.fileId === it.id) {
    it.bytesDone = done;
    if (total > 0) it.bytes = total;
    if (finished) it.complete = !(it.pages && it.pages.length);
  } else if (it.pages && finished) {
    // a manga page: the item is complete when its last page is in
    const idx = it.pages.indexOf(t.fileId);
    it.bytesDone = idx + 1;
    if (idx === it.pages.length - 1) it.complete = true;
  }
  await putItem(it);
  live.set(it.id, { done: it.bytesDone, total: it.pages ? it.pages.length : it.bytes });
  changed();
}

function next(): void {
  running = null;
  const t = queue.shift();
  if (!t) {
    changed();
    return;
  }
  running = t;
  getWorker().postMessage({ type: 'save', id: t.fileId, url: t.url });
}

function enqueue(t: Task): void {
  if (queue.some((q) => q.fileId === t.fileId) || running?.fileId === t.fileId) return;
  queue.push(t);
  if (!running) next();
}

/** Save one downloaded episode / chapter (and its title's cover) to the phone. */
export async function saveToPhone(title: SnapshotTitle, item: SnapshotTitle['items'][number]): Promise<void> {
  void askPersist();
  const coverId = title.cover.startsWith('sakugalocal://media/') || title.cover.startsWith('/local/') ? title.cover.split('/').pop() ?? '' : '';
  const pt: PhoneTitle = { key: `${title.media}:${title.key}`, media: title.media, titleKey: title.key, anilistId: title.anilistId, title: title.title, coverId, savedAt: Date.now() };
  await putTitle(pt);
  if (coverId) enqueue({ fileId: coverId, url: localUrl(coverId), itemId: coverId });
  const existing = await getItem(item.id);
  const pages = title.media === 'manga' ? (await pageIdsOf(title.key, item.number)) : undefined;
  const subs = title.media === 'anime' ? await subtitleIdsOf(title.key, item) : undefined;
  const pi: PhoneItem = existing ?? {
    id: item.id,
    media: title.media,
    titleKey: title.key,
    number: item.number,
    audio: item.audio,
    quality: item.quality,
    bytes: item.bytes,
    bytesDone: 0,
    complete: false,
    pages,
    subtitles: subs,
    addedAt: Date.now()
  };
  await putItem(pi);
  live.set(pi.id, { done: pi.bytesDone, total: pi.pages ? pi.pages.length : pi.bytes });
  if (pages) for (const p of pages) enqueue({ fileId: p, url: localUrl(p), itemId: pi.id });
  else enqueue({ fileId: pi.id, url: localUrl(pi.id), itemId: pi.id });
  for (const s of subs ?? []) enqueue({ fileId: s.id, url: localUrl(s.id), itemId: s.id });
  changed();
}

/** The page file ids of a downloaded chapter (asked from the computer). */
async function pageIdsOf(titleKey: string, n: number): Promise<string[]> {
  const pages = (await window.sakuga.mangaPages('local', `${titleKey}:${n}`)) as Array<{ src: string }>;
  return pages.map((p) => String(p.src).split('/').pop() ?? '').filter(Boolean);
}

async function subtitleIdsOf(titleKey: string, item: { id: string }): Promise<Array<{ id: string; lang: string; label: string }>> {
  try {
    const st = (await window.sakuga.getStream('local', item.id)) as { subtitles?: Array<{ url: string; lang: string; label: string }> };
    void titleKey;
    return (st.subtitles ?? []).map((s) => ({ id: String(s.url).split('/').pop() ?? '', lang: s.lang, label: s.label })).filter((s) => s.id);
  } catch {
    return [];
  }
}

export function saving(): number {
  return queue.length + (running ? 1 : 0);
}

/** Remove saved items (and their files) from the phone. */
export async function removeFromPhone(ids: string[]): Promise<void> {
  const items = await allItems();
  for (const id of ids) {
    const it = items.find((i) => i.id === id);
    if (!it) continue;
    if (running && (running.itemId === id)) worker?.postMessage({ type: 'cancel', id: running.fileId });
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].itemId === id) queue.splice(i, 1);
    await removeFile(it.id);
    for (const p of it.pages ?? []) await removeFile(p);
    for (const s of it.subtitles ?? []) await removeFile(s.id);
    await deleteItem(it.id);
    live.delete(it.id);
  }
  // titles with nothing left go (and their cover)
  const left = await allItems();
  for (const t of await allTitles()) {
    if (!left.some((i) => i.media === t.media && i.titleKey === t.titleKey)) {
      if (t.coverId) await removeFile(t.coverId);
      await deleteTitle(t.key);
    }
  }
  changed();
}
