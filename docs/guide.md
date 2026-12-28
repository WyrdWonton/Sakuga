# Sakuga user guide

## Pages

| Page | Purpose |
| --- | --- |
| Browse | AniList search with filters, Continue watching, a row of new releases per source, the current season |
| Library | Your titles by status, with bookshelves, tags, favourites, History and Statistics |
| Discover | Trending, popular and seasonal lists, and recommendations |
| Downloads | The download queue, downloaded titles, storage and download folders |
| Export | MyAnimeList file export, AniList export, import and automatic sync |
| Sources | Installed sources, their order and default, server preferences, Get sources (repositories and updates), Install from URL |
| Settings | Playback, appearance, library, notifications, data, privacy, phone access, updates |

The **Anime | Manga** switch in the top bar switches every page between anime and manga.

## Titles and sources

A title page belongs to an AniList entry. Pick an episode or chapter, then a source under
**Where to watch** / **Where to read**. The same title from several sources is one library
entry, and progress is kept by episode number, so changing source keeps your place.
Sources appear under **Where to watch** as each one answers, so a slow site does not hold up
the others.

AniList titles can appear in the language you prefer. **Title language** under Settings →
Anime data chooses **Romaji** (romanized Japanese, the default), **English** or the **native**
title; it covers the Search grid, Discover, title pages and the library. Source names — the
Browse rows and source pages — keep the source's own words, and a title AniList has no variant
for in your chosen language keeps its own.

### Filler episodes

For shows listed on [animefillerlist.com](https://www.animefillerlist.com/shows), filler
episodes have a dashed blue edge in the episode list (mixed canon and filler a dotted one),
with a count and **Hide filler** above the list. Source pages tag the same episodes **Filler** or **Mixed**.
A season that AniList lists under its own name usually has no list there, and shows none.

Sources are third-party websites handled by extensions, installed from the official
extension repository on first launch or later under **Sources → Get sources**. Anime sources
are labelled **Best** (they play in Sakuga's player: resume, Anime4K and downloads work),
**Good** (some servers do) or **Basic** (the site's own player); first launch checks the Best
and Good ones, and you choose the rest. They can be
slow, change or go offline; use another source when one fails. Source fixes arrive as
extension updates, shown on the Sources page. **Sources** shows what each source offers (sub,
dub, built-in player or the site's own player), its health, and a **Test this source** button.

A source page (opened from a source's row on Browse) shows that site's own entry. **AniList
page** next to **Download** opens the title's AniList page in Sakuga, with every source, the
downloads and the library entry. On Browse, **Show more** on a source's row lists more of its titles and has a search
box that searches that source directly.

Servers marked as the site's own player run the website inside Sakuga: resume and Anime4K
are not available there.

## Player

- **A4K** applies Anime4K upscaling. Mode A suits 1080p sources, B 720p, C 480p; use
  **Fast** on weaker GPUs. Off by default, remembered per device.
- **OP** skips the opening when its time is known (AniSkip); the ending can be skipped
  automatically (Settings → Playback).
- The download button saves the current or upcoming episodes.

## Downloads

Add a folder on the **Downloads** page first. **Download** on a title page, a source page or
in the player offers the picked episode, the next three, episodes you choose, or all of them,
with source, audio, quality and folder. For episodes you choose, click numbers or type them,
for example `1-12, 15, 180-220`.

- The queue resumes after a restart. A download that stalls is retried and resumed. A server
  whose video host refuses the download hands over to the episode's next server.
- **Change source** moves a queued or failed download to another source with the same title.
- Downloaded titles play from **Downloads** on their title page, or from the Downloads page.
  When an episode is downloaded, Library and Continue watching ask whether to play the
  download or stream it (configurable).
- Only files Sakuga downloaded are listed. Each title folder contains a `sakuga.json`
  record next to the files.
- Servers that only offer the site's own player are downloaded through the built-in stream
  resolver when possible; otherwise the download reports it and another source can be chosen.

### Automatic downloads

**Automatic downloads** in a title's Download menu sets a rule for that title and source:

| Option | Effect |
| --- | --- |
| New episodes | Each episode the source lists after the rule is saved is downloaded |
| Keep next | The next 1-10 unwatched episodes stay downloaded; finishing one queues the next |
| Delete watched | Watched episodes of the title are deleted soon after watching (30 minutes) or after 1, 7 or 30 days |

Episode lists are checked about every 30 minutes while Sakuga runs. Rules are listed, edited
and paused under **Automatic** on the Downloads page. Manga rules work the same with
chapters.

On a phone running the installed app, **Keep on this phone** in the Download menu keeps the
next episodes saved on the phone (downloading them on the computer first when needed) and
removes watched copies after a set time. It runs while the app is open on the phone.

## Manga

Reading modes: vertical scroll, single pages left-to-right or right-to-left, and two pages
side by side, set per title. The next chapter loads near the end of the current one. Chapter
languages, adult titles, reader width and the image cache are under Settings → Manga.

## Export and sync

- **MyAnimeList:** **Find matches**, resolve entries under **Needs a look**, then
  **Download file** and upload it on MyAnimeList's import page. A MyAnimeList Client ID
  (Settings → Anime data) is optional and only used when AniList is unreachable.
- **AniList:** create an API client on AniList, set its redirect URI to the address shown
  in Settings → Anime data, and enter the Client ID there. **Connect AniList**, then
  **Send to AniList**, **Import from AniList**, or enable automatic sync.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `/` | Quick search |
| `Ctrl+K` / `Cmd+K` | Command palette |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `Esc` | Close the search section, a sheet or a menu |
| `Ctrl+S` / `Cmd+S` | Save Settings |
| Arrow keys | Move between covers in a row |

Player:

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `Left` / `Right` | Seek 5 seconds |
| `Up` / `Down` | Volume |
| `F` | Fullscreen |
| `-` / `+` | Playback speed |
| `O` | Skip the opening |
| `?` | Shortcut list |

Reader: `N` / `P` next and previous chapter, `Esc` back.

## Troubleshooting

| Problem | Action |
| --- | --- |
| A source shows an error or nothing | Retry later or use another source; check its health on Sources |
| An episode does not play | Choose another server in the player, or another source on the title page |
| A website player looks broken | Use **Change protection** in the player for that server |
| A download fails | Use **Retry**, or **Change source** on the Downloads page |
| Sakuga does not start (Windows) | See `%APPDATA%\Sakuga\logs\startup-error.log` |
| Anything else | Settings → Diagnostics → **Copy bug report** (paths and account names are removed) |

Phone and other-device problems: [Other devices](https://github.com/WyrdWonton/Sakuga/blob/main/docs/devices.md#troubleshooting).

## Data location

| System | Path |
| --- | --- |
| Windows | `%APPDATA%\Sakuga` |
| Linux | `~/.config/Sakuga` |
| macOS | `~/Library/Application Support/Sakuga` |

The folder holds the library database, settings, logs and caches. Downloads are stored only
in the folders chosen on the Downloads page. Close Sakuga and delete the folder to reset it.
