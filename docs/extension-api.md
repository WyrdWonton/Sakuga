# Sakuga Extension API

Every source site is integrated through a small, self-contained **extension**.
The core app knows nothing about any specific website — all site-specific
logic (URLs, selectors, API calls, video extraction) lives inside the
extension folder.

**Adding a new source = one folder with an `index.js`.** No core app changes.
Extensions are installed from repositories or a URL (see [Extensions](extensions.md));
during development `SAKUGA_EXTENSIONS_DIR` loads a folder of them directly.

## Layout

```
my-extensions/           # SAKUGA_EXTENSIONS_DIR, or a repository's folder
└── my-source/
    ├── index.js         # the extension (CommonJS)
    └── README.md        # optional: notes about the site
```

`metadata` may also carry `minAppVersion` (`"0.7.4"`): repositories refuse the extension on
older Sakuga versions.

The entry file must be named `index.js` (or `extension.js`). It exports a
single object:

```js
module.exports = {
  metadata: { ... },
  search(query, page) { ... },
  getDetails(id) { ... },
  getEpisodes(id) { ... },
  getServers(episodeId) { ... },
  getStream(serverId) { ... }
};
```

## metadata

| Field     | Type   | Description                                        |
| --------- | ------ | -------------------------------------------------- |
| `id`      | string | Unique, stable id (e.g. `"mock"`). Used in the DB. |
| `name`    | string | Display name (e.g. `"Mock Source"`).               |
| `version` | string | Extension version (semver-ish).                    |
| `baseUrl` | string | Source site origin, used for link-outs.            |
| `audio`   | array  | Optional: `["sub"]`, `["sub","dub"]`. Shown on the Sources page. |
| `player`  | string | Optional: `"app"` (mp4/hls, the app's player: resume, Anime4K), `"site"` (the site's own player page), `"mixed"`. Shown on the Sources page. |

## Methods

All methods are `async` and must **never throw or reject**. On failure,
return an error object:

```js
return { error: true, message: 'human-readable reason' };
```

The app shows that message in the UI. Throwing is tolerated (the loader
catches it) but returning the error object is the contract.

Five methods are required (`search`, `getDetails`, `getEpisodes`, `getServers`,
`getStream`); two are optional (`getLatest`, `mediaHeaders` — the latter is
synchronous, see its section).

### `search(query, page) -> AnimeEntry[]`

Search the source for `query` (string), 1-based `page` (start at 1).

```ts
interface AnimeEntry {
  title: string;   // as shown by the source
  url: string;     // absolute URL on the source site
  cover: string;   // absolute cover image URL
  id: string;      // source-internal id (stable)
}
```

### `getDetails(id) -> AnimeDetails`

```ts
interface AnimeDetails {
  title: string;
  description: string;
  cover: string;
  genres: string[];
  status: string;  // e.g. "ongoing" | "completed" (free-form)
}
```

### `getEpisodes(id) -> Episode[]`

```ts
interface Episode {
  number: number;  // 1-based
  title: string;
  id: string;      // source-internal episode id
}
```

**`number` is load-bearing.** The app's episode picker, its resume position, its
"watched up to N" counts and its continuation into the next episode all key on
this field: episode N of the picker is episode N on your source, and the
position the app stores is `(the title, N)` — not your episode ids, which the
other sources do not have. Return the source's own 1-based numbering.

A source that leaves numbers out, repeats them, or numbers rows out of order is
still playable: the app then maps its episodes onto your rows by order, records
that it did so (`mapping: 'position'` in its alias table), and never
auto-continues a position-mapped episode into the next one without re-checking
the next row's own number. A source whose list is shorter than the title's
episode count simply does not offer the episodes it does not have.

### `getServers(episodeId) -> Server[]`

Every server the source offers for that episode — the app lists them all.

```ts
interface Server {
  name: string;
  id: string;
  variant?: 'sub' | 'dub';   // the audio this server plays
}
```

