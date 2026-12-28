# Extensions

An extension connects Sakuga to one website. The core application contains no
site-specific code: searching a site, listing episodes and finding the video are all done by
the site's extension. Everything else (library, matching to AniList titles, the player,
downloads, phone access) is shared and works the same for every source.

An extension is a single CommonJS module, `index.js`, exporting a `metadata` object and a
fixed set of async methods. Anime and manga sources use different method sets.

## Official extensions

Sakuga ships without sources. The official ones are published in the
[sakuga-extensions](https://github.com/WyrdWonton/sakuga-extensions) repository:

| Extension | Site | Media | Notes |
| --- | --- | --- | --- |
| `animeheaven` | animeheaven.me | Anime | Direct MP4, sub |
| `animegg` | animegg.org | Anime | Direct MP4, sub and dub |
| `anikoto` | anikototv.to | Anime | Site players, sub and dub |
| `reanime` | reanime.to | Anime | Site players, sub and dub |
| `xanime` | xanime.me | Anime | Server-rendered, direct signed HLS |
| `anizone` | anizone.to | Anime | Livewire, direct multi-audio HLS |
| `mangadex` | mangadex.org | Manga | Public API |
| `atsumaru` | atsu.moe | Manga | |
| `weebcentral` | weebcentral.com | Manga | 11k+ series, states AniList ids |
| `kuramanga` | kuramanga.com | Manga | ajax JSON search, referer-free CDN |
| `mangak` | mangak.io | Manga | JSON API, referer-locked CDN handled |

`extensions/mock` in this repository is an offline test source, loaded only with
`SAKUGA_ENABLE_MOCK=1`.

## Installing extensions

- **From a repository:** on first launch, and under **Sources → Get sources**. Install shows the
  code, size and SHA-256 first. The file must match the size and hash in the repository's
  index. The official repository's index must also carry a valid signature.
- **Updates:** repositories are checked at start-up and once a day; **Update** and
  **Update all** appear on the Sources page, with a count on its navigation item. **Update
  official extensions automatically** installs signed official updates without asking;
  extensions from other repositories always ask.
- **From a URL:** **Sources → Install from URL** takes an `https://` URL to an `index.js`
  (GitHub blob links are converted to raw links). These are never updated automatically.

Installed extensions live in `<data directory>/extensions/<id>/index.js`. An extension
installed from a repository records the repository, so its updates come from the same place.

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

1. Copy the mock source into a folder of your own:

   ```bash
   mkdir -p ~/my-extensions && cp -r extensions/mock ~/my-extensions/my-source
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
4. Run Sakuga with the folder loaded:

   ```bash
   SAKUGA_EXTENSIONS_DIR=~/my-extensions npm start
   ```

   Every `<id>/index.js` there is loaded at start-up, ahead of an installed copy with the
   same id, and listed on the Sources page. Test parsing against recorded pages with
   `node:test` (see `tests/mock-extension.test.ts`).

Matching to AniList titles is done by Sakuga from your `search()` results; an extension never
needs AniList ids. A manga source whose site states AniList or MyAnimeList ids should return
them (`anilistId`, `malId`); matching is then exact.

## Distributing extensions

A repository is any `https://` folder with this layout:

```
index.json        list of extensions (format 1)
index.json.sig    Ed25519 signature of index.json (optional)
<id>/index.js     one file per extension
```

Build it from a folder of extensions (one `<id>/index.js` each):

```bash
node scripts/build-extension-repo.mjs --src my-extensions --out my-repo --name "My extensions"
```

The script loads each extension, copies it, and writes `index.json` with its version, size,
SHA-256, type, site, audio and player. It refuses an extension whose file changed while
`metadata.version` did not. Set `metadata.minAppVersion` when an extension needs a newer
Sakuga; it defaults to the version building the index. Add `--key <file.pem>` to sign the
index (`--new-key <file.pem>` creates a key and prints its public key). Sakuga verifies
signatures for the official repository only.

Publish the folder (a GitHub repository works) and share its `index.json` address, or the
GitHub repository page. Users add it under **Sources → Get sources → Repositories**. A single
file can still be shared as a URL for **Install from URL**.

The complete contract, field by field, with the error conventions, timeouts and examples, is
in the [Extension API reference](extension-api.md).
