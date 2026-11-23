/**
 * Offline mode for the installed phone app.
 *
 * Wraps the phone's bridge (window.sakuga): every call goes to the computer
 * as before; when the computer cannot be reached (no network, the app or
 * Tailscale off, or no answer within a few seconds) the call is answered from
 * what this phone has stored, when that makes sense:
 *
 *  - Library: the last copy (refreshed every time the computer answers).
 *  - The `local` source (saved episodes / chapters): details, episodes,
 *    "servers", streams and pages from the phone's own files.
 *  - Progress the player / reader records goes into an outbox (sent once the
 *    computer answers again: ui/offline/sync.ts) and is shown at once.
 *  - Anything else says it needs the computer.
 *
 * "Cannot be reached" is a network error on a call, an error page from
 * `tailscale serve` (the app is off), or the event stream dropping and a 4 s
 * check failing. A slow answer alone is not: some calls take a minute.
 */
import { allItems, allTitles, blobUrl, fileOf, kvGet, kvSet, outboxAdd, type PhoneItem, type PhoneTitle } from './store';

type Api = Record<string, unknown>;
type Fn = (...a: unknown[]) => Promise<unknown>;

let offline = false;
const stateListeners = new Set<(off: boolean) => void>();
export function isOfflineNow(): boolean {
  return offline;
}
export function onOfflineChange(cb: (off: boolean) => void): () => void {
  stateListeners.add(cb);
  return () => stateListeners.delete(cb);
}
export function setOffline(v: boolean): void {
  if (offline === v) return;
  offline = v;
  document.body.classList.toggle('is-offline', v);
  for (const cb of [...stateListeners]) {
    try {
      cb(v);
    } catch {
      /* ignore */
    }
  }
}

const NEEDS = 'This needs your computer, and it cannot be reached right now.';

function networkish(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  const m = e instanceof Error ? e.message : String(e);
  return /Failed to fetch|Load failed|NetworkError|Bad response from server|No response from server/i.test(m);
}


// ---------------------------------------------------------------- offline answers

async function titleOf(media: 'anime' | 'manga', key: string): Promise<PhoneTitle | undefined> {
  return (await allTitles()).find((t) => t.media === media && t.titleKey === key);
}
async function itemsOf(media: 'anime' | 'manga', key: string): Promise<PhoneItem[]> {
  return (await allItems()).filter((i) => i.media === media && i.titleKey === key && i.complete).sort((a, b) => a.number - b.number);
}
function splitEp(id: string): { key: string; n: number } | null {
  const i = String(id).lastIndexOf(':');
  if (i <= 0) return null;
  const n = Number(String(id).slice(i + 1));
  return Number.isFinite(n) ? { key: String(id).slice(0, i), n } : null;
}
async function coverUrlOf(t: PhoneTitle | undefined): Promise<string> {
  return t?.coverId ? ((await blobUrl(t.coverId)) ?? '') : '';
}

/** progress the phone knows for one row (last copy + what it recorded offline) */
async function progressOf(sourceId: string, animeId: string): Promise<Record<string, { position: number; duration: number; completed: boolean }>> {
  return (await kvGet<Record<string, { position: number; duration: number; completed: boolean }>>(`prog:${sourceId}:${animeId}`)) ?? {};
}

