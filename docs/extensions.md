# Extensions

An extension connects Sakuga to one website. The core application contains no
site-specific code: searching a site, listing episodes and finding the video are all done by
the site's extension. Everything else (library, matching to AniList titles, the player,
downloads, phone access) is shared and works the same for every source.

An extension is a single CommonJS module, `index.js`, exporting a `metadata` object and a
fixed set of async methods. Anime and manga sources use different method sets.

## Bundled extensions

| Folder | Site | Media | Notes |
| --- | --- | --- | --- |
| `animeheaven` | animeheaven.me | Anime | Direct MP4, sub |
| `animegg` | animegg.org | Anime | Direct MP4, sub and dub |
| `anikoto` | anikototv.to | Anime | Site players, sub and dub |
| `reanime` | reanime.to | Anime | Site players, sub and dub |
| `mangadex` | mangadex.org | Manga | Public API |
| `atsumaru` | atsu.moe | Manga | |
| `mock` | — | Anime | Offline test source, loaded only with `SAKUGA_ENABLE_MOCK=1` |

## Installing an extension

**Sources → Install from URL** takes an `https://` URL to an `index.js` (GitHub blob links are
converted to raw links). Sakuga shows the full source, its size and SHA-256 before anything is
stored. Installed extensions live in `<data directory>/extensions/<id>/index.js` and are
loaded exactly like bundled ones. There is no automatic update; reinstall from the URL to
update.

Extensions run inside Sakuga's main process with the same access to the computer as Sakuga
itself. Install them only from people you trust. Phones cannot install, update or remove
extensions.

## How a source plays

`getStream` returns one of three stream types:

| Type | Playback | Resume, Anime4K, downloads |
| --- | --- | --- |
| `mp4` | Sakuga's player | Yes |
| `hls` | Sakuga's player (hls.js) | Yes; downloads are joined into one MP4 |
| `embed` | The site's own player page, in a sandboxed frame | Only when the built-in resolver can extract a stream from the page |

Prefer `mp4` or `hls` when the site exposes them. Declare `metadata.audio` (`['sub']`,
`['sub', 'dub']`) and `metadata.player` (`'app'`, `'site'` or `'mixed'`) so the Sources page
can describe the source.

When the site's media host requires specific request headers (a `Referer`, or the absence of
`Sec-Fetch-Site`), declare them with the optional `mediaHeaders()` method instead of relying
on `stream.headers`; the rules apply to the app's own requests for those hosts only.

## Writing an extension

1. Copy the mock source:

   ```bash
   cp -r extensions/mock extensions/my-source
   ```

2. Set `metadata` (`id`, `name`, `version`, `baseUrl`) and implement the methods:

   | Method | Returns |
   | --- | --- |
   | `search(query, page)` | `AnimeEntry[]` |
   | `getDetails(id)` | `AnimeDetails` |
   | `getEpisodes(id)` | `Episode[]` (ascending, `number` from 1) |
   | `getServers(episodeId)` | `Server[]` (`variant: 'sub' \| 'dub'` when known) |
   | `getStream(serverId)` | `Stream` |
   | `getLatest(page)` *(optional)* | `AnimeEntry[]`, shown as a row on Browse |
   | `mediaHeaders()` *(optional)* | `MediaHeaderRule[]` |

   Manga sources export `search`, `getDetails`, `getChapters` and `getPages`, with
   `metadata.type: 'manga'`.

3. Never throw: return `{ error: true, message }` on failure. Ids are opaque strings that only
   need to be unique and stable within the site.
4. Add a test under `tests/` with recorded pages in `tests/fixtures/my-source/`
   (`tests/animegg.test.ts` is a compact example), then run `npm test` and `npm start`. The
   loader discovers the folder at start-up and lists it on the Sources page.

Matching to AniList titles is done by Sakuga from your `search()` results; an extension never
needs AniList ids. A manga source whose site states AniList or MyAnimeList ids should return
them (`anilistId`, `malId`); matching is then exact.

## Distributing an extension

Host `index.js` at a stable `https://` URL (a GitHub repository works) and share the URL. Users
install it with **Sources → Install from URL**.

The complete contract, field by field, with the error conventions, timeouts and examples, is
in the [Extension API reference](extension-api.md).
