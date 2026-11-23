/**
 * Copies one file from the computer (/local/<id>) into the phone's private
 * storage, in 4 MB byte ranges, resuming from what is already there.
 * A dedicated worker, because the synchronous file handle (the one iPhone
 * Safari supports for writing) only exists in workers.
 */
const CHUNK = 4 * 1024 * 1024;

interface Job {
  id: string;
  url: string;
}

const cancelled = new Set<string>();

type SyncHandle = {
  getSize(): number;
  write(b: ArrayBuffer | Uint8Array, o: { at: number }): number;
  flush(): void;
  close(): void;
  truncate(n: number): void;
};

async function handleFor(id: string): Promise<SyncHandle> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('media', { create: true });
  const fh = await dir.getFileHandle(id, { create: true });
  return (await (fh as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle());
}

async function run(job: Job): Promise<void> {
  const h = await handleFor(job.id);
  try {
    let at = h.getSize();
    let total = 0;
    for (;;) {
      if (cancelled.has(job.id)) {
        cancelled.delete(job.id);
        postMessage({ id: job.id, type: 'cancelled', done: at, total });
        return;
      }
      const res = await fetch(job.url, { headers: { Range: `bytes=${at}-${at + CHUNK - 1}` }, credentials: 'same-origin' });
      if (res.status === 416) break; // already whole
      if (!res.ok) throw new Error(`the computer answered HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (res.status === 200) {
        // no ranges: this is the whole file
        h.truncate(0);
        h.write(buf, { at: 0 });
        at = buf.length;
        total = buf.length;
        h.flush();
        postMessage({ id: job.id, type: 'progress', done: at, total });
        break;
      }
      const cr = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
      total = cr ? Number(cr[1]) : total;
      h.write(buf, { at });
      at += buf.length;
      h.flush();
      postMessage({ id: job.id, type: 'progress', done: at, total });
      if (buf.length === 0 || (total > 0 && at >= total)) break;
    }
    postMessage({ id: job.id, type: 'done', done: at, total: total || at });
  } finally {
    h.close();
  }
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data as { type: 'save'; id: string; url: string } | { type: 'cancel'; id: string };
  if (m.type === 'cancel') {
    cancelled.add(m.id);
    return;
  }
  run({ id: m.id, url: m.url }).catch((err: unknown) => {
    postMessage({ id: m.id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  });
};
