/**
 * Blocked-request counters.
 *
 * Counts blocked requests per host for the session (this app run) and
 * all-time (persisted to <dataDir>/adblock-counters.json). Hostnames only —
 * never URLs — so the persisted data and the logs can never leak query
 * strings or paths.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Cap on persisted hosts so the file stays small. */
const MAX_HOSTS = 500;

export interface HostCount {
  host: string;
  count: number;
}

export class AdblockCounters {
  private readonly sessionCounts = new Map<string, number>();
  private readonly allTime = new Map<string, number>();

  constructor(private readonly persistPath: string | null) {
    if (persistPath !== null) {
      try {
        const raw = JSON.parse(fs.readFileSync(persistPath, 'utf8')) as {
          allTime?: [string, number][];
        };
        for (const [host, count] of raw.allTime ?? []) {
          if (typeof host === 'string' && typeof count === 'number') {
            this.allTime.set(host, count);
          }
        }
      } catch {
        // missing or corrupt file: start fresh
      }
    }
  }

  /** Count one blocked request for a host. */
  blocked(host: string): void {
    this.sessionCounts.set(host, (this.sessionCounts.get(host) ?? 0) + 1);
    this.allTime.set(host, (this.allTime.get(host) ?? 0) + 1);
  }

  sessionTotal(): number {
    return this.sum(this.sessionCounts);
  }

  allTimeTotal(): number {
    return this.sum(this.allTime);
  }

  /** Top n hosts by all-time count (deterministic tie-break by name). */
  top(n: number): HostCount[] {
    return [...this.allTime.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, n)
      .map(([host, count]) => ({ host, count }));
  }

  /** Persist the all-time counters (session counters reset on every start). */
  flush(): void {
    if (this.persistPath === null) return;
    const entries: [string, number][] = [...this.allTime.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_HOSTS)
      .map((e) => [e[0], e[1]]);
    fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
    const tmp = `${this.persistPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ allTime: entries }, null, 2));
    fs.renameSync(tmp, this.persistPath);
  }

  private sum(m: Map<string, number>): number {
    let n = 0;
    for (const v of m.values()) n += v;
    return n;
  }
}
