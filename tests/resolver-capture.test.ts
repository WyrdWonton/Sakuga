import test from 'node:test';
import assert from 'node:assert';
import {
  MIN_VIDEO_BYTES,
  classifyCandidate,
  failureResult,
  hostPath,
  isChallengeText,
  isMasterPlaylist,
  isVideoCandidate,
  pickStream,
  pickSubtitles,
  selectForwardHeaders,
  subtitleLabel,
  successResult,
  summarizeSeen,
  type SeenRequest
} from '../core/resolver/capture';

const MASTER_BODY =
  '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n720p/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n1080p/index.m3u8\n';
const MEDIA_BODY =
  '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:6\nseg-001.ts\nseg-002.ts\n';

const req = (o: Partial<SeenRequest>): SeenRequest => ({
  url: 'https://cdn.example.com/video/master.m3u8',
  method: 'GET',
  resourceType: 'xhr',
  ...o
});

test('classify: m3u8 path without content type is hls', () => {
  assert.equal(classifyCandidate('https://c.example/a/master.m3u8'), 'hls');
});

test('classify: mpegurl content type with a non-m3u8 path is hls', () => {
  assert.equal(
    classifyCandidate('https://c.example/play?id=1', 'application/vnd.apple.mpegurl'),
    'hls'
  );
});

test('classify: key files are never candidates', () => {
  assert.equal(classifyCandidate('https://cdn.example/keys/key.bin', 'application/octet-stream'), null);
  assert.equal(classifyCandidate('https://cdn.example/seg.key', 'application/octet-stream'), null);
  assert.equal(classifyCandidate('https://cdn.example/keys/segment-0.key'), null);
});

test('classify: video by content type or path; subtitles by path or type', () => {
  assert.equal(classifyCandidate('https://cdn.example/v.mp4', 'video/mp4'), 'video');
  assert.equal(classifyCandidate('https://cdn.example/v', 'video/webm'), 'video');
  assert.equal(classifyCandidate('https://cdn.example/subs/eng-2.vtt', 'text/vtt'), 'subtitle');
  assert.equal(classifyCandidate('https://cdn.example/subs/eng.srt', 'text/plain'), 'subtitle');
  assert.equal(classifyCandidate('https://cdn.example/ads/spot.png', 'image/png'), null);
});

test('isVideoCandidate: small known length excluded, unknown length kept', () => {
  const small = req({ url: 'https://cdn.example/small.mp4', contentLength: 10_000 });
  const big = req({ url: 'https://cdn.example/big.mp4', contentLength: MIN_VIDEO_BYTES });
  const unknown = req({ url: 'https://cdn.example/unknown.mp4' });
  assert.equal(isVideoCandidate(small), false);
  assert.equal(isVideoCandidate(big), true);
  assert.equal(isVideoCandidate(unknown), true);
});

test('pickStream: master playlist wins over media playlists', () => {
  const pick = pickStream([
    req({ url: 'https://cdn.example/v/master.m3u8', body: MASTER_BODY }),
    req({ url: 'https://cdn.example/v/index.m3u8', body: MEDIA_BODY }),
    req({ url: 'https://cdn.example/v/1080p/index.m3u8', body: MEDIA_BODY })
  ]);
  assert.ok(pick);
  assert.equal(pick.kind, 'hls');
  assert.equal(pick.isMaster, true);
  assert.equal(pick.url, 'https://cdn.example/v/master.m3u8');
});

test('pickStream: only media playlists seen → first one', () => {
  const pick = pickStream([
    req({ url: 'https://cdn.example/v/index.m3u8', body: MEDIA_BODY }),
    req({ url: 'https://cdn.example/v/720p/index.m3u8', body: MEDIA_BODY })
  ]);
  assert.ok(pick);
  assert.equal(pick.kind, 'hls');
  assert.equal(pick.isMaster, false);
  assert.equal(pick.url, 'https://cdn.example/v/index.m3u8');
});

test('pickStream: key requests never chosen', () => {
  const pick = pickStream([
    req({ url: 'https://cdn.example/keys/key.bin', contentType: 'application/octet-stream', contentLength: 16 }),
    req({ url: 'https://cdn.example/v/master.m3u8', body: MASTER_BODY })
  ]);
  assert.ok(pick);
  assert.equal(pick.url, 'https://cdn.example/v/master.m3u8');
  assert.equal(pickStream([req({ url: 'https://cdn.example/keys/key.bin', contentType: 'application/octet-stream', contentLength: 16 })]), null);
});

test('pickStream: ad video on a blocked host is never chosen', () => {
  const ad = req({
    url: 'https://ads.example.com/spot.mp4',
    contentType: 'video/mp4',
    contentLength: 5_000_000
  });
  assert.equal(pickStream([ad], { blockedHosts: ['ads.example.com'] }), null);
  const pick = pickStream(
    [ad, req({ url: 'https://cdn.example/v/master.m3u8', body: MASTER_BODY })],
    { blockedHosts: ['ads.example.com'] }
  );
  assert.ok(pick);
  assert.equal(pick.url, 'https://cdn.example/v/master.m3u8');
});