const offlineAnswers: Record<string, Fn> = {
  async getSettings() {
    return (await kvGet('snap:settings')) ?? { themeMode: 'dark' };
  },
  async appInfo() {
    return (await kvGet('snap:appInfo')) ?? { name: 'Sakuga', version: '' };
  },
  async listLibrary(_shelf: unknown, media: unknown) {
    return (await kvGet(`snap:library:${media === 'manga' ? 'manga' : 'anime'}`)) ?? [];
  },
  async listBookshelves() {
    return (await kvGet('snap:shelves')) ?? [];
  },
  async listTags() {
    return [];
  },
  async listHistory() {
    return [];
  },
  async listExtensions() {
    return [];
  },
  async mangaSources() {
    return [];
  },
  async getLibraryEntry(sourceId: unknown, animeId: unknown) {
    const key = String(animeId);
    const list = [
      ...(((await kvGet('snap:library:anime')) as Array<Record<string, unknown>>) ?? []),
      ...(((await kvGet('snap:library:manga')) as Array<Record<string, unknown>>) ?? [])
    ];
    const aid = /^a(\d+)$/.exec(key)?.[1];
    return list.find((e) => (e.sourceId === sourceId && e.animeId === animeId) || (aid && Number(e.anilistId) === Number(aid))) ?? null;
  },
  async getDetails(sourceId: unknown, id: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const t = await titleOf('anime', String(id));
    if (!t) throw new Error('This title is not saved on this phone.');
    return { title: t.title, description: 'Saved on this phone.', cover: await coverUrlOf(t), genres: [], status: 'unknown', anilistId: t.anilistId };
  },
  async getEpisodes(sourceId: unknown, id: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const items = await itemsOf('anime', String(id));
    return [...new Set(items.map((i) => i.number))].map((n) => ({ number: n, title: `Episode ${n}`, id: `${id}:${n}` }));
  },
  async getServers(sourceId: unknown, episodeId: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const p = splitEp(String(episodeId));
    if (!p) return [];
    return (await itemsOf('anime', p.key))
      .filter((i) => i.number === p.n)
      .map((i) => ({ id: i.id, name: ['On this phone', [i.audio === 'dub' ? 'Dub' : i.audio === 'sub' ? 'Sub' : '', i.quality].filter(Boolean).join(' ')].filter(Boolean).join(' · '), ...(i.audio ? { variant: i.audio } : {}) }));
  },
  async getStream(sourceId: unknown, serverId: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const url = await blobUrl(String(serverId));
    if (!url) throw new Error('This episode is not saved on this phone.');
    const it = (await allItems()).find((i) => i.id === serverId);
    const subtitles = [];
    for (const s of it?.subtitles ?? []) {
      const u = await blobUrl(s.id);
      if (u) subtitles.push({ url: u, lang: s.lang, label: s.label });
    }
    return { url, type: 'mp4', headers: {}, subtitles };
  },
  async cancelStream() {
    return undefined;
  },
  async getProgress(sourceId: unknown, animeId: unknown) {
    return progressOf(String(sourceId), String(animeId));
  },
  async titleProgressGet(entryId: unknown) {
    return (await kvGet(`snap:title:${entryId}`)) ?? [];
  },
  async saveProgress(sourceId: unknown, animeId: unknown, episodeId: unknown, position: unknown, duration: unknown, completed: unknown, episodeNumber: unknown) {
    const at = Date.now();
    await outboxAdd({ channel: 'progress:save', args: [sourceId, animeId, episodeId, position, duration, completed, episodeNumber], at });
    const k = `prog:${sourceId}:${animeId}`;
    const map = (await kvGet<Record<string, { position: number; duration: number; completed: boolean }>>(k)) ?? {};
    const prev = map[String(episodeId)];
    map[String(episodeId)] = { position: Number(position) || 0, duration: Number(duration) || 0, completed: completed === true || prev?.completed === true };
    await kvSet(k, map);
    return undefined;
  },
  async getSkipTimes() {
    return { op: null, ed: null };
  },
  async getLastGoodServer() {
    return null;
  },
  async setLastGoodServer() {
    return undefined;
  },
  async getAnimeOpening() {
    return null;
  },
  async getTitleMeta() {
    return null;
  },
  async serverNamePriority() {
    return [];
  },
  async embedSetCurrent() {
    return undefined;
  },
  async kickEpisodeRefresh() {
    return { ok: true };
  },
  async log() {
    return undefined;
  },
  async stats() {
    return null;
  },
  async coverUrl(url: unknown) {
    const u = String(url ?? '');
    const id = /^\/local\/([0-9a-f]{32})$/.exec(u)?.[1];
    if (id && (await fileOf(id))) return (await blobUrl(id)) ?? u;
    return u;
  },
  // manga
  async mangaDetails(sourceId: unknown, id: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const t = await titleOf('manga', String(id));
    if (!t) throw new Error('This title is not saved on this phone.');
    return { title: t.title, description: 'Saved on this phone.', cover: await coverUrlOf(t), coverRaw: '', genres: [], status: 'unknown', anilistId: t.anilistId };
  },
  async mangaChapters(sourceId: unknown, id: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const items = await itemsOf('manga', String(id));
    const progress = (await kvGet<Record<string, unknown>>(`mprog:${id}`)) ?? {};
    return {
      chapters: items.map((i) => ({ id: `${id}:${i.number}`, number: i.number, title: `Chapter ${i.number}`, volume: null, language: 'en', group: 'On this phone', publishedAt: null })),
      progress
    };
  },
  async mangaPages(sourceId: unknown, chapterId: unknown) {
    if (sourceId !== 'local') throw new Error(NEEDS);
    const p = splitEp(String(chapterId));
    if (!p) return [];
    const it = (await itemsOf('manga', p.key)).find((i) => i.number === p.n);
    const out = [];
    for (const pg of it?.pages ?? []) out.push({ src: (await blobUrl(pg)) ?? '' });
    return out;
  },
  async mangaLibraryGet() {
    return null;
  },
  async mangaProgressSave(p: unknown) {
    const at = Date.now();
    await outboxAdd({ channel: 'manga:progress:save', args: [p], at });
    const q = (p ?? {}) as { mangaId?: string; chapterId?: string; page?: number; pageCount?: number; completed?: boolean };
    const k = `mprog:${q.mangaId}`;
    const map = (await kvGet<Record<string, unknown>>(k)) ?? {};
    map[String(q.chapterId)] = { page: q.page ?? 0, pageCount: q.pageCount ?? 0, completed: q.completed === true };
    await kvSet(k, map);
    return undefined;
  },
  async downloadsList(media: unknown) {
    const last = (await kvGet<Record<string, unknown>>(`snap:downloads:${media === 'manga' ? 'manga' : 'anime'}`)) ?? null;
    return { ...(last ?? { titles: [], folders: [], total: 0, settings: { folders: [], defaultFolder: null, concurrency: 2, quality: 'highest', audio: null, playChoice: 'ask' } }), jobs: [], offline: true };
  },
  async downloadsFor() {
    return [];
  }
};

