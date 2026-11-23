/**
 * Pure priority-ordering helpers: source ordering, learned
 * server-name merging, and server list ordering by learned names.
 * No I/O, no DOM: runs in renderer, main, and node tests.
 */
import type { Server } from './extension-api';

/**
 * Rank map for source ids: the default source first (rank 0), then the
 * user's priority list in order; sources not in either get no rank
 * (callers treat a missing rank as "after everything").
 */
export function rankSources(
  priority: string[],
  defaultId: string | null
): Map<string, number> {
  const m = new Map<string, number>();
  let next = 0;
  if (defaultId !== null) m.set(defaultId, next++);
  for (const id of priority) if (!m.has(id)) m.set(id, next++);
  return m;
}

/**
 * Order source ids: default source first, then the user's priority list,
 * then any remaining sources in their given (stable) order.
 */
export function orderSourceIds(
  ids: string[],
  priority: string[],
  defaultId: string | null
): string[] {
  const rank = rankSources(priority, defaultId);
  return [...ids].sort(
    (a, b) =>
      (rank.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(b) ?? Number.MAX_SAFE_INTEGER)
  );
}

/**
 * Merge newly observed server names into the learned list: existing order
 * is kept, unknown names are appended in first-seen order.
 */
export function mergeLearnedNames(
  existing: string[],
  incoming: string[]
): string[] {
  const out = [...existing];
  const seen = new Set(out);
  for (const n of incoming) {
    const name = String(n).trim();
    if (name === '' || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Reorder a source's server list by the learned name priority: servers
 * whose name appears in `priority` come first (in that order), the rest
 * keep their original relative order. Stable.
 */
export function sortServersByPriority(
  servers: Server[],
  priority: string[]
): Server[] {
  if (priority.length === 0) return [...servers];
  const rank = new Map<string, number>();
  priority.forEach((n, i) => {
    if (!rank.has(n)) rank.set(n, i);
  });
  return servers
    .map((s, i) => ({
      s,
      i,
      r: rank.has(s.name) ? rank.get(s.name) as number : Number.MAX_SAFE_INTEGER
    }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.s);
}

/** Sanitize a user-supplied source priority list (unique, capped). */
export function sanitizeSourcePriority(v: unknown, max = 100): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const s = x.trim();
    if (s === '' || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}
