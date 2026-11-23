/**
 * The phone remote for the computer's player: the state the player
 * publishes and the commands a phone may send.
 */

export interface PlayerState {
  active: boolean;
  title?: string;
  anilistId?: number | null;
  number?: number | null;
  cover?: string;
  position?: number;
  duration?: number;
  paused?: boolean;
  volume?: number;
  muted?: boolean;
  canSkipOpening?: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
  source?: string;
  fullscreen?: boolean;
  /** the site's own player: only episode changes and Stop work */
  embed?: boolean;
  at?: number;
}

export type RemoteAction = 'toggle' | 'play' | 'pause' | 'seek' | 'skip' | 'volume' | 'mute' | 'skipOpening' | 'next' | 'prev' | 'fullscreen' | 'close';

export interface RemoteCommand {
  action: RemoteAction;
  value?: number;
}

const ACTIONS = new Set<RemoteAction>(['toggle', 'play', 'pause', 'seek', 'skip', 'volume', 'mute', 'skipOpening', 'next', 'prev', 'fullscreen', 'close']);

/** A command from a phone, checked; null when it is not one. */
export function cleanCommand(raw: unknown): RemoteCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = (raw as { action?: unknown }).action;
  if (typeof a !== 'string' || !ACTIONS.has(a as RemoteAction)) return null;
  const action = a as RemoteAction;
  const v = Number((raw as { value?: unknown }).value);
  if (action === 'seek') return Number.isFinite(v) && v >= 0 ? { action, value: Math.min(v, 24 * 3600) } : null;
  if (action === 'skip') return Number.isFinite(v) && v !== 0 ? { action, value: Math.max(-600, Math.min(600, v)) } : null;
  if (action === 'volume') return Number.isFinite(v) ? { action, value: Math.max(0, Math.min(1, v)) } : null;
  return { action };
}

/** Only player routes may be opened on the computer from a phone. */
export function cleanPlayRoute(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 600) return null;
  return /^#\/play\/[^/?#\s]+\/[^/?#\s]+\/[^/?#\s]+(\/[^/?#\s]+)?$/.test(raw) ? raw : null;
}

/** The state as sent: numbers bounded, strings cut. */
export function cleanState(raw: unknown): PlayerState {
  if (!raw || typeof raw !== 'object' || (raw as { active?: unknown }).active !== true) return { active: false, at: Date.now() };
  const r = raw as Record<string, unknown>;
  const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const str = (x: unknown, n: number): string | undefined => (typeof x === 'string' ? x.slice(0, n) : undefined);
  return {
    active: true,
    title: str(r.title, 300),
    anilistId: num(r.anilistId) ?? null,
    number: num(r.number) ?? null,
    cover: str(r.cover, 1000),
    position: num(r.position),
    duration: num(r.duration),
    paused: r.paused === true,
    volume: num(r.volume),
    muted: r.muted === true,
    canSkipOpening: r.canSkipOpening === true,
    hasPrev: r.hasPrev === true,
    hasNext: r.hasNext === true,
    source: str(r.source, 100),
    fullscreen: r.fullscreen === true,
    embed: r.embed === true,
    at: Date.now()
  };
}