test('pickStream: small video without hls is skipped; large video becomes mp4', () => {
  const small = req({ url: 'https://cdn.example/small.mp4', contentLength: 10_000 });
  assert.equal(pickStream([small]), null);
  const big = req({
    url: 'https://cdn.example/movie.mp4',
    contentType: 'video/mp4',
    contentLength: 20_000_000,
    requestHeaders: { 'user-agent': 'UA', Referer: 'https://site.example/', Cookie: 'a=b' }
  });
  const pick = pickStream([big]);
  assert.ok(pick);
  assert.equal(pick.kind, 'mp4');
  assert.equal(pick.url, 'https://cdn.example/movie.mp4');
  assert.equal(pick.isMaster, false);
  assert.equal(pick.headers['User-Agent'], 'UA');
  assert.equal(pick.headers.Referer, 'https://site.example/');
  assert.equal(pick.headers.Cookie, undefined);
});

test('pickStream: no candidates at all → null', () => {
  assert.equal(
    pickStream([
      req({ url: 'https://cdn.example/page.html', contentType: 'text/html' }),
      req({ url: 'https://cdn.example/app.js', contentType: 'text/javascript' })
    ]),
    null
  );
});

test('selectForwardHeaders: only Referer/Origin/User-Agent survive', () => {
  const out = selectForwardHeaders({
    'User-Agent': 'UA/1',
    referer: 'https://site.example/',
    Origin: 'https://site.example',
    Cookie: 'session=abc; auth=def',
    Authorization: 'Bearer xyz'
  });
  assert.deepEqual(out, {
    'User-Agent': 'UA/1',
    Referer: 'https://site.example/',
    Origin: 'https://site.example'
  });
  assert.deepEqual(selectForwardHeaders(undefined), {});
});

test('isChallengeText: challenge phrases detected, normal pages pass', () => {
  assert.equal(isChallengeText('Just a moment... | Cloudflare'), true);
  assert.equal(isChallengeText('Checking your browser before continuing'), true);
  assert.equal(isChallengeText('Attention Required! | Cloudflare'), true);
  assert.equal(isChallengeText('One Piece - Episode 1'), false);
  assert.equal(isChallengeText(''), false);
});

test('pickSubtitles: collects, dedupes, labels, skips blocked hosts', () => {
  const out = pickSubtitles(
    [
      req({ url: 'https://cdn.example/subs/eng-2.vtt', contentType: 'text/vtt' }),
      req({ url: 'https://cdn.example/subs/eng-2.vtt', contentType: 'text/vtt' }),
      req({ url: 'https://cdn.example/subs/jpn.srt', contentType: 'text/plain' }),
      req({ url: 'https://ads.example.com/track.vtt', contentType: 'text/vtt' }),
      req({ url: 'https://cdn.example/v/master.m3u8', body: MASTER_BODY })
    ],
    ['ads.example.com']
  );
  assert.deepEqual(out, [
    { label: 'eng-2', url: 'https://cdn.example/subs/eng-2.vtt' },
    { label: 'jpn', url: 'https://cdn.example/subs/jpn.srt' }
  ]);
});

test('subtitleLabel: file name without extension', () => {
  assert.equal(subtitleLabel('https://cdn.example/subs/eng-2.vtt'), 'eng-2');
  assert.equal(subtitleLabel('https://cdn.example/subs/jpn.srt'), 'jpn');
});

test('summarizeSeen: counts by kind', () => {
  const out = summarizeSeen([
    req({ url: 'https://cdn.example/v/master.m3u8' }),
    req({ url: 'https://cdn.example/subs/eng.vtt', contentType: 'text/vtt' }),
    req({ url: 'https://cdn.example/page.html', contentType: 'text/html' }),
    { url: 'not-a-url' }
  ]);
  assert.deepEqual(out, { hls: 1, video: 0, subtitle: 1, other: 2 });
});

test('isMasterPlaylist: only #EXT-X-STREAM-INF marks a master', () => {
  assert.equal(isMasterPlaylist(MASTER_BODY), true);
  assert.equal(isMasterPlaylist(MEDIA_BODY), false);
});

test('result builders: success and failure shapes', () => {
  const ok = successResult({
    kind: 'hls',
    url: 'https://cdn.example/v/master.m3u8',
    headers: { Referer: 'https://site.example/' },
    subtitles: [{ label: 'eng-2', url: 'https://cdn.example/subs/eng-2.vtt' }],
    capturedMs: 412
  });
  assert.ok('kind' in ok);
  assert.equal(ok.kind, 'hls');
  assert.equal(ok.capturedMs, 412);
  assert.equal('failed' in ok, false);

  for (const failed of ['timeout', 'challenge', 'no-stream', 'error'] as const) {
    const r = failureResult(failed, 'detail');
    assert.deepEqual(r, { failed, detail: 'detail' });
    assert.equal('kind' in r, false);
  }
});

test('hostPath: query strings never leak into host/path', () => {
  const hp = hostPath('https://cdn.example/v/master.m3u8?token=abc&sig=def#frag');
  assert.deepEqual(hp, { host: 'cdn.example', path: '/v/master.m3u8' });
  assert.equal(hostPath('file:///tmp/x'), null);
});
