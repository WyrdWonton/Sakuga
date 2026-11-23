/**
 * Playback session traces.
 * Keeps the last 20 sessions in the renderer and forwards each finished
 * (or evicted) session to the main logger via the validated log bridge.
 * Pure logic except for the final send(), so it is unit-testable offline.
 */
export interface PlaybackEvent {
  /** Milliseconds since the session started. */
  t: number;
  kind: string;
  detail?: string;
}

export interface PlaybackSession {
  startedAt: string;
  startMs: number;
  sourceId: string;
  animeId: string;
  episodeId: string;
  serverId: string | null;
  streamType: 'hls' | 'mp4' | 'embed' | null;
  events: PlaybackEvent[];
  ended: boolean;
}

const MAX_SESSIONS = 20;
const MAX_EVENTS = 500;

const sessions: PlaybackSession[] = [];

function send(s: PlaybackSession): void {
  try {
    window.sakuga.log(
      'info',
      'playback',
      s.ended ? 'playback session ended' : 'playback session evicted',
      { session: s }
    );
  } catch {
    /* bridge unavailable (e.g. unit tests) */
  }
}

export function startSession(
  sourceId: string,
  animeId: string,
  episodeId: string
): PlaybackSession {
  const s: PlaybackSession = {
    startedAt: new Date().toISOString(),
    startMs: Date.now(),
    sourceId,
    animeId,
    episodeId,
    serverId: null,
    streamType: null,
    events: [{ t: 0, kind: 'start' }],
    ended: false
  };
  sessions.push(s);
  while (sessions.length > MAX_SESSIONS) {
    const old = sessions.shift()!;
    if (!old.ended) {
      old.ended = true;
      send(old);
    }
  }
  return s;
}

export function addEvent(s: PlaybackSession, kind: string, detail?: string): void {
  if (s.events.length >= MAX_EVENTS) return;
  s.events.push({ t: Date.now() - s.startMs, kind, detail });
}

export function endSession(s: PlaybackSession, detail?: string): void {
  if (s.ended) return;
  s.ended = true;
  addEvent(s, 'end', detail);
  send(s);
}

export function recentSessions(): PlaybackSession[] {
  return sessions.slice();
}

export function resetPlaybackTraces(): void {
  for (const s of sessions) {
    if (!s.ended) {
      s.ended = true;
      send(s);
    }
  }
  sessions.length = 0;
}