async function savedHere(name: string, id: unknown): Promise<boolean> {
  try {
    if (name === 'getStream') return (await allItems()).some((i) => i.id === id && i.complete);
    const p = splitEp(String(id));
    return !!p && (await allItems()).some((i) => i.media === 'manga' && i.titleKey === p.key && i.number === p.n && i.complete);
  } catch {
    return false;
  }
}

/** Calls that change something on the computer and have no offline meaning. */
const WRITES_OFFLINE_REFUSED = new Set(['addLibrary', 'removeLibrary', 'setLibraryStatus', 'setBookshelves', 'downloadsAdd', 'downloadsDelete', 'downloadsJob', 'downloadsAll']);

/**
 * Wrap the bridge in place. `probe` asks the computer whether it answers
 * (used to come back online); `onBack` runs once it does.
 */
export function installOfflineLayer(api: Api, probe: () => Promise<boolean>, onBack: () => void): void {
  for (const name of Object.keys(api)) {
    const orig = api[name];
    if (typeof orig !== 'function' || name.startsWith('on')) continue;
    const fallback = offlineAnswers[name];
    api[name] = async (...args: unknown[]) => {
      // a copy saved on this phone plays from the phone, computer or not
      if (fallback && (name === 'getStream' || name === 'mangaPages') && args[0] === 'local' && (await savedHere(name, args[1]))) {
        return fallback(...args);
      }
      if (offline) {
        if (fallback) return fallback(...args);
        throw new Error(WRITES_OFFLINE_REFUSED.has(name) ? NEEDS : NEEDS);
      }
      try {
        // no time limit here: some calls are slow by nature (resolving a
        // stream can take a minute); a computer that went quiet is noticed by
        // the event stream and a short check (ui/remote/boot.ts)
        return await (orig as Fn)(...args);
      } catch (e) {
        if (!networkish(e)) throw e;
        setOffline(true);
        if (fallback) return fallback(...args);
        throw new Error(NEEDS);
      }
    };
  }
  // while offline, ask every 15 s whether the computer answers again
  setInterval(() => {
    if (!offline) return;
    void probe().then((ok) => {
      if (ok) {
        setOffline(false);
        onBack();
      }
    });
  }, 15000);
}
