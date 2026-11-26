/**
 * The download queue: jobs from the database, a few at a time,
 * with pause / resume / retry / cancel, automatic retries with a growing
 * wait, and resume after a restart (partial data is kept per job).
 *
 * Everything outside the queue is injected (extensions, network, settings,
 * what happens after a download), so the whole engine runs in tests against
 * a local HTTP server.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  itemBaseName,
  itemKey,
  orderServersForDownload,
  qualityOf,
  type DownloadAudio,
  type DownloadJobInfo,
  type DownloadRequest,
  type QualityPref,
  type RecordItem,
  type ServerLike,
  isThumbnailTrack,
  subtitleLang
} from '../../shared/downloads';
import type { Stream } from '../../shared/extension-api';
import {
  clearFinished,
  getJob,
  insertJob,
  listJobs,
  nextQueued,
  openJobFor,
  requeueInterrupted,
  setStateWhere,
  switchJobSource,
  updateJob,
  type DownloadJob
} from '../../db/downloads';
import { DownloadError, downloadFile, downloadHls, downloadSmall, type DlFetch } from './fetchers';
import { partialDir, titleDir, upsertItem } from './records';

type Err = { error: true; message: string };
const isErr = (x: unknown): x is Err => !!x && typeof x === 'object' && (x as { error?: unknown }).error === true;

export interface ManagerDeps {
  getServers(sourceId: string, episodeId: string): Promise<ServerLike[] | Err>;
  getStream(sourceId: string, serverId: string): Promise<Stream | Err>;
  /** manga: the chapter's page images */
  getPages(sourceId: string, chapterId: string): Promise<Array<{ url: string; headers?: Record<string, string> }> | Err>;
  /** the network for one source's requests (its header rules applied) */
  fetchFor(sourceId: string, stream: Stream | null): DlFetch;
  learnedServers(): string[];
  concurrency(): number;
  /** already downloaded (same title, number and audio)? */
  alreadyHave(req: { media: 'anime' | 'manga'; anilistId: number | null; sourceId: string; animeId: string; number: number; audio: DownloadAudio | null }): boolean;
  /** a download finished: rescan, link the title, tell the UI */
  onFinished(job: DownloadJob, dir: string, item: RecordItem): void;
  onChange(): void;
  log(msg: string, data?: Record<string, unknown>): void;
  /** retry waits; tests pass a fast one */
  retryDelayMs?(attempt: number): number;
}

const MAX_ATTEMPTS = 3;

interface Live {
  ctrl: AbortController;
  done: number;
  total: number;
  unit: 'bytes' | 'parts';
  samples: Array<{ t: number; n: number }>;
}

