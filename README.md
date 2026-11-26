# Sakuga

<img src="assets/logo/sakuga-icon.svg" width="64" alt="Sakuga logo" />

Sakuga is a desktop app for watching anime and reading manga. It keeps one library across
every source, remembers where you stopped, and plays episodes from websites through
extensions. A phone, tablet or another computer can use the library through its browser,
and a phone can keep downloaded episodes for offline viewing.

Windows and Linux. MIT licensed.

## Features

- **One library per title.** Titles are identified by their AniList entry, so the same show
  from different sources is a single entry with shared progress.
- **Browse and search** through AniList: filters, tags, seasons, advanced search, and a row
  per source with its latest releases.
- **Built-in player** with resume, next episode, opening/ending skip (AniSkip), subtitles,
  playback speed and optional Anime4K upscaling.
- **Manga reader** with vertical, paged, right-to-left and two-page modes.
- **Downloads** for anime and manga, with a queue, multiple folders and local playback;
  automatic downloads of new episodes, the next episodes kept ready, watched ones cleaned up.
- **Remote access** from a phone, tablet or another computer over your network or Tailscale,
  with offline downloads on the phone, progress sync when it reconnects, and a remote for the
  computer's player.
- **AniList and MyAnimeList** export, AniList import and automatic AniList sync.
- **Extensions** add sources; each one is a single JavaScript module. The official ones are
  installed on first launch from [sakuga-extensions](https://github.com/WyrdWonton/sakuga-extensions)
  and updated from the Sources page; other repositories can be added.
- **Updates** from GitHub Releases, from inside the app.

## Install

| Platform | Guide |
| --- | --- |
| Windows 10 / 11 (x64) | [Windows installation](docs/install-windows.md) |
| Linux (x64) | [Linux installation](docs/install-linux.md) |
| Phone, tablet or another computer | [Other devices](docs/devices.md) |

Downloads are on the [Releases](https://github.com/WyrdWonton/Sakuga/releases/latest) page.

## Documentation

| Topic | Document |
| --- | --- |
| Using Sakuga: shortcuts, downloads, export, troubleshooting, data location | [User guide](docs/guide.md) |
| Building, testing and packaging from source | [Building](docs/building.md) |
| What extensions are and how to write one | [Extensions](docs/extensions.md) |
| The extension contract, method by method | [Extension API reference](docs/extension-api.md) |

## License

MIT, see [LICENSE](LICENSE). Bundled fonts are under the SIL Open Font License
(`ui/public/fonts/LICENSE-OFL.txt`). The Anime4K shaders are MIT
(`ui/anime4k/glsl/LICENSE`).

Sakuga does not host or distribute any media. Sources are third-party websites accessed
through extensions; their availability and content are the responsibility of those sites.
*AI helped with extensions, code organization, code comments, unit test, documentation, bugs. Anything AI does is reviewed and tested before implementation. Model used - Qwen-flash-next MoE via strata
