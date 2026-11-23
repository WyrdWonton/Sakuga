/**
 * Learned server-name priority list. Names are learned from
 * successful getServers results (core/ipc.ts) and stored in the
 * server_names table; the user reorders them on the Sources & Extensions page
 * (moved the source controls out of Settings).
 */
import { getDb } from '../db/db';
import { mergeLearnedNames } from '../shared/source-priority';

export function serverNamePriority(): string[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT name FROM server_names ORDER BY position')
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

export function setServerNamePriority(names: string[]): void {
  const db = getDb();
  const clean: string[] = [];
  for (const n of names) {
    const s = String(n).trim();
    if (s !== '' && !clean.includes(s)) clean.push(s);
  }
  const now = Date.now();
  const tx = db.transaction((list: string[]) => {
    db.prepare('DELETE FROM server_names').run();
    const ins = db.prepare(
      'INSERT INTO server_names (name, position, learned_at) VALUES (?, ?, ?)'
    );
    list.forEach((n, i) => ins.run(n, i, now));
  });
  tx(clean);
}

/** Merge a fresh getServers result into the learned list. */
export function learnServerNames(names: string[]): void {
  const existing = serverNamePriority();
  const merged = mergeLearnedNames(existing, names);
  if (merged.length === existing.length) return;
  setServerNamePriority(merged);
}