export class DownloadManager {
  private live = new Map<number, Live>();
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private started = false;
  private lastEmit = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: ManagerDeps) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    const n = requeueInterrupted();
    if (n > 0) this.d.log('downloads resumed after restart', { jobs: n });
    this.pump();
  }

  stop(): void {
    this.started = false;
    for (const l of this.live.values()) l.ctrl.abort();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  list(): DownloadJobInfo[] {
    return listJobs().map((j) => {
      const l = this.live.get(j.id);
      if (!l) return j;
      return { ...j, bytesDone: l.done, bytesTotal: l.total, unit: l.unit, speed: speedOf(l) };
    });
  }

  /** Queue episodes/chapters; ones already downloaded or queued are skipped. */
  add(req: DownloadRequest, folder: string): { added: number; skipped: number } {
    let added = 0;
    let skipped = 0;
    for (const it of req.items) {
      const have = this.d.alreadyHave({ media: req.media, anilistId: req.anilistId, sourceId: req.sourceId, animeId: req.animeId, number: it.number, audio: req.audio });
      if (have || openJobFor(req.media, req.sourceId, it.episodeId)) {
        skipped++;
        continue;
      }
      insertJob({
        media: req.media,
        title: req.title,
        anilistId: req.anilistId,
        cover: req.cover,
        sourceId: req.sourceId,
        animeId: req.animeId,
        episodeId: it.episodeId,
        number: it.number,
        audio: req.audio,
        quality: req.quality,
        folder
      });
      added++;
    }
    this.changed(true);
    this.pump();
    return { added, skipped };
  }

  pause(id: number): void {
    const j = getJob(id);
    if (!j || (j.state !== 'queued' && j.state !== 'downloading')) return;
    updateJob(id, { state: 'paused' });
    this.live.get(id)?.ctrl.abort();
    this.changed(true);
  }

  resume(id: number): void {
    const j = getJob(id);
    if (!j || (j.state !== 'paused' && j.state !== 'failed')) return;
    updateJob(id, { state: 'queued', error: '', attempts: j.state === 'failed' ? 0 : j.attempts });
    this.changed(true);
    this.pump();
  }

  retry(id: number): void {
    this.resume(id);
  }

  cancel(id: number): void {
    const j = getJob(id);
    if (!j || j.state === 'done' || j.state === 'cancelled') return;
    updateJob(id, { state: 'cancelled' });
    const l = this.live.get(id);
    if (l) l.ctrl.abort();
    else removeWork(j);
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.changed(true);
  }

  /** download this job from another source (its partial data is dropped). */
  switchSource(id: number, to: { sourceId: string; animeId: string; episodeId: string }): void {
    const j = getJob(id);
    if (!j || j.state === 'done' || j.state === 'cancelled') return;
    this.live.get(id)?.ctrl.abort();
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    removeWork(j);
    switchJobSource(id, to.sourceId, to.animeId, to.episodeId);
    this.changed(true);
    // an aborted run finishes on its own; start the job again once it has
    setTimeout(() => this.pump(), 50);
  }

  pauseAll(): void {
    setStateWhere(['queued'], 'paused');
    for (const [id, l] of this.live) {
      updateJob(id, { state: 'paused' });
      l.ctrl.abort();
    }
    this.changed(true);
  }

  resumeAll(): void {
    setStateWhere(['paused'], 'queued');
    this.changed(true);
    this.pump();
  }

  clearFinished(): number {
    const n = clearFinished();
    this.changed(true);
    return n;
  }

  private pump(): void {
    if (!this.started) return;
    while (this.live.size < Math.max(1, Math.min(3, this.d.concurrency()))) {
      const j = nextQueued();
      if (!j || this.live.has(j.id)) return;
      this.run(j);
    }
  }

  private run(job: DownloadJob): void {
    const l: Live = { ctrl: new AbortController(), done: job.bytesDone, total: job.bytesTotal, unit: 'bytes', samples: [] };
    this.live.set(job.id, l);
    updateJob(job.id, { state: 'downloading', error: '' });
    this.changed(true);
    const work = job.media === 'manga' ? this.chapter(job, l) : this.episode(job, l);
    work
      .then(({ dir, item }) => {
        if (this.live.get(job.id) === l) this.live.delete(job.id);
        updateJob(job.id, { state: 'done', bytesDone: item.bytes, bytesTotal: item.bytes, error: '' });
        removeWork(job);
        this.d.log('download finished', { id: job.id, title: job.title, number: job.number, bytes: item.bytes });
        try {
          this.d.onFinished(job, dir, item);
        } catch (e) {
          this.d.log('after-download step failed', { error: e instanceof Error ? e.message : String(e) });
        }
      })
      .catch((e: unknown) => {
        if (this.live.get(job.id) === l) this.live.delete(job.id);
        const now = getJob(job.id);
        if (!now) return;
        // switched to another source while this ran: the new run decides
        if (now.sourceId !== job.sourceId || now.episodeId !== job.episodeId) {
          this.changed(true);
          return;
        }
        if (now.state === 'paused') {
          updateJob(job.id, { bytesDone: l.done, bytesTotal: l.total });
        } else if (now.state === 'cancelled') {
          removeWork(job);
        } else {
          const err = e instanceof DownloadError ? e : new DownloadError(e instanceof Error ? e.message : String(e), true);
          const attempts = now.attempts + 1;
          if (err.retry && attempts < MAX_ATTEMPTS) {
            const wait = this.d.retryDelayMs ? this.d.retryDelayMs(attempts) : 5000 * 2 ** (attempts - 1);
            updateJob(job.id, { state: 'paused', error: `${err.message} — trying again shortly`, attempts, bytesDone: l.done, bytesTotal: l.total });
            const t = setTimeout(() => {
              this.timers.delete(job.id);
              const j = getJob(job.id);
              if (j && j.state === 'paused' && j.attempts === attempts) {
                updateJob(job.id, { state: 'queued' });
                this.pump();
                this.changed(true);
              }
            }, wait);
            this.timers.set(job.id, t);
          } else {
            updateJob(job.id, { state: 'failed', error: err.message, attempts, bytesDone: l.done, bytesTotal: l.total });
            this.d.log('download failed', { id: job.id, error: err.message });
          }
        }
        this.changed(true);
      })
      .finally(() => this.pump());
  }

  private progress(l: Live, done: number, total: number, unit: 'bytes' | 'parts'): void {
    l.done = done;
    l.total = total;
    l.unit = unit;
    const t = Date.now();
    l.samples.push({ t, n: done });
    while (l.samples.length > 2 && t - l.samples[0].t > 5000) l.samples.shift();
    this.changed(false);
  }

  /** Throttled "the list changed" (progress at most twice a second). */
  private changed(now: boolean): void {
    const t = Date.now();
    if (now || t - this.lastEmit > 500) {
      this.lastEmit = t;
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.d.onChange();
    } else if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        this.lastEmit = Date.now();
        this.d.onChange();
      }, 500);
    }
  }

  private async episode(job: DownloadJob, l: Live): Promise<{ dir: string; item: RecordItem }> {
    const servers = await this.d.getServers(job.sourceId, job.episodeId);
    if (isErr(servers)) throw new DownloadError(`the source did not list servers: ${servers.message}`, true);
    if (!Array.isArray(servers) || servers.length === 0) throw new DownloadError('the source lists no servers for this episode', true);
    let ordered = orderServersForDownload(servers, job.audio, (job.quality as QualityPref) || 'highest', this.d.learnedServers());
    if (job.serverName) {
      const same = ordered.filter((s) => s.name === job.serverName);
      ordered = same.concat(ordered.filter((s) => s.name !== job.serverName));
    }
    const work = workDir(job);
    fs.mkdirSync(work, { recursive: true });
    const tmp = path.join(work, 'video.mp4');
    const cap = job.quality === 'highest' || !job.quality ? Infinity : Number(String(job.quality).replace('p', '')) || Infinity;
    let chosen: { server: ServerLike; stream: Stream } | null = null;
    let fetchImpl: ReturnType<ManagerDeps['fetchFor']> | null = null;
    let headers: Record<string, string> = {};
    let height = 0;
    let embedOnly = 0;
    let lastErr = '';
    // each server in order: one whose video host refuses it or breaks off (a
    // site that changed, a dead mirror, an expired link) hands over to the
    // next one; when none delivers, the job's own retries start over
    for (const [si, s] of ordered.entries()) {
      if (l.ctrl.signal.aborted) throw new DownloadError('stopped', false);
      const st = await this.d.getStream(job.sourceId, s.id);
      if (isErr(st)) {
        lastErr = st.message;
        continue;
      }
      if (st.type === 'embed') {
        embedOnly++;
        continue;
      }
      updateJob(job.id, { serverName: s.name });
      const f = this.d.fetchFor(job.sourceId, st);
      const h = { ...(st.headers ?? {}) };
      try {
        if (st.type === 'hls') {
          const r = await downloadHls(f, st.url, h, cap, path.join(work, 'hls'), tmp, (d, t) => this.progress(l, d, t, 'parts'), l.ctrl.signal);
          height = r.height;
        } else {
          await downloadFile(f, st.url, h, tmp, (d, t) => this.progress(l, d, t, 'bytes'), l.ctrl.signal);
        }
      } catch (e) {
        const last = !ordered.slice(si + 1).some(() => true);
        // a refusal (an HTTP error, not a video) moves on; a blip after data
        // arrived (stall, timeout, dropped connection) keeps the partial so the
        // job's retry resumes it on this server
        const refused = e instanceof DownloadError && /answered HTTP \d+|not a video/.test(e.message);
        if (l.ctrl.signal.aborted || last || !(e instanceof DownloadError) || e.message === 'stopped' || (l.done > 0 && !refused)) throw e;
        lastErr = `${s.name}: ${e.message}`;
        this.d.log('server refused, trying the next', { id: job.id, server: s.name, error: e.message });
        fs.rmSync(path.join(work, 'hls'), { recursive: true, force: true });
        fs.rmSync(tmp, { force: true });
        fs.rmSync(tmp + '.part', { force: true });
        this.progress(l, 0, 0, 'bytes');
        continue;
      }
      chosen = { server: s, stream: st };
      fetchImpl = f;
      headers = h;
      break;
    }
    if (!chosen || !fetchImpl) {
      if (embedOnly > 0 && !lastErr) throw new DownloadError("This source only offers its site's player, and Sakuga could not get a plain video from it, so it cannot be downloaded. Use Change source to pick another.", false);
      throw new DownloadError(lastErr ? `no server gave a video: ${lastErr}` : 'no server gave a video', true);
    }
    const q = qualityOf(chosen.server.name) || height;
    const quality = q ? `${q}p` : '';
    const audio: DownloadAudio | null = chosen.server.variant === 'sub' || chosen.server.variant === 'dub' ? chosen.server.variant : job.audio;
    const dir = titleDir(job.folder, 'anime', job.title, job.anilistId, { sourceId: job.sourceId, animeId: job.animeId });
    fs.mkdirSync(dir, { recursive: true });
    const base = itemBaseName('anime', job.number, audio, quality);
    const file = `${base}.mp4`;
    moveInto(tmp, path.join(dir, file));
    const bytes = fs.statSync(path.join(dir, file)).size;
    const subtitles: RecordItem['subtitles'] = [];
    const subs = (chosen.stream.subtitles ?? []).filter((t) => t && typeof t.url === 'string' && /^https?:/i.test(t.url) && !isThumbnailTrack(t));
    for (const [i, sub] of subs.entries()) {
      const lang = subtitleLang(sub);
      const sf = `${base}.${lang}${i > 0 ? '-' + i : ''}.vtt`;
      try {
        await downloadSmall(fetchImpl, sub.url, headers, path.join(dir, sf), l.ctrl.signal);
        subtitles.push({ file: sf, lang, label: String(sub.label || lang).slice(0, 80) });
      } catch (e) {
        this.d.log('subtitle not saved', { error: e instanceof Error ? e.message : String(e) });
      }
    }
    const cover = await this.saveCover(job, dir);
    const item: RecordItem = {
      key: itemKey('anime', job.number, audio, quality),
      number: job.number,
      file,
      bytes,
      audio,
      quality,
      subtitles: subtitles.length ? subtitles : undefined,
      addedAt: Date.now(),
      origin: { sourceId: job.sourceId, animeId: job.animeId, episodeId: job.episodeId, serverName: chosen.server.name }
    };
    upsertItem(dir, { media: 'anime', anilistId: job.anilistId, title: job.title, cover, coverUrl: job.cover || undefined }, item);
    return { dir, item };
  }

  private async chapter(job: DownloadJob, l: Live): Promise<{ dir: string; item: RecordItem }> {
    const pages = await this.d.getPages(job.sourceId, job.episodeId);
    if (isErr(pages)) throw new DownloadError(`the source did not list pages: ${pages.message}`, true);
    if (!Array.isArray(pages) || pages.length === 0) throw new DownloadError('the source lists no pages for this chapter', true);
    const fetchImpl = this.d.fetchFor(job.sourceId, null);
    const work = path.join(workDir(job), 'pages');
    fs.mkdirSync(work, { recursive: true });
    const names: string[] = [];
    let bytes = 0;
    for (let i = 0; i < pages.length; i++) {
      if (l.ctrl.signal.aborted) throw new DownloadError('stopped', false);
      const ext = (/\.(jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.exec(pages[i].url)?.[1] ?? 'jpg').toLowerCase().replace('jpeg', 'jpg');
      const name = `${String(i + 1).padStart(3, '0')}.${ext}`;
      const dest = path.join(work, name);
      if (!fs.existsSync(dest)) await downloadSmall(fetchImpl, pages[i].url, pages[i].headers ?? {}, dest, l.ctrl.signal);
      bytes += fs.statSync(dest).size;
      names.push(name);
      this.progress(l, i + 1, pages.length, 'parts');
    }
    const dir = titleDir(job.folder, 'manga', job.title, job.anilistId, { sourceId: job.sourceId, animeId: job.animeId });
    fs.mkdirSync(dir, { recursive: true });
    const folderName = itemBaseName('manga', job.number, null, '');
    const target = path.join(dir, folderName);
    fs.rmSync(target, { recursive: true, force: true });
    moveInto(work, target);
    const cover = await this.saveCover(job, dir);
    const item: RecordItem = {
      key: itemKey('manga', job.number, null, ''),
      number: job.number,
      file: folderName,
      pages: names,
      bytes,
      audio: null,
      quality: '',
      addedAt: Date.now(),
      origin: { sourceId: job.sourceId, animeId: job.animeId, episodeId: job.episodeId }
    };
    upsertItem(dir, { media: 'manga', anilistId: job.anilistId, title: job.title, cover, coverUrl: job.cover || undefined }, item);
    return { dir, item };
  }

  /** cover.jpg once per title (offline Library and the phone use it). */
  private async saveCover(job: DownloadJob, dir: string): Promise<string> {
    const name = 'cover.jpg';
    if (fs.existsSync(path.join(dir, name))) return name;
    if (!/^https?:\/\//i.test(job.cover)) return '';
    try {
      await downloadSmall(this.d.fetchFor(job.sourceId, null), job.cover, {}, path.join(dir, name));
      return name;
    } catch {
      return '';
    }
  }
}

function speedOf(l: Live): number {
  if (l.unit !== 'bytes' || l.samples.length < 2) return 0;
  const a = l.samples[0];
  const b = l.samples[l.samples.length - 1];
  const dt = (b.t - a.t) / 1000;
  return dt > 0 ? Math.max(0, (b.n - a.n) / dt) : 0;
}

function workDir(job: { id: number; folder: string }): string {
  return path.join(partialDir(job.folder), `job-${job.id}`);
}

function removeWork(job: { id: number; folder: string }): void {
  try {
    fs.rmSync(workDir(job), { recursive: true, force: true });
  } catch {
    /* already gone */
  }
}

/** rename, or copy + delete across drives */
function moveInto(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}
