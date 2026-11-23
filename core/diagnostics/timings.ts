/**
 * Startup milestone timings. Marked from core/main.ts;
 * milliseconds since process start so they stay meaningful in reports.
 */
export type StartupMilestone = 'ready' | 'db' | 'extensions' | 'window';

const t0 = Date.now();
const marks = new Map<StartupMilestone, number>();

export function markStartup(name: StartupMilestone): void {
  marks.set(name, Date.now() - t0);
}

export function startupTimings(): Partial<Record<StartupMilestone, number>> {
  return Object.fromEntries(marks);
}
