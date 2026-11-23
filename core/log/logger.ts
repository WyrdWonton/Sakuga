/**
 * Logger core.
 *
 * - Levels debug/info/warn/error; entries are {ts, level, component,
 *   message, fields?}.
 * - JSON-lines files <dataDir>/logs/sakuga-YYYYMMDD.log; a date file is
 *   partitioned (sakuga-YYYYMMDD-2.log, ...) once it exceeds maxFileBytes.
 * - At most maxFiles files / maxTotalBytes kept (oldest deleted first).
 * - Writes are buffered and flushed on an unref'd timer (default 500 ms)
 *   and synchronously on process exit, so logging never blocks callers.
 * - In-memory ring buffer of the last ringSize entries (default 2000).
 * - Every message and field value passes through redact() BEFORE storage.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LogEntry, LogLevel } from '../../shared/log';
import { LOG_LEVELS } from '../../shared/log';
import { makeRedact, redactValue, type RedactOptions, type RedactFn } from './redact';

const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export interface LoggerOptions extends RedactOptions {
  dataDir: string;
  maxFileBytes?: number; // default 5 MB
  maxFiles?: number; // default 10
  maxTotalBytes?: number; // default 50 MB
  ringSize?: number; // default 2000
  flushIntervalMs?: number; // default 500
  minLevel?: LogLevel; // default 'debug'
}

const MAX_MESSAGE = 10_000;
const MAX_COMPONENT = 64;

function dayStamp(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function partitionName(date: string, part: number): string {
  return `sakuga-${date}${part > 1 ? `-${part}` : ''}.log`;
}

export class Logger {
  private logDir: string;
  private redact: RedactFn;
  private ringBuf: LogEntry[] = [];
  private pending: string[] = [];
  private currentFile = '';
  private currentBytes = 0;
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private closed = false;

  private maxFileBytes: number;
  private maxFiles: number;
  private maxTotalBytes: number;
  private ringSize: number;
  private minLevel: LogLevel;

  constructor(private opts: LoggerOptions) {
    this.logDir = path.join(opts.dataDir, 'logs');
    this.maxFileBytes = opts.maxFileBytes ?? 5 * 1024 * 1024;
    this.maxFiles = opts.maxFiles ?? 10;
    this.maxTotalBytes = opts.maxTotalBytes ?? 50 * 1024 * 1024;
    this.ringSize = opts.ringSize ?? 2000;
    this.minLevel = opts.minLevel ?? 'debug';
    this.redact = makeRedact(opts);
    fs.mkdirSync(this.logDir, { recursive: true });
    this.timer = setInterval(() => {
      void this.flush();
    }, opts.flushIntervalMs ?? 500);
    this.timer.unref?.();
    // Buffer must survive until the very end; flush synchronously on exit.
    process.on('exit', () => this.flushSync());
  }

  /** Update the exact Client ID value to scrub (settings changed). */
  setClientSecret(id: string | null): void {
    this.opts.malClientId = id;
    this.redact = makeRedact(this.opts);
  }

  /** Public redaction hook (used by the IPC log wrapper). */
  redactText(s: string): string {
    return this.redact(s);
  }

  /** Last ringSize entries, oldest first. */
  ring(): LogEntry[] {
    return this.ringBuf.slice();
  }

  /** Directory holding the JSONL log files. */
  logsDir(): string {
    return this.logDir;
  }

  /** Delete all .log files in the log dir (the in-memory ring is kept). */
  clear(): void {
    try {
      for (const f of fs.readdirSync(this.logDir)) {
        if (f.endsWith('.log')) fs.rmSync(path.join(this.logDir, f), { force: true });
      }
    } catch {
      /* log dir missing or unreadable — nothing to clear */
    }
  }

  log(
    level: LogLevel,
    component: string,
    message: string,
    fields?: Record<string, unknown>
  ): void {
    if (this.closed) return;
    if (ORDER[level] < ORDER[this.minLevel]) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      component: this.redact(String(component)).slice(0, MAX_COMPONENT),
      message: this.redact(String(message)).slice(0, MAX_MESSAGE)
    };
    if (fields !== undefined) {
      const f = redactValue(fields, this.redact);
      entry.fields =
        f && typeof f === 'object' && !Array.isArray(f)
          ? (f as Record<string, unknown>)
          : { value: f };
    }
    this.ringBuf.push(entry);
    if (this.ringBuf.length > this.ringSize) this.ringBuf.shift();
    this.pending.push(JSON.stringify(entry));
  }

  debug(component: string, message: string, fields?: Record<string, unknown>): void {
    this.log('debug', component, message, fields);
  }
  info(component: string, message: string, fields?: Record<string, unknown>): void {
    this.log('info', component, message, fields);
  }
  warn(component: string, message: string, fields?: Record<string, unknown>): void {
    this.log('warn', component, message, fields);
  }
  error(component: string, message: string, fields?: Record<string, unknown>): void {
    this.log('error', component, message, fields);
  }

  /** Flush buffered lines to disk. Serialised; safe to call concurrently. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.doFlush());
    return this.flushing;
  }

  /** Synchronous flush used on process exit (and in tests). */
  flushSync(): void {
    if (this.pending.length === 0) return;
    const lines = this.pending.splice(0);
    for (const line of lines) {
      this.ensureCurrent();
      if (
        this.currentBytes > 0 &&
        this.currentBytes + line.length + 1 > this.maxFileBytes
      ) {
        this.rotate();
      }
      fs.appendFileSync(this.currentFile, line + '\n');
      this.currentBytes += line.length + 1;
    }
  }

  /** Stop the timer and flush everything to disk. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.flushSync();
    this.cleanup();
  }

  private async doFlush(): Promise<void> {
    if (this.pending.length === 0) return;
    const lines = this.pending.splice(0);
    for (const line of lines) {
      this.ensureCurrent();
      if (
        this.currentBytes > 0 &&
        this.currentBytes + line.length + 1 > this.maxFileBytes
      ) {
        this.rotate();
      }
      await fsp.appendFile(this.currentFile, line + '\n');
      this.currentBytes += line.length + 1;
    }
    try {
      this.cleanup();
    } catch {
      /* cleanup must never break logging */
    }
  }

  /** Point currentFile at today's date file (first non-full partition). */
  private ensureCurrent(): void {
    const date = dayStamp(new Date());
    if (this.currentFile && path.basename(this.currentFile).startsWith(`sakuga-${date}`)) {
      return;
    }
    let part = 1;
    for (;;) {
      const name = partitionName(date, part);
      const p = path.join(this.logDir, name);
      const size = fs.existsSync(p) ? fs.statSync(p).size : 0;
      if (size < this.maxFileBytes) {
        this.currentFile = p;
        this.currentBytes = size;
        return;
      }
      part++;
    }
  }

  /** Move to a fresh partition of the current date. */
  private rotate(): void {
    const date = dayStamp(new Date());
    let part = 1;
    for (;;) {
      const p = path.join(this.logDir, partitionName(date, part));
      if (!fs.existsSync(p)) {
        this.currentFile = p;
        this.currentBytes = 0;
        return;
      }
      part++;
    }
  }

  /** Enforce the file count and total size caps (oldest first). */
  private cleanup(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.logDir);
    } catch {
      return;
    }
    const files: { p: string; key: string; size: number }[] = [];
    for (const n of names) {
      const m = /^sakuga-(\d{8})(?:-(\d+))?\.log$/.exec(n);
      if (!m) continue;
      const p = path.join(this.logDir, n);
      try {
        files.push({ p, key: `${m[1]}-${m[2] ?? '1'}`, size: fs.statSync(p).size });
      } catch {
        /* gone already */
      }
    }
    files.sort((a, b) => a.key.localeCompare(b.key));
    while (files.length > this.maxFiles) {
      const f = files.shift()!;
      try {
        fs.unlinkSync(f.p);
      } catch {
        /* ignore */
      }
    }
    let total = files.reduce((s, f) => s + f.size, 0);
    while (total > this.maxTotalBytes && files.length > 1) {
      const f = files.shift()!;
      try {
        fs.unlinkSync(f.p);
      } catch {
        /* ignore */
      }
      total -= f.size;
    }
  }
}

export function createLogger(opts: LoggerOptions): Logger {
  return new Logger(opts);
}

export { LOG_LEVELS };
