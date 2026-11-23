/**
 * Phone offline sync: what the phone recorded while the computer
 * could not be reached, applied once when it can.
 *
 * Each event is the call the phone would have made (`progress:save` /
 * `manga:progress:save`) with the time it happened. It is replayed through
 * the app's own handler (so the library, history and AniList auto-sync see it
 * exactly as a live call), unless the computer already has a newer record of
 * that episode / chapter. "Watched" is never undone: the handlers keep it.
 */
import { getDb } from '../db/db';
import type { IpcHandler } from './log/ipc-log';

export interface OfflineEvent {
  channel: 'progress:save' | 'manga:progress:save';
  args: unknown[];
  /** when it happened on the phone (epoch ms) */
  at: number;
}

export interface SyncResult {
  applied: number;
  skippedNewer: number;
  rejected: number;
}

/** updated_at of the computer's record for the event's episode / chapter, or 0. */
function currentStamp(ev: OfflineEvent): number {
  const d = getDb();
  if (ev.channel === 'progress:save') {
    const [sourceId, animeId, episodeId] = ev.args as [string, string, string];
    const r = d.prepare('SELECT updated_at FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?').get(String(sourceId), String(animeId), String(episodeId)) as { updated_at: number } | undefined;
    return r ? Number(r.updated_at) : 0;
  }
  const p = (ev.args[0] ?? {}) as { sourceId?: unknown; mangaId?: unknown; chapterId?: unknown };
  const r = d.prepare('SELECT updated_at FROM manga_progress WHERE source_id = ? AND manga_id = ? AND chapter_id = ?').get(String(p.sourceId), String(p.mangaId), String(p.chapterId)) as { updated_at: number } | undefined;
  return r ? Number(r.updated_at) : 0;
}

/** The record says when it happened (on the phone), not when it arrived. */
function stamp(ev: OfflineEvent): void {
  const d = getDb();
  if (ev.channel === 'progress:save') {
    const [sourceId, animeId, episodeId] = ev.args as [string, string, string];
    d.prepare('UPDATE episode_progress SET updated_at = ? WHERE source_id = ? AND anime_id = ? AND episode_id = ?').run(ev.at, String(sourceId), String(animeId), String(episodeId));
    return;
  }
  const p = (ev.args[0] ?? {}) as { sourceId?: unknown; mangaId?: unknown; chapterId?: unknown };
  d.prepare('UPDATE manga_progress SET updated_at = ? WHERE source_id = ? AND manga_id = ? AND chapter_id = ?').run(ev.at, String(p.sourceId), String(p.mangaId), String(p.chapterId));
}

export function validEvent(x: unknown): x is OfflineEvent {
  if (!x || typeof x !== 'object') return false;
  const e = x as Record<string, unknown>;
  if (e.channel !== 'progress:save' && e.channel !== 'manga:progress:save') return false;
  if (!Array.isArray(e.args) || e.args.length > 8) return false;
  const at = Number(e.at);
  // a phone clock may be off; nothing from the future beyond a day, nothing before 2020
  return Number.isFinite(at) && at > 1577836800000 && at < Date.now() + 86_400_000;
}

export async function applyOfflineEvents(events: unknown, handlers: ReadonlyMap<string, IpcHandler>): Promise<SyncResult> {
  const out: SyncResult = { applied: 0, skippedNewer: 0, rejected: 0 };
  const list = (Array.isArray(events) ? events : []).slice(0, 5000);
  // oldest first, so the last thing the phone did is the last thing applied
  const sorted = list.filter(validEvent).sort((a, b) => a.at - b.at);
  out.rejected = list.length - sorted.length;
  for (const ev of sorted) {
    const h = handlers.get(ev.channel);
    if (!h) {
      out.rejected++;
      continue;
    }
    try {
      if (currentStamp(ev) > ev.at) {
        out.skippedNewer++;
        continue;
      }
      await h({} as never, ...ev.args);
      stamp(ev);
      out.applied++;
    } catch {
      out.rejected++;
    }
  }
  return out;
}
