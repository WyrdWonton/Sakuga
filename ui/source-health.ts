/**
 * Reusable source-health widgets.
 *
 * renderSourceHealthRow() is the full row used on the Sources & Extensions
 * page — since that page is its only home (Settings no longer
 * shows sources at all): dot, name, stats text, and a
 * "Test this source" button with timing + error output. loadHealthMap()
 * feeds both that row and the small dots shown in Browse.
 */
import type {
  ExtensionProbeResult,
  HealthLevel,
  SourceHealth
} from '../shared/extension-api';

const HEALTH_TTL_MS = 60 * 1000;
let healthCache: { map: Record<string, SourceHealth>; at: number } | null =
  null;

/** Health map keyed by extension id; errors degrade to an empty map. */
export async function loadHealthMap(
  force = false
): Promise<Record<string, SourceHealth>> {
  if (!force && healthCache && Date.now() - healthCache.at < HEALTH_TTL_MS) {
    return healthCache.map;
  }
  const map = await window.sakuga
    .extensionHealth()
    .catch(((): Record<string, SourceHealth> => ({})));
  healthCache = { map, at: Date.now() };
  return map;
}

export function healthTitle(level: HealthLevel): string {
  switch (level) {
    case 'green':
      return 'Healthy: 90% or more of the last 20 calls succeeded.';
    case 'yellow':
      return 'Unstable: 50-90% of the last 20 calls succeeded.';
    case 'red':
      return 'Failing: under 50% of the last 20 calls succeeded, or no success in 24 hours.';
    default:
      return 'Unknown: no calls recorded yet.';
  }
}

export function timeAgo(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** One-line summary of a SourceHealth for the row detail text. */
export function describeHealth(h: SourceHealth | undefined): string {
  if (!h || h.calls === 0) return 'no calls recorded yet';
  const parts: string[] = [];
  if (h.successRate !== null) {
    parts.push(`${Math.round(h.successRate * 100)}% of recent calls ok`);
  }
  parts.push(`${h.calls} call${h.calls === 1 ? '' : 's'}`);
  if (h.lastSuccessAt) parts.push(`last ok ${timeAgo(h.lastSuccessAt)}`);
  if (h.lastError) parts.push(`last error: ${h.lastError.slice(0, 120)}`);
  return parts.join(' · ');
}

export interface HealthRowOpts {
  sourceId: string;
  name: string;
  /** False when the source is disabled or failed to load; probe stays off. */
  enabled: boolean;
  /** Load-failure reason from the registry, when present. */
  loadError?: string;
}

/**
 * Render one reusable health row (dot + name + stats + Test this source)
 * into `host`, plus a result line under it for probe output.
 */
export function renderSourceHealthRow(
  host: HTMLElement,
  opts: HealthRowOpts
): void {
  const row = document.createElement('div');
  row.className = 'sh-row';
  row.dataset.id = opts.sourceId;

  const dot = document.createElement('span');
  dot.className = 'sh-dot gray';
  dot.title = healthTitle('gray');
  row.appendChild(dot);

  const name = document.createElement('span');
  name.className = 'sh-name';
  name.textContent = opts.name;
  row.appendChild(name);

  const detail = document.createElement('span');
  detail.className = 'sh-detail small';
  detail.textContent = opts.loadError
    ? `failed to load: ${opts.loadError}`
    : 'loading…';
  row.appendChild(detail);

  const testBtn = document.createElement('button');
  testBtn.className = 'btn-ghost sh-test';
  testBtn.type = 'button';
  testBtn.textContent = 'Test this source';
  if (!opts.enabled) {
    testBtn.disabled = true;
    testBtn.title = 'Enable this source to test it.';
  }
  row.appendChild(testBtn);

  const result = document.createElement('div');
  result.className = 'sh-result small';
  result.hidden = true;

  host.appendChild(row);
  host.appendChild(result);

  function paint(h: SourceHealth | undefined): void {
    if (opts.loadError) return;
    const level: HealthLevel = h?.status ?? 'gray';
    dot.className = `sh-dot ${level}`;
    dot.title = healthTitle(level);
    detail.textContent = describeHealth(h);
  }

  void loadHealthMap().then((map) => paint(map[opts.sourceId]));

  testBtn.addEventListener('click', () => {
    testBtn.disabled = true;
    result.hidden = false;
    result.classList.remove('error-text');
    result.textContent = 'Running probe…';
    void window.sakuga
      .testExtension(opts.sourceId)
      .then((r) => {
        showProbeResult(r);
        // The probe calls count toward the window; refresh the dot.
        void loadHealthMap(true).then((map) => paint(map[opts.sourceId]));
      })
      .catch((e) => {
        result.classList.add('error-text');
        result.textContent = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        testBtn.disabled = false;
      });
  });

  function showProbeResult(r: ExtensionProbeResult): void {
    const s = r.search;
    const parts: string[] = [
      s.ok
        ? `search ${s.ms} ms · ${s.count ?? 0} result${(s.count ?? 0) === 1 ? '' : 's'}`
        : `search failed: ${s.error ?? 'unknown error'}`
    ];
    if (r.getLatest) {
      const g = r.getLatest;
      parts.push(
        g.ok
          ? `getLatest ${g.ms} ms · ${g.count ?? 0} item${(g.count ?? 0) === 1 ? '' : 's'}`
          : `getLatest failed: ${g.error ?? 'unknown error'}`
      );
    }
    result.textContent = parts.join(' · ');
  }
}
