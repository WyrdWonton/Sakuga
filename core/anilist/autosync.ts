/**
 * Automatic AniList sync.
 *
 * Settings > Anime data > "Sync progress to AniList automatically" (off by
 * default; needs the AniList connection the Export page makes). When an
 * entry's progress, status, score or notes change - anime or manga - that
 * entry alone is written to AniList a few seconds later, with the same write
 * the Export page sends (shared/export-anilist.ts). Several changes in a row
 * are one write; a write identical to the last one sent is not sent again (a
 * reader saving its page every few seconds changes nothing AniList holds).
 * A failed write is kept and tried again with the next change.
 */
import { getLibraryEntry, getTitleProgress, listLibrary, type LibraryRow } from '../../db/db';
import { loadSettings } from '../settings';
import { gql, type AnilistDeps } from './client';
import { buildAnilistWrite, classifyMessages, completedCount } from '../../shared/export-anilist';

export const AUTOSYNC_DELAY_MS = 6000;

/** Channels whose success can change what AniList should hold, and how to find the entry. */
export function entryOfCall(channel: string, args: unknown[]): { sourceId: string; animeId: string } | { libraryId: number } | null {
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  switch (channel) {
    case 'progress:save':
    case 'progress:setWatched':
    case 'progress:markUpTo':
    case 'library:setStatus':
    case 'library:fields:update':
    case 'library:add':
    case 'manga:chapter:read': {
      const s = str(args[0]);
      const a = str(args[1]);
      return s && a ? { sourceId: s, animeId: a } : null;
    }
    case 'library:add:title': {
      const s = str(args[1]);
      const a = str(args[2]);
      return s && a ? { sourceId: s, animeId: a } : null;
    }
    case 'title:progress:save': {
      const id = Number(args[0]);
      return Number.isInteger(id) && id > 0 ? { libraryId: id } : null;
    }
    case 'manga:progress:save':
    case 'manga:library:add': {
      const p = (args[0] ?? {}) as { sourceId?: unknown; mangaId?: unknown };
      const s = str(p.sourceId);
      const a = str(p.mangaId);
      return s && a ? { sourceId: s, animeId: a } : null;
    }
    default:
      return null;
  }
}

export interface AutoSyncStatus {
  enabled: boolean;
  lastSyncAt: number | null;
  lastTitle: string | null;
  lastError: string | null;
  waiting: number;
}

interface WriteOf {
  title: string;
  document: string;
  variables: unknown;
  key: string;
}

/** The AniList write for one entry, or why there is none. */
export function writeForEntry(r: LibraryRow): WriteOf | { skip: string } {
  const manga = r.media === 'manga';
  const progress = manga ? {} : getTitleProgress(r.id);
  const built = buildAnilistWrite(
    {
      title: r.title,
      anilistId: r.anilist_id,
      status: r.status,
      watched: manga ? Math.max(0, Math.floor(Number(r.completed_episodes ?? 0))) : completedCount(progress, r.completed_episodes),
      score: r.score,
      notes: r.notes,
      repeat: 0
    },
    progress,
    manga ? 'MANGA' : 'ANIME'
  );
  if ('skip' in built) return { skip: String((built as { skip: string }).skip) };
  const w = built as { title: string; document: string; variables: unknown };
  return { title: w.title, document: w.document, variables: w.variables, key: JSON.stringify(w.variables) };
}

export function createAutoSync(opts: {
  dataDir: string;
  deps?: AnilistDeps;
  delayMs?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}) {
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const failed = new Set<number>();
  const lastSent = new Map<number, string>();
  const status: Omit<AutoSyncStatus, 'enabled' | 'waiting'> = { lastSyncAt: null, lastTitle: null, lastError: null };

  function settingsOk(): { token: string } | null {
    const s = loadSettings(opts.dataDir);
    if (s.anilistAutoSync !== true) return null;
    const token = String(s.anilistToken ?? '');
    const exp = Number(s.anilistExpiresAt ?? 0);
    if (token === '' || (exp > 0 && exp < Date.now())) return null;
    return { token };
  }

  function rowById(id: number): LibraryRow | null {
    return listLibrary(null, 'anime').find((r) => r.id === id) ?? listLibrary(null, 'manga').find((r) => r.id === id) ?? null;
  }

  async function send(id: number): Promise<void> {
    timers.delete(id);
    const ok = settingsOk();
    if (!ok) return;
    const r = rowById(id);
    if (!r) return;
    const w = writeForEntry(r);
    if ('skip' in w) {
      failed.delete(id);
      return;
    }
    if (lastSent.get(id) === w.key && !failed.has(id)) return;
    const res = await gql(w.document, w.variables as Record<string, unknown>, { ...(opts.deps ?? {}), accessToken: ok.token });
    if (res.ok) {
      lastSent.set(id, w.key);
      failed.delete(id);
      status.lastSyncAt = Date.now();
      status.lastTitle = w.title;
      status.lastError = null;
      opts.log?.('anilist auto-sync wrote', { title: w.title.slice(0, 80) });
      return;
    }
    failed.add(id);
    const messages = (res as { messages?: string[] }).messages ?? [];
    const kind = classifyMessages(messages, Number((res as { status?: number }).status ?? 0));
    status.lastError = `${w.title}: ${kind === 'rate-limit' ? 'AniList asked to slow down' : messages[0] ?? 'AniList did not accept the change'}`;
    opts.log?.('anilist auto-sync failed', { title: w.title.slice(0, 80), kind });
  }

  function schedule(id: number): void {
    const t = timers.get(id);
    if (t) clearTimeout(t);
    timers.set(
      id,
      setTimeout(() => void send(id), opts.delayMs ?? AUTOSYNC_DELAY_MS)
    );
    // a write that failed earlier rides along with this change
    for (const f of failed) if (f !== id && !timers.has(f)) timers.set(f, setTimeout(() => void send(f), opts.delayMs ?? AUTOSYNC_DELAY_MS));
  }

  return {
    /** An IPC call finished: if it touched an entry, that entry is written soon. */
    onCall(channel: string, args: unknown[]): void {
      const which = entryOfCall(channel, args);
      if (!which) return;
      if (!settingsOk()) return;
      const id = 'libraryId' in which ? which.libraryId : getLibraryEntry(which.sourceId, which.animeId)?.id;
      if (id) schedule(id);
    },
    status(): AutoSyncStatus {
      const s = loadSettings(opts.dataDir);
      return { ...status, enabled: s.anilistAutoSync === true, waiting: timers.size + failed.size };
    },
    /** tests */
    flushNow: async (id: number) => send(id)
  };
}
