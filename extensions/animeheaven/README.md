# AnimeHeaven (animeheaven.me)

Built-in source. Single-file extension (`index.js`), no dependencies.

## What it provides

| Method | Source |
| --- | --- |
| `search(q, page)` | `search.php?searchquery=…` (single page: the site has no paging) |
| `getLatest(page)` | `new.php` (New Episodes feed, deduped per show) |
| `getDetails(id)` | `anime.php?<code>` |
| `getEpisodes(id)` | same page, the playable anchors |
| `getServers(episodeId)` | cookie `key=<play key>` → `gate.php` |
| `getStream(serverId)` | same gate page (cached): plain MP4 url |

## Id scheme

- show id → the site's own short code, e.g. `9236m` (url is `anime.php?9236m`)
- episode id → `<showCode>:<number>`, e.g. `9236m:12`. The site's own 32-hex
  play keys are deliberately **not** part of the id: they change per fetch, so
  embedding them would break resume/library rows. The key is re-resolved from
  the show page when needed (cached for 5 minutes).
- server id → JSON `{a: <showCode>, e: <number>, i: <index into the gate page's
  usable sources>}`.

## How playback works (verified against the live site)

Clicking an episode on the site runs `gatea(key)`, which sets the `key` cookie
and opens `gate.php`. That page's `<video>` element lists a source chain:

1. the episode CDN on a **host that rotates per request** (`co`/`cy`/`cu`/`rk`…) —
   this is the only usable source,
2. urls tagged `&error` / `&error2` — the site's emergency fallbacks, which
   answer **404** when fetched with the same token (verified), so they are never
   offered,
3. a duplicate of source 1.

The page also carries a commented-out `<source>` pointing at a decoy host that
serves an **88 KB stub file**, not the episode. The parser therefore only looks
inside the `<video>` element; a naive whole-document regex would pick the stub
and "play" a 100 KB file.

The resulting url is a plain MP4: `206 Partial Content`, `Accept-Ranges: bytes`,
no DRM, no m3u8 — which is why this source works well with the app's
seek-to-resume and over remote access. It does **not** require a Referer
(verified: the same url answers `206` bare and with headers), but `getStream`
still returns `Referer: …/gate.php` + `Origin: https://animeheaven.me` because
that is what the site's own player sends and it costs nothing.

### One header must go: `Sec-Fetch-Site`

The episode CDN answers **HTTP 400** (an HTML error page, not a video) to a
range request for its own MP4 url when that request carries
`Sec-Fetch-Site: cross-site`. In the desktop app the `<video>` element lives in
a `file://` page, so Chromium always sends that header, and the player can only
report the failure as `Media error (code 4)`. The same url played fine over
remote access, because the phone path is Sakuga's own proxy (Node `fetch`),
which sends no `Sec-Fetch-*` headers at all.

Measured in an Electron session, one variable at a time:

| sent headers | result |
|---|---|
| `Sec-Fetch-Site: cross-site` (what Chromium sends) | `400`, `content-type: text/html` |
| same request without it | `206`, `content-type: video/mp4`, plays |
| `Sec-Fetch-Site: same-site` or `none` instead | `206` |
| `Sec-Fetch-Dest: video` alone (no `Sec-Fetch-Site`) | `206` |
| `Origin: null` / `Referer: null` | `206` — they are **not** checked |

So the extension declares one rule and the app applies it to matching hosts
only:

```js
mediaHeaders() {
  return [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];
}
```

The host is a wildcard because the CDN subdomain rotates (`co`/`cz`/`cu`/`rk`
all observed). Requests to every other host keep every header Chromium sends.

## Notes / limits

- One usable source per episode, so the server picker usually shows a single
  entry (`AnimeHeaven CDN`). If the site ever lists more than one, they all
  appear.
- Episode numbers follow the site's own labels, including long-run numbering
  (verified: One Piece reaches 1180 with gaps kept).
- Covers come from `image.php?<code>`; the UI hides them on load failure.
- Everything returns `{ error: true, message }` instead of throwing, per the
  extension contract.

## Tests

- `tests/animeheaven.test.ts` — offline, real page markup in
  `tests/fixtures/animeheaven/` with fetch stubbed (parsers, id scheme, the
  decoy/`&error` filtering, caching, all error paths).
- `tests/live/animeheaven.live.ts` — live: search/details/episodes, plus proof
  the stream really is a multi-megabyte MP4 that answers `Range → 206` both at
  the start and mid-file.
- `tests/animeheaven-headers.test.ts` — offline: the shipped rule is exactly the
  one above, it survives the real loader and the rule cache, and tampered or
  throwing copies of this extension are contained (invalid hosts rejected, the
  extension still loads and still resolves streams).
- `tests/live/animeheaven-headers.live.ts` — live, with a control: with the rule
  off the same fresh url fails (400), with the production path it answers `206`
  + `video/*` and a real `<video>` reaches `readyState >= 3`; a local echo server
  proves a different host still sends its `Sec-Fetch-Site`.
