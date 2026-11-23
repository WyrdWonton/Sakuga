/**
 * manga reader pages arrive as `mangacache://<hash>` links from the
 * manga cache; the phone loads the same file from the computer at
 * `/mcache/<hash>`. (covers go through `ui/cover.ts` like anime
 * covers; the main process routes a manga source's images to this cache.)
 */
import { isRemote } from '../remote/capabilities';

export function mangaSrc(u: string): string {
  if (!u) return '';
  return isRemote() ? u.replace(/^mangacache:\/\//, '/mcache/') : u;
}