Set `variant` when your site says which audio a server plays. The app's
**Sub / dub preference** (Sources page) uses it to choose the server when the
app picks one itself; without it the app looks for the whole words "Sub" /
"Dub" in `name` ("HD-1 · Dub", "Vidstream (sub)"), never for letters inside a
word. If your site serves sub and dub from one link that takes a parameter,
put the parameter in the stream link per variant (Re:Anime's dub is `a=1`).

### `getStream(serverId) -> Stream`

Resolve one server to a playable stream.

```ts
interface Stream {
  url: string;            // .m3u8 for "hls", direct file for "mp4",
                          // or an embed page URL for "embed"
  type: 'hls' | 'mp4' | 'embed';
  headers?: { [name: string]: string };  // e.g. { Referer: 'https://site/' }
  subtitles?: { lang: string; label: string; url: string }[];
}
```

The main process sends `headers` with the media requests, so `Referer`-style
protection works in the app's player.

**`headers.Referer` on an `embed`.** Some embed hosts refuse a page
request that has no Referer ("We're Sorry! We can't find the file…" from
megaplay.buzz). Sakuga's desktop window is a `file://` page and never sends
one, and the phone page sends none by design. When an `embed` stream declares
`headers.Referer`, the app sends that Referer (reduced to its origin) on the
embed's own document request, only when the request has none, and only if it
is on your `metadata.baseUrl` host family — a source cannot claim to come from
another site. On a phone the iframe sends the computer's origin instead
(`referrerpolicy="origin"`, never a path or token). See `core/embed-referer.ts`.

**What `type` decides is what the app can measure.** `"hls"` and `"mp4"` are
played with a clock the app can read: it records the position you stopped at,
offers resume when you open the episode again (including from another source of
the same title), and marks an episode watched at the configured percentage. An
`"embed"` page hides the clock, so all the app records is that the episode was
opened. A resolver in your extension that turns an embed page into a real
`hls`/`mp4` stream is what makes resume work for that server; when the resolver
fails the app stays on the iframe and says that no exact position is tracked.

**Embeds are protected by the app.** When you return `type: 'embed'`, the
app loads that URL in a protected iframe: pop-ups, top-window redirects,
downloads, non-web schemes, and permission prompts are blocked, and
ad/tracker requests from the embed are filtered (Settings → Privacy and
Ads). The protection level (Standard/Strict) and
per-site overrides are controlled by the user, never by the extension.

**Prefer direct streams.** Extensions SHOULD return `hls` (`.m3u8`) or
`mp4` whenever the site offers a plain, unauthenticated stream: those play
in the app's own player with full controls, subtitles, and resume tracking.
Use `embed` only when the site  only offers an embedded player

**The host app may additionally resolve an `embed` stream for you.** With the
user's opt-in setting (Settings → Privacy and Ads → "Ad-free playback"), the
app can open your embed page in a hidden window on the computer, capture the
stream the embedded player requests, and play it in the app's own player
instead of the iframe. This is best-effort and experimental: a page that shows
a challenge, or a stream the app cannot capture or re-fetch, simply falls back
to the protected iframe exactly as before. It never changes what `getStream`
must return, and it never attempts to solve a challenge or decrypt anything.
Returning a direct `hls`/`mp4` stream is still strongly preferred: direct
streams always work in the app's player and never depend on this path.

### `getLatest(page) -> AnimeEntry[]` *(optional)*

Most recent additions from the source, **newest first**, 1-based `page`
(start at 1). Returns `AnimeEntry[]` — the same shape as `search()`.
Return `[]` when a page has no more results.

This is the **only optional metadata method**. The Browse screen shows one
"Latest" row per enabled extension that defines it; extensions without it are
simply skipped (they still work for search/detail/play). If your source has no
"recently added / recently updated" listing, just omit this method.

```js
async getLatest(page) {
  // fetch page of the site's recent list, newest first
  return [ { title, url, cover, id }, ... ];
}
```

### `mediaHeaders() -> MediaHeaderRule[]` *(optional)*

Declare the request headers **your own hosts** need changed. Synchronous; called
once when extensions are loaded/reloaded, never per request.

```ts
interface MediaHeaderRule {
  host: string;            // 'cdn.example.com' or '*.example.com'
  remove?: string[];       // header names to delete (case-insensitive)
  set?: Record<string, string>;  // headers to add or override
}
```

The worked example is AnimeHeaven. Its CDN answers **HTTP 400** to a
plain MP4 range request that carries `Sec-Fetch-Site: cross-site` — which is
what Chromium sends when the `<video>` element lives in a `file://` page — and
the player can only report that as `Media error (code 4)`. Removing that one
header makes the same request return 206 and play. The stream url itself is
unchanged, and the remote/proxy path never hit this because Node's `fetch` sends
no `Sec-Fetch-*` headers:

```js
// extensions/animeheaven/index.js
mediaHeaders() {
  // The CDN host rotates (co. / cz. / cu. / rk. all seen), so the rule is a
  // wildcard over the site's own domain, not a list of single hosts.
  return [{ host: '*.animeheaven.me', remove: ['sec-fetch-site'] }];
}
```

Rules the app will not accept, and what happens to them (see
`core/media-headers.ts`; the validation is unit-tested):

- the host must be a real host family you own: `example.com` or
  `*.example.com`. One-label hosts, IP literals, hosts with a scheme, port,
  path or `@`, and registry-level suffixes (`com`, `co.uk`) are rejected — a
  rule that would sit in front of half the internet is never installed;
- `*.example.com` matches `a.example.com` and `a.b.example.com`, never
  `example.com` itself and never `example.com.attacker.net`;
- at most 8 rules per app (first extensions in list order win) and 16 headers
  per rule; header names must be RFC 7230 tokens, values may not contain
  CR/LF (that would forge a second header line);
- an invalid rule is dropped and logged, a throwing `mediaHeaders()` is
  contained like any other extension error, and a partial rule never deletes
  the headers it did not mention (removal is applied to a copy of the
  request's own headers).
- whatever is applied is written to the app log once per reload
  (`media-headers: 1 media header rule(s) active`, one line per rule naming the
  host pattern, the headers and the source that asked). Changing another
  site's request shape is visible, not silent.

The user sees nothing: there is no setting per rule, and a source that declares
no rules changes nothing about how Sakuga sends requests.

## Manga sources

Manga, manhwa and manhua sources are extensions too, in the same folder and
installed the same ways (bundled, or **Install from URL**). A manga extension
says so in its metadata, and the app keeps it entirely apart from anime
sources: it never appears in an anime row, title page or the player, and its
titles go to the manga library.

```js
module.exports = {
  metadata: { id, name, version, baseUrl, type: 'manga' },
  search(query, page, prefs) { ... },      // -> MangaEntry[]
  getDetails(id, prefs) { ... },           // -> MangaDetails
  getChapters(id, prefs) { ... },          // -> Chapter[]
  getPages(chapterId, prefs) { ... },      // -> { pages: Page[] }
  getLatest(page, prefs) { ... }           // optional -> MangaEntry[]
};
```

`prefs` is what the user chose in Settings > Manga:
`{ languages: string[], adult: boolean }` - chapter languages as ISO codes
(`'en'`, `'es-la'`, `'pt-br'`) and whether erotica / pornographic titles may
be shown. Respect both.

```ts
interface MangaEntry   { id: string; title: string; url: string; cover: string }
interface MangaDetails {
  title: string; description: string; cover: string; genres: string[]; status: string;
  authors?: string[];
  anilistId?: number | null;   // used for the AniList manga list export
  malId?: number | null;       // used for the MyAnimeList manga file
  altTitles?: string[];
}
interface Chapter {
  id: string;
  number: number | null;       // may be fractional (10.5); null = unnumbered (oneshot)
  title: string; volume: string | null; language: string; group: string;
  publishedAt: string | null;  // ISO date
}
interface Page { url: string; key?: string; headers?: Record<string, string> }
```

- **One row per (chapter, group).** List every group's version; the reader
  continues with the same group when it has the next chapter, and the chapter
  list shows one row per number.
- **Leave out chapters with no pages** (official-publisher links and the like).
- **`key`** is a stable id for a page image. If your page links expire
  (MangaDex's last about 15 minutes), give each page a key that does not
  change (for example `<chapter hash>/<file name>`); the app caches pages by
  key in its manga image cache, which is separate from the anime cover cache
  and has its own size limit.
- **`anilistId` / `malId`**, when your site states them, let the user's
  manga list go to AniList and MyAnimeList from the Export page.

The worked example is `extensions/mangadex/index.js` (MangaDex's public API).

## Matching a source to AniList titles

The library's identity is an AniList title (`anilist_id` on every
row), and the Browse grid opens `#/title/<anilistId>` pages. **An extension is
never asked to know AniList ids.** The app does the matching, and an extension
that wants to help does so in the words its own site uses.

What the app does with your data (`core/title-aliases.ts` over the resolver in
`core/resolver/`, shared title rules in `shared/match.ts`): it searches your
`search()` for the title words the provider states (title and synonyms), then
compares the rows it gets back against the title it is looking for. The
comparison is on normalized words - lowercased, diacritics folded, 'an'/'the'
and standalone punctuation dropped - and a row only counts when the words agree
closely enough (a bare word of the query scores low). Nothing about your ids is
compared to anything AniList publishes.

What the app will not accept, and what happens to it:

- **An exact substring is not an answer.** A row whose title is a bare word of
  the query ("Attack", "Titan") is not joined; a row that is clearly another
  show with the same words is not joined either (a title joined to its own
  movie, an unrelated show carrying the same word); the rule is on words, and a
  weak match stays weak.
- **A source's own numbering is never trusted across sources.** An episode is
  offered as *episode N* only from your `Episode.number` (positional mapping
  when that deviates - see `getEpisodes`), so joining titles cannot move a
  position.
- **A title nothing matched is kept, and labelled.** It is shown as
  "unmatched" rather than dropped or quietly given an AniList id it does not
  have, and its card's play control opens that source's episode list instead of
  the title's picker.
- The match is recorded with its evidence: the app keeps how sure it was
  (`confidence` on the alias) and how a row's episodes line up with the
  title's (`mapping: 'number' | 'position'`, see `getEpisodes`), and a row it
  only reached by search is shown as "found by search - not a match". Re-deciding
  is a re-search, never a silent re-guess.

What gets logged: a search that leads to a title page logs the query and the
provider's title, the same way the other searches do. No ids of your site are
stored in anything sent to AniList, and the AniList write (the Export page)
only ever carries what the library already knows about a matched title.

If your site states the same show under several names (dub and sub, or a
localized title), return the row the site itself considers the show - your
`AnimeEntry.title` is what the card shows beside the provider's words, and the
app keeps both spellings next to each other on purpose.

## Rules

1. **Never throw** — return `{ error: true, message }` instead.
2. **No filesystem access outside your own folder.** Extensions run in the
   main process; you technically *can* touch the FS, but you must not.
3. **Network**: use plain `https`/`http` (Node) or any fetch that works in
   the Electron main process. Set your own User-Agent/Referer per site.
4. **Timeouts**: the app cancels any call slower than 30 s and shows a
   timeout error. Do long work in the background if needed.
5. **ids are opaque strings** — the core stores `(extensionId, animeId)`
   pairs, so an extension id may be anything unique on its site
   (slug, number, URL-encoded path, …).
6. **Enabled / disabled** state is kept by Sakuga in its data directory
   (`extension-state.json`), keyed by extension id.

## Testing an extension

Test parsing offline against recorded pages with `node:test`
(`tests/mock-extension.test.ts` shows how an extension is loaded and called), and
check the live site separately.

## Your first extension (quickstart)

1. Copy the smallest working example:

   ```bash
   mkdir -p ~/my-extensions && cp -r extensions/mock ~/my-extensions/my-source
   ```

2. Edit `~/my-extensions/my-source/index.js`: set `metadata` (unique `id`,
   `name`, `version`, `baseUrl`) and replace the method bodies with your
   site's real requests. Keep the error-object convention:

   ```js
   try {
     // ... fetch and parse ...
     return { title, url, cover, id };
   } catch (e) {
     return { error: true, message: String(e) };
   }
   ```

3. Save a few of the site's pages and test what your parsers return,
   plus the error paths.

4. `SAKUGA_EXTENSIONS_DIR=~/my-extensions npm start` — the folder is loaded
   at start-up and the source appears in Browse and on the Sources page with
   its display name. Disable/enable it live from that page; the app reloads
   extensions in place, no restart needed.

5. Publish it in a repository (`scripts/build-extension-repo.mjs`, see
   [Extensions](extensions.md#distributing-extensions)) or share the file's URL.

Tips:

- **Debug with real HTTP first.** Before writing selectors, confirm each
  endpoint from your terminal: `curl -sS 'https://site/…' | head`. The
  anikoto and reanime extensions were built this way.
- **Keep ids opaque and stable.** Any string works; the core stores
  `(extensionId, animeId)` pairs, so ids only need to be unique *within*
  your site.
- **Embeds are fine.** If the video plays in a third-party player page,
  return `type: 'embed'` with the embed URL — the app iframes it. Note that
  playback position inside an iframe is not observable.
- **Never** touch the filesystem outside your folder, and set the site's expected `User-Agent`/`Referer`
  yourself in each request.

## Installing from a URL

Users can install your extension without rebuilding the app: **Sources →
Install from URL** with an `https://` URL pointing at your `index.js`
(GitHub blob links work; they are converted to
`raw.githubusercontent.com`). The file is fetched once — https only, at most
3 redirects, 15 s, 512 KB — and the preview shows the full source, size and
SHA-256 before anything is stored or executed. After confirmation it is
stored under `<data>/extensions/<id>/index.js` and loaded by the same loader
as bundled extensions, so the same contract, validation and wrapping apply.
The snapshot is never re-fetched and there is no auto-update; updating means
reinstalling from a URL, which re-runs the warning flow.

## Remote access (phones)

Extensions run on the computer, inside the computer's Sakuga process — not
in the phone's browser. Remote clients (phone browsers) can never install,
remove, update or download extensions: those channels are permanently denied
in the remote channel policy (core/remote/policy.ts), and the policy test
keeps them that way. Extensions you install on the computer work for remote
clients automatically, because browse, search and playback all execute on
the computer; the phone only displays the result.

