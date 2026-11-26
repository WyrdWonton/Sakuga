/**
 * the download queue end to end against a local HTTP server —
 * mp4 with a resumed byte range, HLS (plain and AES-128) joined into one MP4,
 * subtitles and cover, embed-only sources, retries, pause / cancel, skipping
 * what is already there, manga chapters, and resume after a restart.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as db from '../db/db';
import { getJob, listJobs, updateJob } from '../db/downloads';
import { DownloadManager, type ManagerDeps } from '../core/downloads/manager';
import { DownloadIndex, readRecord } from '../core/downloads/records';
import type { Stream } from '../shared/extension-api';

const FIX = path.join(import.meta.dirname, 'fixtures', 'downloads');
let base = '';
let failNext = 0;
let mp4Requests: Array<string | undefined> = [];
const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (failNext > 0 && url.startsWith('/flaky')) {
    failNext--;
    res.writeHead(503);
    res.end();
    return;
  }
  const file = path.join(FIX, url.replace(/^\/(flaky\/)?/, '').split('?')[0]);
  if (url.endsWith('.vtt')) {
    res.writeHead(200, { 'content-type': 'text/vtt' });
    res.end('WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n');
    return;
  }
  if (url.endsWith('.jpg')) {
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const body = fs.readFileSync(file);
  if (url.endsWith('.mp4')) {
    mp4Requests.push(req.headers.range);
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    if (m) {
      const start = Number(m[1]);
      res.writeHead(206, { 'content-type': 'video/mp4', 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` });
      res.end(body.subarray(start));
      return;
    }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length });
    res.end(body);
    return;
  }
  res.writeHead(200, { 'content-type': url.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
  res.end(body);
});

test.before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.after(() => server.close());

interface World {
  folder: string;
  mgr: DownloadManager;
  index: DownloadIndex;
  finished: number[];
  idle: () => Promise<void>;
}

function world(streams: Record<string, Stream | { error: true; message: string }>, servers?: Record<string, Array<{ id: string; name: string; variant?: string }>>): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-dlm-'));
  db.openDb(dir);
  const folder = path.join(dir, 'Downloads');
  fs.mkdirSync(folder);
  const index = new DownloadIndex('s');
  const finished: number[] = [];
  const deps: ManagerDeps = {
    getServers: async (_src, ep) => servers?.[ep] ?? Object.keys(streams).filter((k) => k.startsWith(ep + '|')).map((k) => ({ id: k, name: k.split('|')[1] })),
    getStream: async (_src, id) => streams[id] ?? { error: true, message: 'no such server' },
    getPages: async () => [1, 2, 3].map((n) => ({ url: `${base}/page${n}.jpg` })),
    fetchFor: () => (u, i) => fetch(u, i),
    learnedServers: () => [],
    concurrency: () => 2,
    alreadyHave: (r) => index.forAnilist(r.media, r.anilistId ?? -1).some((x) => x.item.number === r.number),
    onFinished: (job) => {
      finished.push(job.id);
      index.scan([folder], folder);
    },
    onChange: () => {},
    log: () => {},
    retryDelayMs: () => 20
  };
  const mgr = new DownloadManager(deps);
  const idle = async () => {
    for (let i = 0; i < 400; i++) {
      const open = listJobs().filter((j) => j.state === 'queued' || j.state === 'downloading' || (j.state === 'paused' && j.error.includes('trying again')));
      if (open.length === 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('queue never went idle: ' + JSON.stringify(listJobs().map((j) => [j.id, j.state, j.error])));
  };
  return { folder, mgr, index, finished, idle };
}

const req = (eps: number[], extra: Partial<{ audio: 'sub' | 'dub' | null; media: 'anime' | 'manga' }> = {}) => ({
  media: extra.media ?? ('anime' as const),
  sourceId: 'src',
  animeId: 'show',
  title: 'Test Show',
  anilistId: 77,
  cover: `${base}/cover.jpg`,
  items: eps.map((n) => ({ episodeId: `ep${n}`, number: n })),
  audio: extra.audio ?? null,
  quality: 'highest' as const,
  folder: null
});

test('mp4: one file, recorded with its origin, cover and subtitles; resumes a partial with a range', async () => {
  const w = world({
    'ep1|Sub 1080p': { url: `${base}/tiny.mp4`, type: 'mp4', subtitles: [{ url: `${base}/en.vtt`, lang: 'en', label: 'English' }] }
  });
  // a partial from an earlier run: the first 1000 bytes
  w.mgr.add(req([1]), w.folder);
  const job = listJobs()[0];
  const work = path.join(w.folder, 'Sakuga', '.partial', `job-${job.id}`);
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, 'video.mp4.part'), fs.readFileSync(path.join(FIX, 'tiny.mp4')).subarray(0, 1000));
  mp4Requests = [];
  w.mgr.start();
  await w.idle();
  assert.equal(getJob(job.id)!.state, 'done', getJob(job.id)!.error);
  assert.deepEqual(mp4Requests, ['bytes=1000-'], 'resumed from the partial');
  const dir = path.join(w.folder, 'Sakuga', 'Anime', 'Test Show [anilist-77]');
  const rec = readRecord(dir)!;
  assert.equal(rec.items.length, 1);
  const it = rec.items[0];
  assert.equal(it.file, 'Episode 001 [1080p].mp4');
  assert.equal(it.quality, '1080p');
  assert.deepEqual(fs.readFileSync(path.join(dir, it.file)), fs.readFileSync(path.join(FIX, 'tiny.mp4')), 'the whole file, byte for byte');
  assert.deepEqual(it.origin, { sourceId: 'src', animeId: 'show', episodeId: 'ep1', serverName: 'Sub 1080p' });
  assert.equal(rec.cover, 'cover.jpg');
  assert.equal(it.subtitles?.[0].lang, 'en');
  assert.ok(!fs.existsSync(work), 'partial data is cleaned up');
  w.mgr.stop();
  db.closeDb();
});

for (const kind of ['hls', 'hls-aes']) {
  test(`${kind}: segments (decrypted) joined into one playable MP4`, async () => {
    const w = world({ 'ep1|HD': { url: `${base}/${kind}/index.m3u8`, type: 'hls' } });
    w.mgr.add(req([1]), w.folder);
    w.mgr.start();
    await w.idle();
    const j = listJobs()[0];
    assert.equal(j.state, 'done', j.error);
    const dir = path.join(w.folder, 'Sakuga', 'Anime', 'Test Show [anilist-77]');
    const rec = readRecord(dir)!;
    const buf = fs.readFileSync(path.join(dir, rec.items[0].file));
    assert.equal(buf.subarray(4, 8).toString('latin1'), 'ftyp', 'an MP4 file');
    assert.ok(buf.includes(Buffer.from('moof')), 'fragmented MP4 with the video');
    assert.ok(buf.length > 20000);
    w.mgr.stop();
    db.closeDb();
  });
}

test('an embed-only source fails at once with the reason (no retries)', async () => {
  const w = world({ 'ep1|Player': { url: 'https://site.example/embed/1', type: 'embed' } });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  const j = listJobs()[0];
  assert.equal(j.state, 'failed');
  assert.match(j.error, /only offers its site's player/);
  assert.equal(j.attempts, 1);
  w.mgr.stop();
  db.closeDb();
});

test('a server that fails twice is retried, then the download finishes', async () => {
  failNext = 2;
  const w = world({ 'ep1|HD': { url: `${base}/flaky/tiny.mp4`, type: 'mp4' } });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  const j = listJobs()[0];
  assert.equal(j.state, 'done', j.error);
  assert.equal(j.attempts, 2);
  w.mgr.stop();
  db.closeDb();
});

test('three failures: failed with the reason; Retry starts it again', async () => {
  failNext = 3;
  const w = world({ 'ep1|HD': { url: `${base}/flaky/tiny.mp4`, type: 'mp4' } });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  let j = listJobs()[0];
  assert.equal(j.state, 'failed');
  assert.match(j.error, /503/);
  w.mgr.retry(j.id);
  await w.idle();
  j = listJobs()[0];
  assert.equal(j.state, 'done', j.error);
  w.mgr.stop();
  db.closeDb();
});

test('sub/dub: the wanted audio is picked and recorded', async () => {
  const w = world(
    { a: { url: `${base}/tiny.mp4`, type: 'mp4' }, b: { url: `${base}/tiny.mp4`, type: 'mp4' } },
    { ep1: [{ id: 'a', name: 'Sub 720p', variant: 'sub' }, { id: 'b', name: 'Dub 480p', variant: 'dub' }] }
  );
  w.mgr.add(req([1], { audio: 'dub' }), w.folder);
  w.mgr.start();
  await w.idle();
  const rec = readRecord(path.join(w.folder, 'Sakuga', 'Anime', 'Test Show [anilist-77]'))!;
  assert.equal(rec.items[0].audio, 'dub');
  assert.equal(rec.items[0].file, 'Episode 001 [dub 480p].mp4');
  w.mgr.stop();
  db.closeDb();
});

test('already downloaded or already queued: skipped', async () => {
  const w = world({ 'ep1|HD': { url: `${base}/tiny.mp4`, type: 'mp4' }, 'ep2|HD': { url: `${base}/tiny.mp4`, type: 'mp4' } });
  w.mgr.start();
  w.mgr.add(req([1]), w.folder);
  await w.idle();
  const r = w.mgr.add(req([1, 2]), w.folder);
  assert.deepEqual(r, { added: 1, skipped: 1 });
  const again = w.mgr.add(req([2]), w.folder);
  assert.equal(again.skipped, 1, 'queued/downloading counts as there');
  await w.idle();
  w.mgr.stop();
  db.closeDb();
});

test('cancel removes the job and its partial data; pause keeps it', async () => {
  const w = world({ 'ep1|HD': { url: `${base}/tiny.mp4`, type: 'mp4' }, 'ep2|HD': { url: `${base}/tiny.mp4`, type: 'mp4' } });
  w.mgr.add(req([1, 2]), w.folder); // not started: both queued
  const [a, b] = listJobs();
  w.mgr.pause(a.id);
  w.mgr.cancel(b.id);
  assert.equal(getJob(a.id)!.state, 'paused');
  assert.equal(getJob(b.id)!.state, 'cancelled');
  w.mgr.start();
  await w.idle();
  assert.equal(getJob(a.id)!.state, 'paused', 'a paused job waits');
  w.mgr.resume(a.id);
  await w.idle();
  assert.equal(getJob(a.id)!.state, 'done');
  assert.equal(w.mgr.clearFinished(), 2);
  w.mgr.stop();
  db.closeDb();
});

test('a job that was downloading when the app stopped resumes on start', async () => {
  const w = world({ 'ep1|HD': { url: `${base}/tiny.mp4`, type: 'mp4' } });
  w.mgr.add(req([1]), w.folder);
  const j = listJobs()[0];
  updateJob(j.id, { state: 'downloading' }); // as a crash would leave it
  w.mgr.start();
  await w.idle();
  assert.equal(getJob(j.id)!.state, 'done');
  w.mgr.stop();
  db.closeDb();
});

test('manga: a chapter is its pages, in order, in a chapter folder', async () => {
  const w = world({});
  w.mgr.add(req([12], { media: 'manga' }), w.folder);
  w.mgr.start();
  await w.idle();
  const j = listJobs()[0];
  assert.equal(j.state, 'done', j.error);
  const dir = path.join(w.folder, 'Sakuga', 'Manga', 'Test Show [anilist-77]');
  const rec = readRecord(dir)!;
  assert.equal(rec.items[0].file, 'Chapter 012');
  assert.deepEqual(rec.items[0].pages, ['001.jpg', '002.jpg', '003.jpg']);
  assert.ok(fs.existsSync(path.join(dir, 'Chapter 012', '003.jpg')));
  w.mgr.stop();
  db.closeDb();
});

test('a host that never answers, or stalls mid-file, frees its slot and the download retries (resuming)', async () => {
  const { setDownloadTimeouts } = await import('../core/downloads/fetchers');
  setDownloadTimeouts(300, 300);
  let hangs = 1;
  let stalls = 1;
  const body = fs.readFileSync(path.join(FIX, 'tiny.mp4'));
  const slow = http.createServer((req, res) => {
    if (hangs > 0) {
      hangs--;
      return; // never answers
    }
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    const start = m ? Number(m[1]) : 0;
    res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'content-length': body.length - start, ...(m ? { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` } : {}) });
    if (stalls > 0 && start === 0) {
      stalls--;
      res.write(body.subarray(0, 1000)); // then nothing
      return;
    }
    res.end(body.subarray(start));
  });
  await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/v.mp4`;
  const w = world({ 'ep1|HD': { url: at, type: 'mp4' } });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  const j = listJobs()[0];
  assert.equal(j.state, 'done', j.error);
  assert.equal(j.attempts, 2, 'one try for the silent host, one for the stall');
  const rec = readRecord(path.join(w.folder, 'Sakuga', 'Anime', 'Test Show [anilist-77]'))!;
  assert.deepEqual(fs.readFileSync(path.join(w.folder, 'Sakuga', 'Anime', 'Test Show [anilist-77]', rec.items[0].file)), body, 'whole file after resuming');
  w.mgr.stop();
  db.closeDb();
  slow.close();
  setDownloadTimeouts(30_000, 30_000);
});

test('a job switched to another source downloads from there', async () => {
  const w = world({ 'ep1|Bad': { url: 'https://site.example/embed/1', type: 'embed' }, 'other1|HD': { url: `${base}/tiny.mp4`, type: 'mp4' } });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  const j = listJobs()[0];
  assert.equal(j.state, 'failed');
  w.mgr.switchSource(j.id, { sourceId: 'src2', animeId: 'show2', episodeId: 'other1' });
  await new Promise((r) => setTimeout(r, 100));
  await w.idle();
  const after = listJobs()[0];
  assert.equal(after.state, 'done', after.error);
  assert.equal(after.sourceId, 'src2');
  w.mgr.stop();
  db.closeDb();
});

test('a server whose host refuses it hands over to the next server', async () => {
  const w = world({
    'ep1|Dead 1080p': { url: `${base}/gone.mp4`, type: 'mp4' },
    'ep1|Good 720p': { url: `${base}/tiny.mp4`, type: 'mp4' }
  });
  w.mgr.add(req([1]), w.folder);
  w.mgr.start();
  await w.idle();
  const job = listJobs()[0];
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.serverName, 'Good 720p');
  w.mgr.stop();
});
