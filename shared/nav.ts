/**
 * Navigation history model. Pure functions over a parallel
 * stack that mirrors the browser's hash history, so back/forward
 * enablement is known even for native (mouse-button) navigation.
 */
export interface NavState {
  visited: string[];
  pos: number;
}

export function navInit(hash: string): NavState {
  return { visited: [hash], pos: 0 };
}

/** A new navigation: truncate any forward entries, then append. */
export function navNavigate(state: NavState, hash: string): NavState {
  if (hash === state.visited[state.pos]) return state;
  const visited = state.visited.slice(0, state.pos + 1);
  visited.push(hash);
  return { visited, pos: visited.length - 1 };
}

/**
 * Classify a hash change that came from anywhere (sidebar, in-page link,
 * native back/forward, launch restore) against the parallel stack.
 */
export function navObserve(state: NavState, hash: string): NavState {
  if (hash === state.visited[state.pos + 1]) {
    return { visited: state.visited, pos: state.pos + 1 };
  }
  if (hash === state.visited[state.pos - 1]) {
    return { visited: state.visited, pos: state.pos - 1 };
  }
  return navNavigate(state, hash);
}

export function canGoBack(state: NavState): boolean {
  return state.pos > 0;
}

export function canGoForward(state: NavState): boolean {
  return state.pos < state.visited.length - 1;
}

/**
 * The hash to open on launch when "restore last page" is enabled: the
 * saved page, except a saved player page falls back to Browse.
 */
export function restoredHash(saved: string | null, fallback: string): string {
  if (!saved || saved === fallback) return fallback;
  if (saved.startsWith('#/play/')) return '#/browse';
  return saved;
}
