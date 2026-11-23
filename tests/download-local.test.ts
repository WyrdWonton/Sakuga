/**
 * downloads as the `local` source — episodes, servers and streams
 * from the records; files served by opaque id with byte ranges; the phone's
 * /local/ addresses.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DownloadIndex, titleDir, upsertItem } from '../core/downloads/records';
import { answerFile, localAnimeSource, localMangaSource } from '../core/downloads/local-source';
import { rewriteLocalForRemote } from '../core/remote/api';

function setup(): { index: DownloadIndex; dir: string } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sakuga-local-'));
  const dir = titleDir(folder, 'anime', 'Show', 9, null);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'e1.mp4'), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(dir, 'e1d.mp4'), Buffer.alloc(10, 1));
  fs.writeFileSync(path.join(dir, 'e1.en.vtt'), 'WEBVTT\n');
  const base = { media: 'anime' as const, anilistId: 9, title: 'Show', cover: '' };
  upsertItem(dir, base, { key: 'a', number: 1, file: 'e1.mp4', bytes: 1000, audio: 'sub', quality: '1080p', addedAt: 0, origin: null, subtitles: [{ file: 'e1.en.vtt', lang: 'en', label: 'English' }] });
  upsertItem(dir, base, { key: 'b', number: 1, file: 'e1d.mp4', bytes: 10, audio: 'dub', quality: '720p', addedAt: 0, origin: null });
  const mdir = titleDir(folder, 'manga', 'Book', 5, null);
  fs.mkdirSync(path.join(mdir, 'Chapter 003'), { recursive: true });
  for (const p of ['001.jpg', '002.jpg']) fs.writeFileSync(path.join(mdir, 'Chapter 003', p), 'x');
  upsertItem(mdir, { media: 'manga', anilistId: 5, title: 'Book', cover: '' }, { key: 'c3', number: 3, file: 'Chapter 003', pages: ['001.jpg', '002.jpg'], bytes: 2, audio: null, quality: '', addedAt: 0, origin: null });
  const index = new DownloadIndex('k');
  index.scan([folder], folder);
  return { index, dir };
}

test('the local source: one title per AniList id, episodes, a server per file, streams with subtitles', async () => {
  const { index } = setup();
  const src = localAnimeSource(() => index);
  const found = (await src.search('sho', 1)) as Array<{ id: string }>;
  assert.deepEqual(found.map((f) => f.id), ['a9']);
  const eps = (await src.getEpisodes('a9')) as Array<{ id: string; number: number }>;
  assert.deepEqual(eps, [{ number: 1, title: 'Episode 1', id: 'a9:1' }]);
  const servers = (await src.getServers('a9:1')) as Array<{ id: string; name: string; variant?: string }>;
  assert.equal(servers.length, 2);
  assert.deepEqual(servers.map((s) => s.name).sort(), ['Downloaded · Dub 720p', 'Downloaded · Sub 1080p']);
  const st = (await src.getStream(servers.find((s) => s.variant === 'sub')!.id)) as { url: string; type: string; subtitles: Array<{ url: string }> };
  assert.equal(st.type, 'mp4');
  assert.match(st.url, /^sakugalocal:\/\/media\/[0-9a-f]{32}$/);
  assert.match(st.subtitles[0].url, /^sakugalocal:\/\/media\//);
  assert.ok((await src.getStream('nope')) && ((await src.getStream('nope')) as { error?: boolean }).error);
});

test('the local manga source: chapters and pages', async () => {
  const { index } = setup();
  const src = localMangaSource(() => index);
  const ch = (await src.getChapters('a5', {} as never)) as Array<{ id: string }>;
  assert.deepEqual(ch.map((c) => c.id), ['a5:3']);
  const pages = (await src.getPages('a5:3', {} as never)) as { pages: Array<{ url: string }> };
  assert.equal(pages.pages.length, 2);
});

test('files are served by id with byte ranges; unknown ids and bad ranges are refused', () => {
  const { index } = setup();
  const id = index.titles.find((t) => t.title.media === 'anime')!.title.items.find((i) => i.key === 'a')!.id;
  const full = answerFile(index, id, null);
  assert.equal(full.status, 200);
  assert.equal(full.headers['content-length'], '1000');
  assert.equal(full.headers['content-type'], 'video/mp4');
  const part = answerFile(index, id, 'bytes=100-199');
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], 'bytes 100-199/1000');
  assert.deepEqual([part.start, part.end], [100, 199]);
  const tail = answerFile(index, id, 'bytes=-50');
  assert.deepEqual([tail.start, tail.end], [950, 999]);
  assert.equal(answerFile(index, id, 'bytes=5000-').status, 416);
  assert.equal(answerFile(index, '0'.repeat(32), null).status, 404);
  assert.equal(answerFile(index, '../../etc/passwd', null).status, 404);
});

test('a phone gets /local/ addresses in every answer', () => {
  const out = rewriteLocalForRemote({ ok: true, result: { url: 'sakugalocal://media/abc', list: [{ cover: 'sakugalocal://media/def' }], keep: 'https://x' } });
  assert.deepEqual(out, { ok: true, result: { url: '/local/abc', list: [{ cover: '/local/def' }], keep: 'https://x' } });
});

test('a phone plays a download from /local/, not through the stream proxy', async () => {
  const { answerForRemote } = await import('../core/remote/api');
  const { StreamProxy } = await import('../core/remote/proxy');
  const proxy = new StreamProxy({ allowPrivateHosts: false });
  const out = answerForRemote(
    'anime:stream',
    { ok: true, result: { url: 'sakugalocal://media/abc', type: 'mp4', subtitles: [{ url: 'sakugalocal://media/sub', lang: 'en', label: 'English' }] } },
    proxy
  ) as { result: { url: string; subtitles: Array<{ url: string }> } };
  assert.equal(out.result.url, '/local/abc');
  assert.equal(out.result.subtitles[0].url, '/local/sub');
  // a web stream is still proxied
  const web = answerForRemote('anime:stream', { ok: true, result: { url: 'https://cdn.example/v.mp4', type: 'mp4' } }, proxy) as { result: { url: string } };
  assert.match(web.result.url, /^\/proxy\//);
});
