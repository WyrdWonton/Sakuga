/**
 * Log types shared between main, preload bridge and renderer.
 */
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * One log entry. Component tags in use: `main`, `renderer`, `ipc`,
 * `ext:<id>`, `net`, `player`, `db`, `mal`, `ui`.
 */
export interface LogEntry {
  /** ISO timestamp. */
  ts: string;
  level: LogLevel;
  component: string;
  message: string;
  fields?: Record<string, unknown>;
}
