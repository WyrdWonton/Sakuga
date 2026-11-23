/**
 * Player keyboard shortcuts.
 * Single source of truth: rendered in the player's "?" overlay and in
 * Settings > Help, so the two listings can never drift apart.
 */
export interface ShortcutDef {
  /** Display keys, e.g. "Space" or "← / →". */
  keys: string;
  /** Display action. */
  action: string;
}

export const PLAYER_SHORTCUTS: ShortcutDef[] = [
  { keys: 'Space', action: 'Play / pause' },
  { keys: '← / →', action: 'Seek 5 seconds back / forward' },
  { keys: '↑ / ↓', action: 'Volume up / down' },
  { keys: 'F', action: 'Toggle fullscreen' },
  { keys: '- / +', action: 'Playback speed down / up' },
  { keys: 'O', action: 'Skip opening (while in the opening range)' },
  { keys: '?', action: 'Show this list' }
];
