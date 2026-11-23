/**
 * Shared source display-name lookup (phase 6).
 *
 * The renderer re-creates views on every route change, so a module-level
 * map survives view swaps. Populated at startup; falls back to the raw
 * id when a source is unknown.
 */
import type { ExtensionInfo } from '../shared/ipc';

let names: Map<string, string> = new Map();

export async function refreshSourceNames(): Promise<void> {
  try {
    const exts: ExtensionInfo[] = await window.sakuga.listExtensions();
    const next = new Map(exts.map((e) => [e.id, e.name]));
    // manga sources' names too (the title page and Browse show them).
    const manga = await window.sakuga.mangaSources().catch(() => []);
    for (const m of manga) next.set(m.id, m.name);
    names = next;
  } catch {
    /* keep old names */
  }
}

export function sourceName(id: string): string {
  if (id === 'local') return 'Downloads'; // the app's own downloads
  return names.get(id) || id;
}
