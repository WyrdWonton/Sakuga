/**
 * Step 14c: sub/dub preference.
 *
 * Pure helpers for choosing a server variant by name. The Server type only
 * carries a name and id, so "the type indicates sub or dub" means the name
 * does (e.g. "Sub Streaming", "DUB", "Vidsub"). Used everywhere a server is
 * chosen automatically (the player's fallback queue).
 */
import type { Server } from './extension-api';

export type ServerVariant = 'sub' | 'dub';

/** Sub/dub playback preference stored in SettingsData. */
export type SubDubPref = 'none' | ServerVariant;

/**
 * Classify a server name as sub, dub, or neither, on whole words only
 * ("Sub", "SUB", "(dub)", "· Dub", "Subbed", "H-SUB"); a word that merely
 * contains the letters ("Vidsub", "Dubai") does not count. When a
 * name holds both words ("Sub/Dub"), the first one wins.
 */
export function classifyServerVariant(name: string): ServerVariant | null {
  const m = /(?:^|[^a-z])(sub|subs|subbed|dub|dubs|dubbed)(?![a-z])/i.exec(name);
  if (!m) return null;
  return m[1].toLowerCase().startsWith('sub') ? 'sub' : 'dub';
}

/** The variant a server plays: what the source states, else its name. */
export function serverVariant(s: Pick<Server, 'name'> & { variant?: unknown }): ServerVariant | null {
  if (s.variant === 'sub' || s.variant === 'dub') return s.variant;
  return classifyServerVariant(s.name);
}

/** A server name without its variant words: "HD-1 · Dub" -> "hd-1". */
export function serverBaseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/(?:^|[^a-z])(sub|subs|subbed|dub|dubs|dubbed)(?![a-z])/g, ' ')
    .replace(/[()[\]·|,:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface StartQueueOptions {
  /** The Sub / dub preference. */
  prefs: SubDubPref;
  /** The server name the last episode played on, if any. */
  lastName?: string;
  /** How many attempts the queue holds (default 4). */
  max?: number;
}

/**
 * the order the player tries servers in when it chooses itself.
 * `ordered` is the full fallback order (last good, preferred name, ad-free
 * first — shared/server-fallback.ts), NOT yet cut to the attempt count, so a
 * preferred-variant server further down the list can still be reached.
 *
 *  - 'none': the list order, except that the server the last episode played
 *    on goes first (continuing a series keeps its server).
 *  - 'sub' / 'dub': servers of that variant first, then servers that state no
 *    variant, then the other variant (list order kept inside each group, so
 *    ad-free servers stay ahead); inside the preferred group, the last
 *    episode's server — or the same server in the preferred variant
 *    ("HD-1 · Sub" -> "HD-1 · Dub") — goes first.
 */
export function startQueue(ordered: Server[], opts: StartQueueOptions): Server[] {
  const max = Math.max(1, Math.floor(opts.max ?? 4));
  const want: ServerVariant | null = opts.prefs === 'sub' || opts.prefs === 'dub' ? opts.prefs : null;
  let list = ordered.slice();
  if (want) {
    const rank = (s: Server): number => {
      const v = serverVariant(s);
      return v === want ? 0 : v === null ? 1 : 2;
    };
    list = list.map((s, i) => ({ s, i, r: rank(s) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.s);
  }
  const last = opts.lastName;
  if (last) {
    let same = list.find((s) => s.name === last && (!want || serverVariant(s) !== (want === 'sub' ? 'dub' : 'sub')));
    if (!same && want) {
      const base = serverBaseName(last);
      same = list.find((s) => serverVariant(s) === want && serverBaseName(s.name) === base);
    }
    if (same) list = [same, ...list.filter((s) => s !== same)];
  }
  return list.slice(0, max);
}

/**
 * Pick the server to start with for the given preference:
 *  - 'sub'  -> first server whose name indicates sub, else first dub, else first
 *  - 'dub'  -> first server whose name indicates dub, else first sub, else first
 *  - 'none' -> first server
 * When `embedServerIds` is given, non-embed servers of a variant are preferred
 * over embed servers of the same variant, and a 'none' preference skips known
 * embed servers.
 * Returns null only for an empty list.
 */
export function pickServer(
  servers: Server[],
  prefs: SubDubPref,
  embedServerIds?: string[]
): Server | null {
  if (servers.length === 0) return null;
  const embed = new Set(embedServerIds ?? []);
  const want: ServerVariant | null =
    prefs === 'sub' ? 'sub' : prefs === 'dub' ? 'dub' : null;
  const byVariant = (v: ServerVariant, nonEmbedOnly: boolean): Server | null => {
    for (const s of servers) {
      if (nonEmbedOnly && embed.size > 0 && embed.has(s.id)) continue;
      if (serverVariant(s) === v) return s;
    }
    return null;
  };
  if (want === null) {
    if (embed.size > 0) {
      for (const s of servers) if (!embed.has(s.id)) return s;
    }
    return servers[0];
  }
  const other: ServerVariant = want === 'sub' ? 'dub' : 'sub';
  return (
    byVariant(want, true) ??
    byVariant(want, false) ??
    byVariant(other, true) ??
    byVariant(other, false) ??
    servers[0]
  );
}
