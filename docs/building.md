# Building from source

## Requirements

- Node.js 20 or newer, npm
- Git
- Linux is recommended for packaging; the Windows packages are built from Linux. Wine is only
  needed for `npm run check:win:boot`.

`better-sqlite3` ships prebuilt binaries for Electron, so no native toolchain is required.
After changing the Electron or Node version, run `npm run rebuild`.

## Run

```bash
git clone https://github.com/WyrdWonton/Sakuga.git
cd Sakuga
npm install
npm start
```

`npm start` compiles the main process (`tsc`), type-checks and bundles the renderer
(`tsc` + Vite), and launches Electron. The first run creates the data directory with the
SQLite database and `settings.json`, and offers the official extensions.

No source is part of this repository. To work on sources, clone
[sakuga-extensions](https://github.com/WyrdWonton/sakuga-extensions) and load it directly:

```bash
SAKUGA_EXTENSIONS_DIR=../sakuga-extensions npm start
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm start` | Build and run |
| `npm run build` | Build main and renderer into `dist/` |
| `npm test` | Unit and integration tests (`node:test` + `tsx`), offline |
| `npm run test:remote` | Phone server and bridge tests |
| `npm run test:live` | Tests against live services, one file at a time (`tests/live/`) |
| `npm run test:mobile` | Phone UI walk in an emulated phone window (set `SAKUGA_EXTENSIONS_DIR` for its manga pages) |
| `npm run test:layout` | Desktop layout checks at several window sizes and both themes |
| `npm run test:embed` / `test:resolver` | Embed player and stream resolver harnesses |
| `npm run dist:win:installer` | Windows NSIS installer, its blockmap and `latest.yml` in `release/` |
| `npm run dist:win` | Unpacked Windows build in `release/win-unpacked/` |
| `npm run dist:linux` | AppImage and `latest-linux.yml` in `release-linux/` |
| `npm run boot:parse` | Parse every built file and resolve its requires against the packaged file list |
| `npm run check:win` | Structural check of a Windows build |
| `npm run check:win:boot` | Start the packaged Windows build under Wine |
| `npm run rebuild` | Rebuild `better-sqlite3` for the installed Electron |

App-launching harnesses open their window off-screen and without focus. Set
`SAKUGA_TEST_DISPLAY` (`primary`, `secondary`, a display index or part of its label) to show
the window on a display instead. On Linux they run under XWayland; `SAKUGA_TEST_WAYLAND=1`
keeps native Wayland.

## Environment variables

| Variable | Effect |
| --- | --- |
| `SAKUGA_DATA_DIR` | Use this directory for all data (database, settings, logs, Electron storage) |
| `SAKUGA_ENABLE_MOCK=1` | Load the offline mock source (`extensions/mock`) |
| `SAKUGA_INITIAL_HASH` | Open this route on start |
| `SAKUGA_EVAL` / `SAKUGA_EVAL_OUT` | Evaluate a script in the window and write its result |
| `SAKUGA_SCREENSHOT` | Write a screenshot of the window and quit |
| `SAKUGA_UPDATE_URL` | Use a generic update feed instead of GitHub Releases |
| `SAKUGA_EXTENSIONS_DIR` | Also load extensions from this folder (`<id>/index.js`), ahead of installed copies |
| `SAKUGA_REPO_URL` | Read the official extension repository from this address (its signature is still checked) |

## Releases

Updates are served by `electron-updater` from the GitHub Releases of this repository
(`build.publish` in `package.json`). For a release:

1. Set `version` in `package.json`.
2. Run `npm run dist:win:installer` and `npm run dist:linux`.
3. Create a release tagged `v<version>` and attach:

   | File | Source |
   | --- | --- |
   | `Sakuga-Setup-<version>.exe` | `release/` |
   | `Sakuga-Setup-<version>.exe.blockmap` | `release/` |
   | `latest.yml` | `release/` |
   | `Sakuga-<version>-x86_64.AppImage` | `release-linux/` |
   | `latest-linux.yml` | `release-linux/` |

The `.yml` files carry the SHA-512 of their installer; upload them from the same build.

The Windows executables are not code-signed (`build.win.signExecutable: false`).

## Project layout

```
core/          Main process: window, IPC, database access, downloads, phone server,
               stream resolver, AniList/MyAnimeList clients, updater
  downloads/   Download queue, fetchers (MP4, HLS), records, the local source
  remote/      Phone server: pairing, API, stream proxy, security policy
  resolver/    Embed stream resolver (hidden capture windows)
db/            SQLite schema, migrations and queries
shared/        Types and pure logic used by both processes
ui/            Renderer (Vite): views, player, reader, phone app, offline layer
  offline/     Phone storage, offline bridge, sync, service worker client
  anime4k/     Anime4K WebGL runtime and the official GLSL shaders
extensions/    The offline mock source used by tests (SAKUGA_ENABLE_MOCK=1)
scripts/       Build checks, test runners, icon tools, extension repository builder
tests/         Test suites and recorded fixtures
assets/        Logo and icons
docs/          Documentation
```

Rules the code follows:

- The core contains no site-specific logic; everything about a website lives in its
  extension, published in an extension repository.
- An extension failure degrades to an error message, never a crash.
- A new IPC channel needs a handler in the main process, an entry in
  `shared/bridge-channels.ts`, and an explicit entry in `core/remote/policy.ts` (phones are
  denied by default).

Writing a source: [Extensions](extensions.md).
