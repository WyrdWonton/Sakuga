/**
 * SQLite layer: library membership, bookshelves, and per-episode progress.
 * (phase 5)
 *
 * One connection per process, opened once via openDb() from the main entry.
 * All functions are synchronous (better-sqlite3) and throw plain Errors with
 * user-facing messages; the IPC layer turns those into invoke rejections.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { autoDatePatch } from '../shared/library-dates';
import { normalizeTitle } from '../shared/match';

export interface BookshelfRow {
  id: number;
  name: string;
  /** Number of library entries in this bookshelf. */
  count: number;
}

export type LibraryStatus =
  | 'watching'
  | 'completed'
  | 'on_hold'
  | 'dropped'
  | 'plan_to_watch';

export const LIBRARY_STATUSES: LibraryStatus[] = [
  'watching',
  'completed',
  'on_hold',
  'dropped',
  'plan_to_watch'
];

/** what an entry is. Anime and manga share one library table. */
export type LibraryMedia = 'anime' | 'manga';

export function isLibraryMedia(v: unknown): v is LibraryMedia {
  return v === 'anime' || v === 'manga';
}

export interface LibraryRow {
  id: number;
  /** 'anime' or 'manga' (migration 28). */
  media: LibraryMedia;
  source_id: string;
  anime_id: string;
  title: string;
  cover: string;
  status: LibraryStatus;
  bookshelf_ids: number[];
  /** When the resolver last answered "which sources carry this" (epoch ms),
  or null when it never was asked. The answer lives in `source_map`. */
  title_resolved_at: number | null;
  /** The AniList title this entry is. NULL means "nothing matched it"
  — the entry keeps its own source row as its identity, and the UI says it is
  unmatched. Two entries never share one value. */
  anilist_id: number | null;
  known_episode_count: number | null;
  known_episode_checked_at: number | null;
  completed_episodes: number;
  last_episode_id: string | null;
  last_episode_number: number | null;
  /** Which source row the last episode actually came from (
   *  the entry is one title, and the last watch may be on any of its rows).
   *  null = never recorded, in which case the entry’s own row is what was
   *  recorded against — migration 25 says that for older rows. */
  last_source_id: string | null;
  last_anime_id: string | null;
  last_position: number;
  last_duration: number;
  last_watched_at: number;
  added_at: number;
  /** Matched MyAnimeList id or null. */
  mal_id: number | null;
  /** User score 1..10 or null. */
  score: number | null;
  notes: string;
  started_at: number | null;
  finished_at: number | null;
  favorite: boolean;
  /** Tag names attached to this entry. */
  tags: string[];
  /** hidden from Continue watching at this time (epoch ms; 0 = not hidden). */
  cw_hidden_at?: number;
  /** AniList title variants (migration 33) for the title-language option:
   *  what AniList holds for a matched entry, stored once. Undefined on rows
   *  that predate the migration and on test-built rows; null once fetched
   *  with no answer for that language. */
  title_romaji?: string | null;
  title_english?: string | null;
  title_native?: string | null;
  /** When the variants were fetched (epoch ms); null/undefined = never. */
  title_variants_at?: number | null;
}

export interface EpisodeProgress {
  position: number;
  duration: number;
  completed: boolean;
  episode_number: number | null;
}

export type ProgressMap = Record<string, EpisodeProgress>;

let db: Database.Database | null = null;

/**
 * Ordered schema migrations, tracked with PRAGMA user_version.
 *
 * Migration 1 is the schema, exactly as it existed. Later work appends
 * NEW migrations with higher version numbers; an existing migration is never
 * edited. Each migration runs inside a transaction and the runner sets
 * user_version to the migration's version as part of it.
 */
export const MIGRATIONS: ReadonlyArray<{
  version: number;
  up: (d: Database.Database) => void;
}> = [
  {
    version: 1,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS folders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS library (
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          cover TEXT NOT NULL DEFAULT '',
          folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
          last_episode_id TEXT,
          last_episode_number INTEGER,
          last_position REAL NOT NULL DEFAULT 0,
          last_duration REAL NOT NULL DEFAULT 0,
          last_watched_at INTEGER NOT NULL DEFAULT 0,
          added_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (source_id, anime_id)
        );
        CREATE TABLE IF NOT EXISTS episode_progress (
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          episode_id TEXT NOT NULL,
          position REAL NOT NULL DEFAULT 0,
          duration REAL NOT NULL DEFAULT 0,
          completed INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (source_id, anime_id, episode_id)
        );
      `);
    }
  },
  {
    // v2: library status. Existing rows default to 'watching'.
    version: 2,
    up: (d) => {
      d.exec(`
        ALTER TABLE library
          ADD COLUMN status TEXT NOT NULL DEFAULT 'watching';
      `);
    }
  },
  {
    // v3: folders -> bookshelves. Bookshelves are renamed folders;
    // an anime may now sit in several bookshelves via the junction table.
    // The library table is rebuilt so rows get a stable `id` (used as
    // library_bookshelves.library_id) and the old single folder_id column
    // is dropped in the same migration.
    version: 3,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS bookshelves (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE
        );
        INSERT INTO bookshelves (id, name) SELECT id, name FROM folders;

        -- Copy the old single-folder assignments BEFORE dropping the
        -- folders table: with foreign keys enabled (better-sqlite3
        -- default), dropping it would NULL out library.folder_id via
        -- its v1 ON DELETE SET NULL reference before we could read it.
        CREATE TABLE IF NOT EXISTS library_bookshelves (
          library_id INTEGER NOT NULL,
          bookshelf_id INTEGER NOT NULL,
          PRIMARY KEY (library_id, bookshelf_id)
        );
        INSERT INTO library_bookshelves (library_id, bookshelf_id)
          SELECT rowid, folder_id FROM library WHERE folder_id IS NOT NULL;
        DROP TABLE folders;

        CREATE TABLE library_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          cover TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'watching',
          last_episode_id TEXT,
          last_episode_number INTEGER,
          last_position REAL NOT NULL DEFAULT 0,
          last_duration REAL NOT NULL DEFAULT 0,
          last_watched_at INTEGER NOT NULL DEFAULT 0,
          added_at INTEGER NOT NULL DEFAULT 0,
          UNIQUE (source_id, anime_id)
        );
        INSERT INTO library_new (
          id, source_id, anime_id, title, cover, status,
          last_episode_id, last_episode_number,
          last_position, last_duration, last_watched_at, added_at
        )
        SELECT
          rowid, source_id, anime_id, title, cover, status,
          last_episode_id, last_episode_number,
          last_position, last_duration, last_watched_at, added_at
        FROM library;
        DROP TABLE library;
        ALTER TABLE library_new RENAME TO library;
      `);
    }
  },
  {
    version: 4,
    up: (d) => {
      d.exec(`
        ALTER TABLE library ADD COLUMN known_episode_count INTEGER;
        ALTER TABLE library ADD COLUMN known_episode_checked_at INTEGER;
      `);
    }
  },
  {
    // v5: user-defined bookshelf order. Existing shelves keep
    // their current id order by getting position = id.
    version: 5,
    up: (d) => {
      d.exec(`
        ALTER TABLE bookshelves ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
        UPDATE bookshelves SET position = id;
      `);
    }
  },
  {
    // v6: recent searches dropdown. One row per distinct query;
    // re-running a search bumps last_used_at + use_count instead of adding
    // a duplicate.
    version: 6,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS recent_searches (
          query TEXT PRIMARY KEY,
          last_used_at INTEGER NOT NULL,
          use_count INTEGER NOT NULL DEFAULT 1
        );
      `);
    }
  },
  {
    // v7: persistent metadata cache for MAL/Jikan responses.
    // Keyed by lookup type + query/id; 7-day TTL enforced on read.
    version: 7,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS mal_cache (
          key TEXT PRIMARY KEY,
          json TEXT NOT NULL,
          fetched_at INTEGER NOT NULL
        );
      `);
    }
  },
  {
    // v8: matched MyAnimeList id on library rows.
    version: 8,
    up: (d) => {
      d.exec(`ALTER TABLE library ADD COLUMN mal_id INTEGER;`);
    }
  },
  {
    // v9: MAL export matching results. One row per library entry;
    // `confirmed` means the user confirmed the match in the review screen
    // (or it came from a stored mal_id) and is never re-asked.
    version: 9,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS mal_map (
          library_id INTEGER PRIMARY KEY REFERENCES library(id) ON DELETE CASCADE,
          mal_id INTEGER NOT NULL,
          title TEXT NOT NULL,
          episodes INTEGER,
          confirmed INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // v10: MAL review data. verdict + top candidates are stored
    // from the match run so the review screen works offline; mal_skip marks
    // entries the user skipped (also covers unmatched entries, which have
    // no mal_map row at all).
    version: 10,
    up: (d) => {
      d.exec(
        `ALTER TABLE mal_map ADD COLUMN verdict TEXT NOT NULL DEFAULT 'matched';`
      );
      d.exec(`ALTER TABLE mal_map ADD COLUMN candidates TEXT;`);
      d.exec(`
        CREATE TABLE IF NOT EXISTS mal_skip (
          library_id INTEGER PRIMARY KEY REFERENCES library(id) ON DELETE CASCADE
        );
      `);
    }
  },
  {
    // v11: episode numbers on progress rows so the MAL export can
    // compute the contiguous 1..N watched run, not just a count.
    version: 11,
    up: (d) => {
      d.exec(`ALTER TABLE episode_progress ADD COLUMN episode_number INTEGER;`);
    }
  },
  {
    // v12: last-good server per source so automatic fallback can
    // resume on the server that worked last time.
    version: 12,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS source_server_pref (
          source_id TEXT PRIMARY KEY,
          server_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // v13: opening-skip timestamps per anime.
    version: 13,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS anime_opening (
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          start REAL NOT NULL,
          end REAL NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (source_id, anime_id)
        );
      `);
    }
  },
  {
    // v14: library depth data: per-title score, notes, dates,
    // favorite flag, and tag storage (tags + library_tags junction).
    version: 14,
    up: (d) => {
      d.exec(`
        ALTER TABLE library ADD COLUMN score INTEGER;
        ALTER TABLE library ADD COLUMN notes TEXT NOT NULL DEFAULT '';
        ALTER TABLE library ADD COLUMN started_at INTEGER;
        ALTER TABLE library ADD COLUMN finished_at INTEGER;
        ALTER TABLE library ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE COLLATE NOCASE
        );
        CREATE TABLE IF NOT EXISTS library_tags (
          library_id INTEGER NOT NULL REFERENCES library(id) ON DELETE CASCADE,
          tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (library_id, tag_id)
        );
      `);
    }
  },
  {
    // v15: learned server-name priority. Learned automatically
    // from getServers results; the user can reorder the names in Settings.
    version: 15,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS server_names (
          name TEXT PRIMARY KEY,
          position INTEGER NOT NULL,
          learned_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // v16: per-server protection choice. The player's "Change
    // protection" control stores the chosen level ('standard' | 'strict')
    // per server so a broken player only has to be fixed once. "Off for
    // this site" is stored in settings.protectionOffSites (host-based).
    version: 16,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS server_protection (
          server_key TEXT PRIMARY KEY,
          level TEXT NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // Per-entry baseline for new-episode notifications. NULL until
    // the first check after enabling records it (that check notifies nothing).
    version: 17,
    up: (d) => {
      d.exec(`
        ALTER TABLE library ADD COLUMN last_notified_episode INTEGER;
      `);
    }
  },
  {
    // Watch-history events. One row each time an episode becomes
    // watched (playback threshold or manual action). `episode` is the
    // episode number when the source provides one. Nothing is backfilled
    // for progress rows that have no watch timestamp.
    version: 18,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS watch_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          library_id INTEGER NOT NULL REFERENCES library(id) ON DELETE CASCADE,
          episode INTEGER,
          origin TEXT NOT NULL CHECK (origin IN ('playback', 'manual')),
          at INTEGER NOT NULL,
          duration_seconds INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_watch_events_at ON watch_events(at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_events_uniq
          ON watch_events(library_id, episode, origin, at);
      `);
    }
  },
  {
    // remote access device store. Only the SHA-256 hash of each
    // device token is stored — never the token itself.
    version: 19,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS remote_devices (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL DEFAULT '',
          token_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_remote_devices_revoked
          ON remote_devices(revoked);
      `);
    }
  },
  {
    // per-server protection choice for REMOTE clients. The
    // phone browser has no Electron guard, so its protection is the iframe
    // sandbox ('sandboxed' default or 'off'). Kept in a separate table from
    // server_protection so fixing one server on the phone never changes the
    // desktop, and vice versa.
    version: 20,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS server_protection_remote (
          server_key TEXT PRIMARY KEY,
          level TEXT NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // resolver failure memory. One row per server key; the
    // driver skips servers remembered as failing and uses the
    // iframe path instead. "Try again" in Settings deletes the row.
    version: 21,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS resolver_failures (
          server_key TEXT PRIMARY KEY,
          failed_at INTEGER NOT NULL,
          reason TEXT NOT NULL
        );
      `);
    }
  },
  {
    // per-server ad-free override. One row per server key;
    // ad_free = 1 forces the resolver for this server, 0 forces the iframe,
    // and NO ROW = follow the global embedResolver setting.
    version: 22,
    up: (d) => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS resolver_overrides (
          server_key TEXT PRIMARY KEY,
          ad_free INTEGER NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    // AniList-first matching. A library entry can now be matched
    // through AniList, whose id space is not MyAnimeList's. `mal_id` stays NOT
    // NULL — every consumer of this table has always read an integer id — and
    // `id_space` says which provider's id it is. A row with id_space='anilist'
    // stores the AniList id in BOTH columns (there is no MyAnimeList id to
    // store), and the XML export's row source skips those rows because there is
    // no MyAnimeList entry to attach them to. `anilist_id` also carries the
    // AniList id on MAL-space rows, so the review screen can relink a chosen
    // candidate without searching again.
    version: 23,
    up: (d) => {
      d.exec(`ALTER TABLE mal_map ADD COLUMN anilist_id INTEGER;`);
      d.exec(
        `ALTER TABLE mal_map ADD COLUMN id_space TEXT NOT NULL DEFAULT 'mal';`
      );
      d.exec(
        `CREATE INDEX IF NOT EXISTS idx_mal_map_anilist ON mal_map (anilist_id);`
      );
    }
  },
  {
    // AniList-first library identity. A library entry IS an
    // AniList title, and the source rows it can be played from are aliases in
    // `source_map` — which is what the release request asked for (the same
    // anime added from two sources is ONE entry, not two). Episode progress
    // that has to survive a source change lives in `title_progress`, keyed by
    // the 1-based episode number the app shows; `episode_progress` has carried
    // that number since its own migration, so the fold is a re-key and not a
    // guess. `anilist_id` is NULLABLE on purpose: a title no provider matched
    // keeps its (source_id, anime_id) row, and the UI says it is unmatched —
    // the app never invents an identity and never breaks a library that exists.
    version: 24,
    up: (m) => {
      m.exec(`ALTER TABLE library ADD COLUMN anilist_id INTEGER;`);
      // When the resolver last answered "which sources carry this" (epoch ms),
      // or null when it never was asked. The answer itself lives in `source_map`
      // below; this only says the question was asked, so a re-visit of a title
      // page costs no searches (and the refresh path can ignore it).
      m.exec(`ALTER TABLE library ADD COLUMN title_resolved_at INTEGER;`);
      m.exec(`CREATE INDEX IF NOT EXISTS idx_library_anilist ON library (anilist_id);`);
      // `notes` is the resolver's own words about the row, kept as data.
      // `title`/`cover` are the source's own words for the row, recorded when
      // the row was seen: the UI shows them next to it so a user can tell
      // which row is whose ("Attack on Titan 2nd Season" vs "Season 2").
      m.exec(
        `CREATE TABLE IF NOT EXISTS source_map (
           library_id INTEGER NOT NULL,
           source_id TEXT NOT NULL,
           anime_id TEXT NOT NULL,
           title TEXT NOT NULL DEFAULT '',
           cover TEXT NOT NULL DEFAULT '',
          /* a JSON array of what the resolver noticed about the row
           ("count-mismatch", "merged-parts", …) — kept because the release
           asks for the evidence next to a source row, not a conclusion. */
           notes TEXT NOT NULL DEFAULT '',
           confidence REAL NOT NULL DEFAULT 1,
           verdict TEXT NOT NULL DEFAULT 'auto',
           mapping TEXT NOT NULL DEFAULT 'number',
           at INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (library_id, source_id, anime_id)
         );`
      );
      // One source row belongs to one entry, never to two.
      m.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_source_map_pair ON source_map (source_id, anime_id);`
      );
      m.exec(
        `CREATE TABLE IF NOT EXISTS title_progress (
           library_id INTEGER NOT NULL,
           episode_number INTEGER NOT NULL,
           position REAL NOT NULL DEFAULT 0,
           duration REAL NOT NULL DEFAULT 0,
           completed INTEGER NOT NULL DEFAULT 0,
           updated_at INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY (library_id, episode_number)
         );`
      );
      // Every row that exists already is a source row of itself, and the user
      // chose it — that is what its own extension result said.
      m.exec(
        `INSERT INTO source_map (library_id, source_id, anime_id, verdict, confidence, at)
           SELECT id, source_id, anime_id, 'user', 1, added_at FROM library;`
      );
      // already wrote AniList ids (mal_map.anilist_id, above):
      // the identity is reused, never re-matched, so migrating costs no network.
      m.exec(
        `UPDATE library SET anilist_id =
           (SELECT anilist_id FROM mal_map WHERE library_id = id AND anilist_id > 0);`
      );
      // Folding the duplicates the old model allowed: two rows for one anime. The survivor is the
      // earliest added row, ties broken by id, so the answer cannot depend on
      // insertion order. The other rows become aliases of it, and their depth
      // data is merged with a stated rule: the NEWER row wins each individual
      // field (score, notes, favourite, dates, the furthest progress), and
      // bookshelves and tags are unioned. Nothing is dropped.
      const foldDupes = m.transaction(() => {
        const rowsByAnilist = m
          .prepare(`SELECT id, anilist_id FROM library WHERE anilist_id IS NOT NULL`)
          .all();
        const keys = new Set<number>();
        for (const r of rowsByAnilist) {
          const id = (r as { anilist_id: number | null }).anilist_id;
          if (typeof id === 'number' && id > 0) keys.add(id);
        }
        if (keys.size === 0) return;
        // `completed_episodes` is not a column: the app has always counted it
        // from the episode ledger, so the fold counts it the same way.
        const rowsSql = `SELECT id, source_id, anime_id, added_at,
                   last_position, last_duration, last_watched_at, last_episode_id,
                   last_episode_number, score, notes, favorite, started_at,
                   finished_at, known_episode_count, status, anilist_id
           FROM library`;
        const allRows = m.prepare(rowsSql).all() as Array<Record<string, unknown>>;
        const byKey = new Map<number, Array<Record<string, unknown>>>();
        for (const r of allRows) {
          const anilist = r.anilist_id;
          if (typeof anilist !== 'number' || anilist <= 0) continue;
          byKey.set(anilist, [...(byKey.get(anilist) ?? []), r]);
        }
        for (const key of keys) {
          const group = byKey.get(key) ?? [];
          if (group.length < 2) continue;
          group.sort((a, b) => Number(a.added_at) - Number(b.added_at) || Number(a.id) - Number(b.id));
          const keep = group[0];
          const keepId = Number(keep.id);
          const merged = {
            pos: 0,
            dur: 0,
            watched: 0,
            ep: null as string | null,
            epNum: null as number | null,
            score: null as number | null,
            notes: '' as string,
            fav: 0,
            started: null as number | null,
            finished: null as number | null,
            knownEpisodeCount: null as number | null,
            status: 'watching' as string
          };
          for (const g of group) {
            if (Number(g.last_position ?? 0) > 0) {
              merged.pos = Number(g.last_position);
              merged.dur = Number(g.last_duration ?? 0);
              merged.ep = (g.last_episode_id as string | null) ?? merged.ep;
              merged.epNum = (g.last_episode_number as number | null) ?? merged.epNum;
              merged.watched = Math.max(merged.watched, Number(g.last_watched_at ?? 0));
            }
            if (g.score !== null && g.score !== undefined) merged.score = Number(g.score);
            if (typeof g.notes === 'string' && (g.notes as string).trim() !== '') {
              merged.notes = String(g.notes);
            }
            if (Number(g.favorite ?? 0) === 1) merged.fav = 1;
            if (g.started_at !== null && g.started_at !== undefined) merged.started = Number(g.started_at);
            if (g.finished_at !== null && g.finished_at !== undefined) merged.finished = Number(g.finished_at);
            if (g.known_episode_count !== null && g.known_episode_count !== undefined) {
              merged.knownEpisodeCount = Number(g.known_episode_count);
            }
            // The newest row's list membership wins: it is what the user last
            // set, and the older row's shelves/tags are unioned below.
            if (typeof g.status === 'string') merged.status = String(g.status);
          }
          for (let i = 1; i < group.length; i++) {
            const g = group[i];
            m.prepare(`UPDATE source_map SET library_id = ? WHERE source_id = ? AND anime_id = ?`).run(...[keepId, String(g.source_id), String(g.anime_id)]);
            const gId = Number(g.id);
            const tags = m
              .prepare(`SELECT tag_id FROM library_tags WHERE library_id = ?`)
              .all(gId) as Array<{ tag_id: number }>;
            for (const t of tags) {
              m.prepare(`INSERT INTO library_tags (library_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING`).run(...[keepId, Number(t.tag_id)]);
            }
            const shelves = m
              .prepare(`SELECT bookshelf_id FROM library_bookshelves WHERE library_id = ?`)
              .all(gId) as Array<{ bookshelf_id: number }>;
            for (const b of shelves) {
              m.prepare(`INSERT INTO library_bookshelves (library_id, bookshelf_id) VALUES (?, ?)
                 ON CONFLICT DO NOTHING`).run(...[keepId, Number(b.bookshelf_id)]);
            }
          }
          m.prepare(`UPDATE library SET
               status = ?, last_position = ?, last_duration = ?,
               last_watched_at = ?, last_episode_id = ?, last_episode_number = ?,
               score = ?, notes = ?, favorite = ?, started_at = ?, finished_at = ?,
               known_episode_count = ?
             WHERE anilist_id = ?`).run(...[
              merged.status,
              merged.pos,
              merged.dur,
              merged.watched,
              merged.ep,
              merged.epNum,
              merged.score,
              merged.notes,
              merged.fav,
              merged.started,
              merged.finished,
              merged.knownEpisodeCount,
              key
            ]);
          for (let i = 1; i < group.length; i++) {
            // The dropped row gives up its identity first, so the UNIQUE index
            // on anilist_id cannot be violated mid-fold.
            m.prepare(`UPDATE library SET anilist_id = NULL WHERE id = ?`).run(Number(group[i].id));
            m.prepare(`DELETE FROM library WHERE id = ?`).run(Number(group[i].id));
          }
        }
      });
      foldDupes();
      // The per-source episode ledger is re-keyed onto the entry and the
      // episode number it already carried. Rows without a number (the app's
      // own "episode opened but unmeasured" rows and any title whose number
      // was never known) keep living in episode_progress behind the stated
      // legacy path — a title with no AniList identity is a fallback, not a
      // lie.
      m.exec(
        `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
           SELECT (SELECT sm.library_id FROM source_map sm
                   WHERE sm.source_id = e.source_id AND sm.anime_id = e.anime_id),
                  e.episode_number, e.position, e.duration, e.completed, e.updated_at
           FROM episode_progress e WHERE episode_number > 0;`
      );
      m.exec(
        `DELETE FROM title_progress
           WHERE library_id IS NULL OR library_id NOT IN (SELECT id FROM library);`
      );
    }
  },
  {
    version: 25,
    // the Library is ONE entry per anime, whichever source
    // added it. The identity model came in migration 24; what the runtime
    // before 0.5.5 made possible is a user's DB that already has TWO
    // entries for one title — an entry added from a source page never carried
    // one, so the same show added from a second source became a second entry.
    // This migration is the one-time answer to that, and it may only use what
    // the DB already states (migrations never ask a provider: migration 24's
    // rule, "the identity is reused, never re-matched, so migrating costs no
    // network"). Two rows are the same title here only when (a) they name the
    // same AniList title, or (b) one of them names one and the other's title
    // is EXACTLY that title once normalized (`shared/match.ts`'s identity rule
    // — the same exact-identity rule `shared/title-identity.ts` accepts on).
    // A row that names a DIFFERENT AniList title is a conflict and is left
    // alone: naming two titles one anime is a match, and the app makes matches
    // with evidence for the user to fold, never a migration. A group with no
    // identity at all is not folded either — those rows keep their own
    // identity, and every page says so about them (shared/library-identity.ts:
    // "no provider matched this title"), which is the report.
    //
    // The merge rule is migration 24's, unchanged: the EARLIEST added row
    // survives (ties by id, so the answer cannot depend on insertion order),
    // the others become aliases of it, each individual field takes the NEWER
    // row's value (score, notes, favourite, dates) or the FURTHEST progress,
    // and bookshelves and tags are unioned. Nothing is dropped: a dropped
    // row's episode ledger is re-pointed at the survivor under the same
    // furthest-watched, sticky-completed rule `saveTitleProgress` states.
    up: (m) => {
      // Which source row an entry’s last episode came from.
      // The entry is one title; the last watch may be on any of its source
      // rows, so the entry must name that row or a resume would ask a
      // different source for an id it never had. A row that already carries a
      // pointer and predates the record is told which row it was recorded
      // against — its own — which is a fact, not a guess.
      m.exec(`ALTER TABLE library ADD COLUMN last_source_id TEXT;`);
      m.exec(`ALTER TABLE library ADD COLUMN last_anime_id TEXT;`);
      m.exec(
        `UPDATE library SET
           last_source_id = COALESCE(last_source_id, source_id),
           last_anime_id = COALESCE(last_anime_id, anime_id)
         WHERE last_episode_id IS NOT NULL;`
      );
      const rowsSql = `SELECT id, source_id, anime_id, added_at, title, anilist_id,
                   status, last_position, last_duration, last_watched_at, last_episode_id,
                   last_episode_number, score, notes, favorite, started_at,
                   finished_at, known_episode_count, last_source_id, last_anime_id
           FROM library`;
      const allRows = m.prepare(rowsSql).all() as Array<Record<string, unknown>>;
      const keyOf = (t: unknown): string =>
        normalizeTitle(String(t ?? '')).replace(/\s+/g, ' ');
      // A normalized title that at least one row carries an identity for.
      const named = new Map<string, number>();
      for (const r of allRows) {
        const anilist = r.anilist_id;
        if (typeof anilist !== 'number' || anilist <= 0) continue;
        named.set(keyOf(r.title), Number(anilist));
      }
      const groups = new Map<string, Array<Record<string, unknown>>>();
      const claim = (r: Record<string, unknown>): string | null => {
        const key = keyOf(r.title);
        const anilist = r.anilist_id;
        const own =
          typeof anilist === 'number' && anilist > 0 ? Number(anilist) : null;
        // A title at least one row states an identity for: every row of that
        // EXACT title (shared/match.ts's identity rule — exact normalization,
        // never similarity) is that title, which is the case the runtime left
        // behind: the entry that named it, and the source page's row that
        // could not.
        if (named.has(key)) {
          // A row that names a DIFFERENT identity is a conflict, and folding
          // a conflict is a match — the app offers folds with the evidence
          // shown (migration 24’s rule: a user’s choice, never an import’s),
          // so this row keeps its own entry.
          if (own !== null && named.get(key) !== own) return `anilist:${own}`;
          return `title:${key}`;
        }
        if (own !== null) return `anilist:${own}`;
        // Nothing names this title: the row keeps its own identity, and every
        // page says it is unmatched (which is the report).
        return null;
      };
      for (const r of allRows) {
        const k = claim(r);
        if (k === null) continue;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      const fold = m.transaction(() => {
        for (const key of groups.keys()) {
          const group = groups.get(key) ?? [];
          if (group.length < 2) continue;
          group.sort(
            (a, b) =>
              Number(a.added_at) - Number(b.added_at) || Number(a.id) - Number(b.id)
          );
          const keepId = Number(group[0].id);
          // Migration 24’s stated merge, unchanged: each individual field takes
          // the NEWER row’s value (score, notes, favourite, dates, list
          // membership) and the progress takes the FURTHEST point watched — so
          // a source that reports a shorter position cannot rewind progress,
          // and nothing the user recorded is dropped by the fold.
          let mPos = 0;
          let mDur = 0;
          let mWatched = 0;
          let mEp: string | null = null;
          let mEpNum: number | null = null;
          let mScore: number | null = null;
          let mNotes = '';
          let mFav = 0;
          let mStarted: number | null = null;
          let mFinished: number | null = null;
          let mKnown: number | null = null;
          let mStatus = 'watching';
          let mLastSrc: string | null = null;
          let mLastAni: string | null = null;
          for (const g of group) {
            if (Number(g.last_position ?? 0) > 0) {
              mPos = Number(g.last_position);
              mDur = Number(g.last_duration ?? 0);
              mEp = (g.last_episode_id as string | null) ?? mEp;
              mEpNum = (g.last_episode_number as number | null) ?? mEpNum;
              mWatched = Math.max(mWatched, Number(g.last_watched_at ?? 0));
              // The row whose progress won is the row the resume replays from.
              mLastSrc =
                g.last_source_id === null || g.last_source_id === undefined
                  ? String(g.source_id)
                  : String(g.last_source_id);
              mLastAni =
                g.last_anime_id === null || g.last_anime_id === undefined
                  ? String(g.anime_id)
                  : String(g.last_anime_id);
            }
            if (g.score !== null && g.score !== undefined) mScore = Number(g.score);
            if (typeof g.notes === 'string' && (g.notes as string).trim() !== '') {
              mNotes = String(g.notes);
            }
            if (Number(g.favorite ?? 0) === 1) mFav = 1;
            if (g.started_at !== null && g.started_at !== undefined) mStarted = Number(g.started_at);
            if (g.finished_at !== null && g.finished_at !== undefined) mFinished = Number(g.finished_at);
            if (g.known_episode_count !== null && g.known_episode_count !== undefined) {
              mKnown = Number(g.known_episode_count);
            }
            if (typeof g.status === 'string') mStatus = String(g.status);
          }
          // Every row of the group becomes an ALIAS of the survivor — including
          // the survivor itself, so the entry keeps migration 24’s invariant
          // (an entry always has at least the row it was created from) even for
          // a row the old runtime had left without one. An alias that exists is
          // re-pointed; one that does not is written, with the row’s own words
          // and the verdict the user’s own add gave it.
          for (const g of group) {
            m.prepare(
              `INSERT INTO source_map (library_id, source_id, anime_id, title, cover, notes, verdict, confidence, mapping, at)
               VALUES (?, ?, ?, ?, ?, '', 'user', 1, 'number', ?)
               ON CONFLICT (source_id, anime_id) DO UPDATE SET library_id = ?`
            ).run(
              keepId,
              String(g.source_id),
              String(g.anime_id),
              String(g.title ?? ''),
              String(g.cover ?? ''),
              Number(g.added_at ?? 0),
              keepId
            );
          }
          for (let i = 1; i < group.length; i++) {
            const g = group[i];
            const gId = Number(g.id);
            for (const t of m.prepare(
              `SELECT tag_id FROM library_tags WHERE library_id = ?`
            ).all(gId) as Array<{ tag_id: number }>) {
              m.prepare(
                `INSERT INTO library_tags (library_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING`
              ).run(keepId, Number(t.tag_id));
            }
            for (const b of m.prepare(
              `SELECT bookshelf_id FROM library_bookshelves WHERE library_id = ?`
            ).all(gId) as Array<{ bookshelf_id: number }>) {
              m.prepare(
                `INSERT INTO library_bookshelves (library_id, bookshelf_id) VALUES (?, ?) ON CONFLICT DO NOTHING`
              ).run(keepId, Number(b.bookshelf_id));
            }
            // The dropped row's own episode ledger moves to the survivor under
            // the app's one ledger rule (furthest watched, completed sticky).
            for (const p of m.prepare(
              `SELECT episode_number, position, duration, completed, updated_at
               FROM title_progress WHERE library_id = ? AND episode_number > 0`
            ).all(gId) as Array<{
              episode_number: number;
              position: number;
              duration: number;
              completed: number;
              updated_at: number;
            }>) {
              m.prepare(
                `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (library_id, episode_number) DO UPDATE SET
                   position = MAX(excluded.position, title_progress.position),
                   duration = MAX(excluded.duration, title_progress.duration),
                   completed = MAX(excluded.completed, title_progress.completed),
                   updated_at = MAX(excluded.updated_at, title_progress.updated_at)`
              ).run(
                keepId,
                Number(p.episode_number),
                Number(p.position),
                Number(p.duration),
                Number(p.completed),
                Number(p.updated_at)
              );
            }
            // The dropped row gives up its identity first, so no rule that
            // counts titles can be read mid-fold.
            m.prepare(`UPDATE library SET anilist_id = NULL WHERE id = ?`).run(gId);
            m.prepare(`DELETE FROM library WHERE id = ?`).run(gId);
          }
          // The survivor carries the merged answer.
          m.prepare(
            `UPDATE library SET
               status = ?, last_position = ?, last_duration = ?,
               last_watched_at = ?, last_episode_id = ?, last_episode_number = ?,
               score = ?, notes = ?, favorite = ?, started_at = ?, finished_at = ?,
               known_episode_count = ?, last_source_id = ?, last_anime_id = ?
             WHERE id = ?`
          ).run(...[
            mStatus,
            mPos,
            mDur,
            mWatched,
            mEp,
            mEpNum,
            mScore,
            mNotes,
            mFav,
            mStarted,
            mFinished,
            mKnown,
            mLastSrc,
            mLastAni,
            keepId
          ]);
        }
      });
      fold();
      // The tables that name an entry by value (they carry no foreign key, so
      // SQLite's cascade cannot reach them): migration 24's cleanup rule — an
      // entry the Library no longer has leaves nothing behind.
      m.exec(
        `DELETE FROM title_progress
           WHERE library_id IS NULL OR library_id NOT IN (SELECT id FROM library);`
      );
    }
  },
  {
    version: 26,
    // "Remove from Continue watching" hides a card without
    // touching the entry. The mark is a time (epoch ms): a card shows while
    // the entry was watched after it (shared/continue-watching.ts), so
    // watching again brings it back with nothing to clear.
    up: (m) => {
      m.exec(`ALTER TABLE library ADD COLUMN cw_hidden_at INTEGER NOT NULL DEFAULT 0;`);
    }
  },
  {
    version: 27,
    // manga. Its own library and its own reading ledger - nothing is
    // shared with the anime `library`, so the two can never mix. Status values
    // are the five library values (manga labels: Reading, Plan to Read, ...).
    // Progress is per chapter, by page, so a chapter resumes where it stopped.
    up: (m) => {
      m.exec(`
        CREATE TABLE IF NOT EXISTS manga_library (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id TEXT NOT NULL,
          manga_id TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          cover TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'watching',
          anilist_id INTEGER,
          mal_id INTEGER,
          last_chapter_id TEXT,
          last_chapter_number REAL,
          last_chapter_label TEXT,
          last_page INTEGER NOT NULL DEFAULT 0,
          last_page_count INTEGER NOT NULL DEFAULT 0,
          last_read_at INTEGER NOT NULL DEFAULT 0,
          added_at INTEGER NOT NULL DEFAULT 0,
          score INTEGER,
          notes TEXT NOT NULL DEFAULT '',
          total_chapters INTEGER,
          cw_hidden_at INTEGER NOT NULL DEFAULT 0,
          UNIQUE(source_id, manga_id)
        );
        CREATE TABLE IF NOT EXISTS manga_progress (
          source_id TEXT NOT NULL,
          manga_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_number REAL,
          page INTEGER NOT NULL DEFAULT 0,
          page_count INTEGER NOT NULL DEFAULT 0,
          completed INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (source_id, manga_id, chapter_id)
        );
        CREATE INDEX IF NOT EXISTS manga_progress_title ON manga_progress (source_id, manga_id);
      `);
    }
  },
  {
    version: 28,
    // one library, two media. Manga entries live in `library` like
    // anime ones (media 'manga'), so shelves, tags, favourites, scores, notes,
    // Continue rows and views are the same for both. A manga entry's pointer
    // uses the anime fields: last_episode_* = the chapter, last_position /
    // last_duration = page / page count. The 0.6.0 `manga_library` rows move
    // here and the table is retired; `manga_progress` stays as the page ledger.
    up: (m) => {
      m.exec(`ALTER TABLE library ADD COLUMN media TEXT NOT NULL DEFAULT 'anime';`);
      m.exec(`CREATE INDEX IF NOT EXISTS idx_library_media ON library (media);`);
      const old = m.prepare('SELECT * FROM manga_library ORDER BY id').all() as Array<Record<string, unknown>>;
      const claimedBy = m.prepare('SELECT id FROM library WHERE anilist_id = ?');
      const pairOwner = m.prepare('SELECT library_id FROM source_map WHERE source_id = ? AND anime_id = ?');
      const insertEntry = m.prepare(
        `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, mal_id, anilist_id,
           last_episode_id, last_episode_number, last_position, last_duration, last_watched_at,
           last_source_id, last_anime_id, score, notes, known_episode_count, cw_hidden_at, media)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manga')`
      );
      const insertAlias = m.prepare(
        `INSERT OR IGNORE INTO source_map (library_id, source_id, anime_id, title, cover, verdict, confidence, at)
         VALUES (?, ?, ?, ?, ?, 'user', 1, ?)`
      );
      for (const r of old) {
        const src = String(r.source_id);
        const mid = String(r.manga_id);
        if (pairOwner.get(src, mid)) continue;
        const al = typeof r.anilist_id === 'number' && r.anilist_id > 0 ? r.anilist_id : null;
        // The same AniList title from two rows is one entry: the second row
        // becomes an alias of the first.
        const claimed = al !== null ? (claimedBy.get(al) as { id: number } | undefined) : undefined;
        if (claimed) {
          insertAlias.run(claimed.id, src, mid, String(r.title ?? ''), String(r.cover ?? ''), Number(r.added_at) || 0);
          continue;
        }
        const info = insertEntry.run(
          src,
          mid,
          String(r.title ?? ''),
          String(r.cover ?? ''),
          String(r.status ?? 'watching'),
          Number(r.added_at) || 0,
          r.mal_id ?? null,
          al,
          r.last_chapter_id ?? null,
          r.last_chapter_number ?? null,
          Number(r.last_page) || 0,
          Number(r.last_page_count) || 0,
          Number(r.last_read_at) || 0,
          r.last_chapter_id ? src : null,
          r.last_chapter_id ? mid : null,
          r.score ?? null,
          String(r.notes ?? ''),
          r.total_chapters ?? null,
          Number(r.cw_hidden_at) || 0
        );
        insertAlias.run(Number(info.lastInsertRowid), src, mid, String(r.title ?? ''), String(r.cover ?? ''), Number(r.added_at) || 0);
      }
      m.exec(`DROP TABLE manga_library;`);
      // Recent searches are kept per media (the Anime and Manga search pages
      // each show their own), so the key becomes (media, query).
      m.exec(`
        CREATE TABLE recent_searches_new (
          media TEXT NOT NULL DEFAULT 'anime',
          query TEXT NOT NULL,
          last_used_at INTEGER NOT NULL,
          use_count INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY (media, query)
        );
        INSERT INTO recent_searches_new (media, query, last_used_at, use_count)
          SELECT 'anime', query, last_used_at, use_count FROM recent_searches;
        DROP TABLE recent_searches;
        ALTER TABLE recent_searches_new RENAME TO recent_searches;
      `);
    }
  },
  {
    version: 29,
    // auto bookshelves. A placement remembers who made it ('user' by
    // hand, 'auto' by auto bookshelves) so turning auto off removes exactly
    // what it added; a shelf remembers whether auto created it (and nobody
    // has touched it since); a placement auto made and the user removed is a
    // skip, never re-added. AniList genres are cached per title.
    up: (m) => {
      m.exec(`
        ALTER TABLE library_bookshelves ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';
        ALTER TABLE bookshelves ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS auto_shelf_skips (
          library_id INTEGER NOT NULL,
          bookshelf_id INTEGER NOT NULL,
          PRIMARY KEY (library_id, bookshelf_id)
        );
        CREATE TABLE IF NOT EXISTS auto_shelf_declined (
          name TEXT PRIMARY KEY
        );
        CREATE TABLE IF NOT EXISTS anilist_genres (
          anilist_id INTEGER NOT NULL,
          media TEXT NOT NULL,
          genres TEXT NOT NULL,
          fetched_at INTEGER NOT NULL,
          PRIMARY KEY (anilist_id, media)
        );
      `);
    }
  },
  {
    version: 30,
    // the download queue. One row per episode/chapter asked for; it
    // survives a restart (a job that was downloading resumes from its
    // partial data). Finished jobs stay until "Clear finished".
    up: (m) => {
      m.exec(`
        CREATE TABLE IF NOT EXISTS download_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          media TEXT NOT NULL,
          state TEXT NOT NULL,
          title TEXT NOT NULL,
          anilist_id INTEGER,
          cover TEXT NOT NULL DEFAULT '',
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          episode_id TEXT NOT NULL,
          number REAL NOT NULL,
          audio TEXT,
          quality TEXT NOT NULL DEFAULT 'highest',
          folder TEXT NOT NULL,
          server_name TEXT NOT NULL DEFAULT '',
          bytes_done INTEGER NOT NULL DEFAULT 0,
          bytes_total INTEGER NOT NULL DEFAULT 0,
          error TEXT NOT NULL DEFAULT '',
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_download_jobs_state ON download_jobs (state, id);
      `);
    }
  },
  {
    version: 31,
    // automatic downloads: one rule per media + source + title (new
    // episodes, keep the next N unwatched, delete watched after a time).
    up: (m) => {
      m.exec(`
        CREATE TABLE IF NOT EXISTS download_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          media TEXT NOT NULL,
          anilist_id INTEGER,
          source_id TEXT NOT NULL,
          anime_id TEXT NOT NULL,
          title TEXT NOT NULL,
          cover TEXT NOT NULL DEFAULT '',
          audio TEXT,
          quality TEXT NOT NULL DEFAULT 'highest',
          folder TEXT,
          new_eps INTEGER NOT NULL DEFAULT 0,
          keep_ahead INTEGER NOT NULL DEFAULT 0,
          delete_after_days INTEGER,
          baseline REAL,
          checked_at INTEGER NOT NULL DEFAULT 0,
          last_error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          UNIQUE (media, source_id, anime_id)
        );
      `);
    }
  },
  {
    version: 32,
    // title matching searches more names and recognises a site's own season
    // naming: every title is looked up once more on its next visit (the rows
    // found before are kept)
    up: (m) => {
      m.exec(`UPDATE library SET title_resolved_at = NULL;`);
    }
  },
  {
    // The title-language option. A matched library entry can be
    // shown in any of AniList's title languages; the variants are fetched
    // once per entry (library:list asks for what is missing) and stored
    // here, so the choice is a display-time pick and never a second network
    // round per render. `title_variants_at` stamps "the variants were
    // fetched": NULL = never (or the fetch failed — retried on a later
    // render), a number = fetched at that time, even when AniList had no
    // variant to give (a title with no English is not re-asked every render).
    // Unmatched entries (anilist_id NULL) keep their own words: there is no
    // AniList title behind them to translate.
    version: 33,
    up: (d) => {
      d.exec(`ALTER TABLE library ADD COLUMN title_romaji TEXT;`);
      d.exec(`ALTER TABLE library ADD COLUMN title_english TEXT;`);
      d.exec(`ALTER TABLE library ADD COLUMN title_native TEXT;`);
      d.exec(`ALTER TABLE library ADD COLUMN title_variants_at INTEGER;`);
    }
  }
];

/** Latest schema version (the highest migration number). */
export const LATEST_DB_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function openDb(dataDirPath: string): Database.Database {
  if (db) return db;
  // startup guard: with SAKUGA_DATA_DIR set, refuse to open a database
  // outside it — a misrouted path would read or modify the user's real data.
  const override = process.env.SAKUGA_DATA_DIR;
  if (override) {
    const target = path.resolve(dataDirPath);
    const base = path.resolve(override);
    if (target !== base && !target.startsWith(base + path.sep)) {
      throw new Error(
        'refusing to open database ' + target + ': outside SAKUGA_DATA_DIR ' + base
      );
    }
  }
  fs.mkdirSync(dataDirPath, { recursive: true });
  const file = path.join(dataDirPath, 'sakuga.sqlite');
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  runMigrations(db, file);
  return db;
}

function userTables(d: Database.Database): number {
  const row = d
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    )
    .get() as { n: number };
  return row.n;
}

function runMigrations(d: Database.Database, file: string): void {
  const current = d.pragma('user_version', { simple: true }) as number;
  const pending = MIGRATIONS.filter((m) => m.version > current);
  if (pending.length === 0) return;
  // Existing non-empty database (tables already present, e.g. a pre-0.2
  // install): keep a pre-upgrade backup before touching anything. Fresh
  // files have no tables and nothing to back up.
  if (userTables(d) > 0) {
    const bak = `${file}.bak-v${current}`;
    try {
      fs.copyFileSync(file, bak);
      for (const sidecar of ['-wal', '-shm']) {
        const s = file + sidecar;
        if (fs.existsSync(s)) fs.copyFileSync(s, bak + sidecar);
      }
    } catch (e) {
      console.warn(`[sakuga] could not write pre-upgrade backup ${bak}:`, e);
    }
  }
  for (const m of pending) {
    const apply = d.transaction(() => {
      m.up(d);
      d.pragma(`user_version = ${m.version}`);
    });
    apply();
  }
}

export function getDb(): Database.Database {
  if (!db) throw new Error('Database is not open.');
  return db;
}

function d(): Database.Database {
  return getDb();
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

// ---- bookshelves ----

export function listBookshelves(media: LibraryMedia | null = null): BookshelfRow[] {
  // Shelves are shared by both media; the count is of the mode asking (null = all).
  return d()
    .prepare(
      `SELECT b.id, b.name,
         (SELECT COUNT(*) FROM library_bookshelves m JOIN library l ON l.id = m.library_id
           WHERE m.bookshelf_id = b.id AND (? IS NULL OR l.media = ?)) AS count
       FROM bookshelves b ORDER BY b.position, b.id`
    )
    .all(media, media) as BookshelfRow[];
}

export function createBookshelf(name: string): BookshelfRow {
  const n = name.trim();
  if (!n) throw new Error('Bookshelf name is empty.');
  const exists = d()
    .prepare('SELECT id, auto FROM bookshelves WHERE name = ?')
    .get(n) as { id: number; auto: number } | undefined;
  // making by hand a shelf auto bookshelves made makes it the user's
  if (exists && Number(exists.auto) === 1) {
    d().prepare('UPDATE bookshelves SET auto = 0 WHERE id = ?').run(exists.id);
    const c = d().prepare('SELECT COUNT(*) AS n FROM library_bookshelves WHERE bookshelf_id = ?').get(exists.id) as { n: number };
    return { id: Number(exists.id), name: n, count: Number(c.n) };
  }
  if (exists) throw new Error(`A bookshelf named "${n}" already exists.`);
  d().prepare('DELETE FROM auto_shelf_declined WHERE name = ?').run(n.toLowerCase());
  const pos = d()
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM bookshelves')
    .get() as { p: number };
  const info = d()
    .prepare('INSERT INTO bookshelves (name, position) VALUES (?, ?)')
    .run(n, pos.p);
  return { id: Number(info.lastInsertRowid), name: n, count: 0 };
}

export function renameBookshelf(id: number, name: string): void {
  const n = name.trim();
  if (!n) throw new Error('Bookshelf name is empty.');
  // a renamed shelf is the user's (auto off never deletes it)
  d().prepare('UPDATE bookshelves SET name = ?, auto = 0 WHERE id = ?').run(n, id);
}

/** Deleting a bookshelf never deletes anime — only the membership links. */
export function deleteBookshelf(id: number): void {
  // a shelf the user deleted is not made again by auto bookshelves
  const gone = d().prepare('SELECT name FROM bookshelves WHERE id = ?').get(id) as { name: string } | undefined;
  if (gone) d().prepare('INSERT OR IGNORE INTO auto_shelf_declined (name) VALUES (?)').run(gone.name.toLowerCase());
  d()
    .prepare('DELETE FROM auto_shelf_skips WHERE bookshelf_id = ?')
    .run(id);
  d()
    .prepare('DELETE FROM library_bookshelves WHERE bookshelf_id = ?')
    .run(id);
  d().prepare('DELETE FROM bookshelves WHERE id = ?').run(id);
}

/**
 * Replace the user-defined bookshelf order with the given id sequence
 *. ids must be exactly the set of existing bookshelf ids.
 */
export function reorderBookshelves(ids: number[]): void {
  const all = d()
    .prepare('SELECT id FROM bookshelves')
    .all() as { id: number }[];
  const known = new Set(all.map((x) => x.id));
  if (ids.length !== all.length || new Set(ids).size !== ids.length) {
    throw new Error('Invalid bookshelf order.');
  }
  for (const id of ids) {
    if (!known.has(id)) throw new Error(`Unknown bookshelf id: ${id}`);
  }
  const tx = d().transaction(() => {
    const upd = d().prepare('UPDATE bookshelves SET position = ? WHERE id = ?');
    ids.forEach((id, i) => upd.run(i, id));
  });
  tx();
}

// ---- library membership ----

const BOOKSHELF_IDS_SQL =
  '(SELECT GROUP_CONCAT(m2.bookshelf_id) FROM library_bookshelves m2 WHERE m2.library_id = library.id)';

// Anime: completed episodes on the entry's own row. Manga: the
// highest chapter read on any of the entry's rows (chapters are numbered, and
// a reader who skips ahead has read "up to" that chapter, as AniList counts).
const COMPLETED_COUNT_SQL =
  `(CASE WHEN library.media = 'manga' THEN COALESCE((SELECT MAX(p.chapter_number) FROM manga_progress p
      WHERE p.completed = 1 AND ((p.source_id = library.source_id AND p.manga_id = library.anime_id)
        OR EXISTS (SELECT 1 FROM source_map sm WHERE sm.library_id = library.id AND sm.source_id = p.source_id AND sm.anime_id = p.manga_id))), 0)
    ELSE (SELECT COUNT(*) FROM episode_progress e WHERE e.source_id = library.source_id AND e.anime_id = library.anime_id AND e.completed = 1) END)`;

function mapBookshelfIds(raw: string | null): number[] {
  if (!raw) return [];
  return raw.split(',').map((x) => Number(x));
}

interface LibraryRowDb {
  id: number;
  source_id: string;
  anime_id: string;
  title: string;
  cover: string;
  status: LibraryStatus;
  bookshelf_ids: string | null;
  known_episode_count: number | null;
  known_episode_checked_at: number | null;
  completed_episodes: number;
  last_episode_id: string | null;
  last_episode_number: number | null;
  last_source_id: string | null;
  last_anime_id: string | null;
  last_position: number;
  last_duration: number;
  last_watched_at: number;
  added_at: number;
  mal_id: number | null;
  score: number | null;
  notes: string;
  started_at: number | null;
  finished_at: number | null;
  favorite: number;
  tag_names: string | null;
  anilist_id: number | null;
  title_resolved_at: number | null;
  cw_hidden_at?: number;
  media: LibraryMedia;
  /** AniList title variants (migration 33), NULL until fetched. */
  title_romaji: string | null;
  title_english: string | null;
  title_native: string | null;
  title_variants_at: number | null;
}

/** Separator used by group_concat for tag names (record separator, not user text). */
const TAG_SEP = '\u001e';

/** Subquery: comma-free, tag_names for the current library row. */
const TAG_NAMES_SQL = `(SELECT group_concat(t.name, char(30)) FROM library_tags lt JOIN tags t ON t.id = lt.tag_id WHERE lt.library_id = library.id)`;

function toLibraryRow(r: LibraryRowDb): LibraryRow {
  return {
    ...r,
    favorite: r.favorite === 1,
    tags: r.tag_names
      ? r.tag_names.split(TAG_SEP).filter((t) => t !== '')
      : [],
    bookshelf_ids: mapBookshelfIds(r.bookshelf_ids)
  };
}

export function listLibrary(bookshelfId: number | null, media: LibraryMedia = 'anime'): LibraryRow[] {
  if (bookshelfId === null) {
    return (
      d()
        .prepare(
          `SELECT library.*, ${BOOKSHELF_IDS_SQL} AS bookshelf_ids, ${COMPLETED_COUNT_SQL} AS completed_episodes, ${TAG_NAMES_SQL} AS tag_names
           FROM library
           WHERE library.media = ?
           ORDER BY library.last_watched_at DESC, library.title COLLATE NOCASE`
        )
        .all(media) as LibraryRowDb[]
    ).map(toLibraryRow);
  }
  return (
    d()
      .prepare(
        `SELECT library.*, ${BOOKSHELF_IDS_SQL} AS bookshelf_ids, ${COMPLETED_COUNT_SQL} AS completed_episodes, ${TAG_NAMES_SQL} AS tag_names
         FROM library
         JOIN library_bookshelves m ON m.library_id = library.id
         WHERE m.bookshelf_id = ? AND library.media = ?
         ORDER BY library.title COLLATE NOCASE`
      )
      .all(bookshelfId, media) as LibraryRowDb[]
  ).map(toLibraryRow);
}

/**
 * The entry a source row belongs to (the Library is ONE
 * entry per anime, whichever source added it). A source row is its own entry
 * when it created one — tried first, so a row that IS the entry behaves
 * exactly as it did before. Otherwise the row is an ALIAS of another entry
 * (`source_map`, migration 24): that alias is an answer the user's own add
 * recorded, never a match guessed here, so a source page reached after the
 * entry already exists from another source means the ENTRY. Nothing is
 * invented: no alias and no row is `null` — the app says so.
 */
function entryIdForSourceRowOn(dbh: Database.Database, sourceId: string, animeId: string): number | null {
  const own = dbh
    .prepare('SELECT id FROM library l WHERE l.source_id = ? AND l.anime_id = ?')
    .get(sourceId, animeId) as { id: number } | undefined;
  if (own) return Number(own.id);
  const alias = dbh
    .prepare('SELECT library_id FROM source_map sm WHERE sm.source_id = ? AND sm.anime_id = ?')
    .get(sourceId, animeId) as { library_id: number } | undefined;
  return alias ? Number(alias.library_id) : null;
}

function entryIdForSourceRow(sourceId: string, animeId: string): number | null {
  return entryIdForSourceRowOn(d(), sourceId, animeId);
}

/** Every source row one entry carries, plus the pair the caller named — used
 * by the entry's removal, which drops the progress of all of them. */
function sourceRowsOfEntry(entryId: number, sourceId: string, animeId: string): Array<string> {
  const rows = d()
    .prepare('SELECT source_id, anime_id FROM source_map WHERE library_id = ?')
    .all(entryId) as Array<{ source_id: string; anime_id: string }>;
  const out = [sourceId, animeId];
  for (const r of rows) {
    out.push(String(r.source_id));
    out.push(String(r.anime_id));
  }
  return out;
}

export function getLibraryEntry(
  sourceId: string,
  animeId: string
): LibraryRow | null {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return null;
  const row = d()
    .prepare(
      `SELECT library.*, ${BOOKSHELF_IDS_SQL} AS bookshelf_ids, ${COMPLETED_COUNT_SQL} AS completed_episodes, ${TAG_NAMES_SQL} AS tag_names
       FROM library WHERE id = ?`
    )
    .get(entryId) as LibraryRowDb | undefined;
  return row ? toLibraryRow(row) : null;
}

export interface LibraryAddResult {
  /** The entry the Library now holds for this title. */
  libraryId: number;
  /** The title was already in the Library — nothing new was added. This is
   *   what a second source's "add" means, and what the app says back. */
  alreadyInLibrary: boolean;
  /** The entry was reached through ANOTHER source's row (a join, not a new
   *   row). False when this source's row is the entry itself. */
  joinedExisting: boolean;
  /** The AniList identity the entry carries (null = nothing matched, which
 * the entry states rather than guessing — 's no-invented-match rule). */
  anilistId: number | null;
}

/**
 * Add a title to the Library, on its AniList identity.
 *
 * One entry per anime, whichever source added it: `anilistId` is what the
 * resolver answered for this source row (null when nothing matched honestly —
 * an unhonest match is refused, not guessed, and the entry keeps the source
 * row as its own identity). The title is already in the Library when the entry
 * this AniList id names exists, or when this source row already is an alias of
 * an entry; either way the entry is reused, the row is recorded as an alias of
 * it, and the result says so. That is the reported bug's whole shape: Dr.
 * Stone added from animeheaven and then from anikoto used to make two rows and
 * now makes one entry that carries both rows — so a source going down cannot
 * take an entry with it.
 */
export function addLibraryEntry(
  sourceId: string,
  animeId: string,
  title: string,
  cover: string,
  status?: LibraryStatus,
  malId?: number | null,
  anilistId: number | null = null,
  knownEpisodeCount: number | null = null,
  knownEpisodeCheckedAt: number | null = null,
  media: LibraryMedia = 'anime'
): LibraryAddResult {
  const st = status ?? 'watching';
  if (!LIBRARY_STATUSES.includes(st)) throw new Error(`Invalid status: ${st}`);
  const id = Number(anilistId ?? 0);
  if (id < 0) throw new Error('AniList id cannot be negative.');
  // Asked both ways, because either half alone misses: the entry this AniList
  // id names, and the entry this source row is already an alias of.
  const byTitle = id > 0 ? entryByAnilist(id) : null;
  if (byTitle) {
    attachAlias(byTitle.id, sourceId, animeId, title, cover, 'user', 1);
    learnWhatTheAddKnows(byTitle.id, malId, id);
    return {
      libraryId: byTitle.id,
      alreadyInLibrary: true,
      joinedExisting:
        byTitle.source_id !== sourceId || byTitle.anime_id !== animeId,
      anilistId: id
    };
  }
  const owner = aliasOwner(sourceId, animeId);
  if (owner) {
    const entry = d()
      .prepare('SELECT anilist_id FROM library WHERE id = ?')
      .get(owner.libraryId) as { anilist_id: number | null } | undefined;
    attachAlias(owner.libraryId, sourceId, animeId, title, cover, 'user', 1);
    learnWhatTheAddKnows(owner.libraryId, malId, id > 0 ? id : null);
    return {
      libraryId: owner.libraryId,
      alreadyInLibrary: true,
      joinedExisting: true,
      anilistId:
        entry && typeof entry.anilist_id === 'number' && entry.anilist_id > 0
          ? entry.anilist_id
          : null
    };
  }
  const now = Date.now();
  d()
    .prepare(
      `INSERT INTO library (source_id, anime_id, title, cover, status, added_at, mal_id,
         known_episode_count, known_episode_checked_at, anilist_id, media)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      sourceId,
      animeId,
      title,
      cover,
      st,
      now,
      malId ?? null,
      knownEpisodeCount,
      knownEpisodeCheckedAt,
      id > 0 ? id : null,
      media
    );
  const row = d()
    .prepare('SELECT id FROM library l WHERE source_id = ? AND anime_id = ?')
    .get(sourceId, animeId) as { id: number };
  // The row the entry was added from is its own source row, so it is recorded
  // as an alias of the entry — the invariant an entry always has at least the
  // row it was created from. The user picked it from that source's results,
  // which is why the verdict is 'user'.
  attachAlias(row.id, sourceId, animeId, title, cover, 'user', 1);
  return {
    libraryId: row.id,
    alreadyInLibrary: false,
    joinedExisting: false,
    anilistId: id > 0 ? id : null
  };
}

/**
 * An add that found the title already there: no second row, but what the add
 * newly learned is kept — a match the entry does not have yet, and an identity
 * only when the entry has none and NO other entry claims that title (two
 * entries for one AniList title is what the app's fold-with-evidence path is
 * for, not what an import decides). What is NOT taken from another source is
 * the entry's words: `shared/library-identity.ts` states an entry's title is
 * its own row's words, and a source's words belong to the source that wrote
 * them (shown by the alias, never as the title).
 */
function learnWhatTheAddKnows(entryId: number, malId: number | null | undefined, anilistId: number | null | undefined): void {
  const id = Number(anilistId ?? 0);
  if (id > 0) {
    const current = d()
      .prepare('SELECT anilist_id FROM library WHERE id = ?')
      .get(entryId) as { anilist_id: number | null } | undefined;
    const hasOne =
      current !== undefined &&
      typeof current.anilist_id === 'number' &&
      current.anilist_id > 0;
    if (!hasOne) {
      // Two entries claiming one AniList title is the fold-with-evidence case
      // the app shows the user (migration 24's rule: folding is a user's
      // choice, never an import's), so a claimed title is not taken here.
      const claimed = d()
        .prepare('SELECT id FROM library l WHERE l.anilist_id = ? AND l.id != ?')
        .get(id, entryId);
      if (!claimed) {
        d().prepare('UPDATE library SET anilist_id = ? WHERE id = ?').run(id, entryId);
      }
    }
  }
  const mal = Number(malId ?? 0);
  if (mal > 0) {
    // The newest answer wins: "a later corrected match updates the id" is the
    // app's own rule — an add that names a different MyAnimeList
    // title is the entry's user saying the earlier answer was wrong.
    d().prepare('UPDATE library SET mal_id = ? WHERE id = ?').run(mal, entryId);
  }
}

/**
 * The old name, kept for the source page's add: it is the same act,
 * and now reports what happened so the page can say "already in your Library"
 * instead of making a second row.
 */
export function addLibrary(
  sourceId: string,
  animeId: string,
  title: string,
  cover: string,
  status?: LibraryStatus,
  malId?: number | null,
  anilistId: number | null = null,
  knownEpisodeCount: number | null = null,
  knownEpisodeCheckedAt: number | null = null,
  media: LibraryMedia = 'anime'
): LibraryAddResult {
  return addLibraryEntry(
    sourceId,
    animeId,
    title,
    cover,
    status,
    malId,
    anilistId,
    knownEpisodeCount,
    knownEpisodeCheckedAt,
    media
  );
}

export function removeLibrary(sourceId: string, animeId: string): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return;
  // The entry, not one source's copy: the one-entry-per-title rule. The row the caller named
  // is one of the entry's aliases, so the entry is what "remove from library"
  // means from any source's page.
  const rows = sourceRowsOfEntry(entryId, sourceId, animeId);
  d()
    .prepare('DELETE FROM library_bookshelves WHERE library_id = ?')
    .run(entryId);
  d().prepare('DELETE FROM auto_shelf_skips WHERE library_id = ?').run(entryId);
  d()
    .prepare('DELETE FROM library_tags WHERE library_id = ?')
    .run(entryId);
  d().prepare('DELETE FROM library WHERE id = ?').run(entryId);
  // The per-source ledgers of every source row this entry carried.
  const pairs: string[] = [];
  for (let i = 0; i + 1 < rows.length; i += 2) {
    pairs.push(`(source_id = ? AND anime_id = ?)`);
  }
  if (pairs.length > 0) {
    d().prepare(`DELETE FROM episode_progress WHERE ${pairs.join(' OR ')}`).run(...rows);
    // a manga entry's page ledger, the same way.
    d()
      .prepare(`DELETE FROM manga_progress WHERE ${pairs.join(' OR ').replace(/anime_id/g, 'manga_id')}`)
      .run(...rows);
  }
  // The entry's own record: its aliases and the title-keyed ledger it carried
  // go with it (the same cleanup migration 24 states for a fold — an entry the
  // Library no longer has must not leave rows that point at it).
  d().prepare('DELETE FROM source_map WHERE library_id = ?').run(entryId);
  d().prepare('DELETE FROM title_progress WHERE library_id = ?').run(entryId);
  // Prune tags that are no longer attached to anything.
  d()
    .prepare('DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM library_tags)')
    .run();
}

// ---- library depth fields + tags ----

/** Update the editable per-title fields; only provided keys are written. */
export function updateLibraryFields(
  sourceId: string,
  animeId: string,
  patch: {
    score?: number | null;
    notes?: string;
    startedAt?: number | null;
    finishedAt?: number | null;
    favorite?: boolean;
  }
): void {
  const sets: string[] = [];
  const args: unknown[] = [];
  const s = patch.score;
  if (s !== undefined) {
    if (s !== null && (!Number.isInteger(s) || s < 1 || s > 10)) {
      throw new Error('Score must be null or an integer from 1 to 10.');
    }
    sets.push('score = ?');
    args.push(s);
  }
  const n = patch.notes;
  if (n !== undefined) {
    if (typeof n !== 'string') {
      throw new Error('Notes must be a string.');
    }
    sets.push('notes = ?');
    args.push(n.slice(0, 4000));
  }
  const ts = (v: number | null): number | null => {
    if (v === null) return null;
    if (!Number.isFinite(v) || v <= 0) {
      throw new Error('Date must be null or a positive epoch value.');
    }
    return Math.floor(v);
  };
  const sa = patch.startedAt;
  if (sa !== undefined) {
    sets.push('started_at = ?');
    args.push(ts(sa));
  }
  const fa = patch.finishedAt;
  if (fa !== undefined) {
    sets.push('finished_at = ?');
    args.push(ts(fa));
  }
  const fav = patch.favorite;
  if (fav !== undefined) {
    if (typeof fav !== 'boolean') {
      throw new Error('Favorite must be a boolean.');
    }
    sets.push('favorite = ?');
    args.push(fav ? 1 : 0);
  }
  if (sets.length === 0) return;
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) throw new Error('Anime is not in the library.');
  const info = d()
    .prepare(`UPDATE library SET ${sets.join(', ')} WHERE id = ?`)
    .run(...args, entryId);
  if (info.changes === 0) throw new Error('Anime is not in the library.');
}

/** Normalize a tag name: trim, collapse whitespace, max 40 chars. */
export function normalizeTagName(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (t === '') throw new Error('Tag name must not be empty.');
  return t;
}

/** All distinct tag names, alphabetical (case-insensitive). */
export function listTags(): string[] {
  const rows = d()
    .prepare('SELECT name FROM tags ORDER BY name COLLATE NOCASE')
    .all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function libraryRowId(sourceId: string, animeId: string): number {
  const id = entryIdForSourceRow(sourceId, animeId);
  if (id === null) throw new Error('Anime is not in the library.');
  return id;
}

/** Attach a tag to an entry, creating the tag if new. Returns the stored name. */
export function addLibraryTag(
  sourceId: string,
  animeId: string,
  rawName: string
): string {
  const name = normalizeTagName(rawName);
  const libId = libraryRowId(sourceId, animeId);
  let stored = name;
  const tx = d().transaction(() => {
    d().prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(name);
    const tag = d()
      .prepare('SELECT id, name FROM tags WHERE name = ? COLLATE NOCASE')
      .get(name) as { id: number; name: string };
    stored = tag.name;
    d()
      .prepare('INSERT OR IGNORE INTO library_tags (library_id, tag_id) VALUES (?, ?)')
      .run(libId, tag.id);
  });
  tx();
  return stored;
}

/** Detach a tag from an entry; drop the tag entirely if nothing else uses it. */
export function removeLibraryTag(
  sourceId: string,
  animeId: string,
  rawName: string
): void {
  const name = normalizeTagName(rawName);
  const libId = libraryRowId(sourceId, animeId);
  const tag = d()
    .prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE')
    .get(name) as { id: number } | undefined;
  if (!tag) return;
  d()
    .prepare('DELETE FROM library_tags WHERE library_id = ? AND tag_id = ?')
    .run(libId, tag.id);
  const uses = (
    d()
      .prepare('SELECT COUNT(*) AS n FROM library_tags WHERE tag_id = ?')
      .get(tag.id) as { n: number }
  ).n;
  if (uses === 0) d().prepare('DELETE FROM tags WHERE id = ?').run(tag.id);
}

// ---- MAL export matching ----
// mal_map rows cascade-delete with their library row (FK ON DELETE CASCADE).

/**
 * One candidate from a match run, stored as JSON in mal_map.candidates.
 * `malId` is the id in the candidate's OWN space (see MalMapRow.id_space); the
 * AniList id is carried separately so a chosen AniList-only candidate can be
 * confirmed without a second search.
 */
export interface MalCandidate {
  malId: number;
  title: string;
  episodes: number | null;
  anilistId: number | null;
}

interface MalMapRowDb {
  library_id: number;
  mal_id: number;
  anilist_id: number | null;
  id_space: string;
  title: string;
  episodes: number | null;
  confirmed: number;
  verdict: string;
  candidates: string | null;
}

export interface MalMapRow {
  library_id: number;
  /**
   * The MyAnimeList id when id_space is 'mal'. When id_space is 'anilist' there
   * is no MyAnimeList id and this column holds the AniList id instead — the
   * column is never NULL, which is what every older consumer expects.
   */
  mal_id: number;
  /** The AniList id when the provider gave one, in either space. */
  anilist_id: number | null;
  /** Which provider `mal_id` names. See the v23 migration comment. */
  id_space: 'mal' | 'anilist';
  title: string;
  episodes: number | null;
  confirmed: boolean;
  /** 'uncertain' = needs a decision in the review screen. */
  verdict: 'matched' | 'uncertain';
  /** Top candidates from the match run (up to 5). */
  candidates: MalCandidate[];
}

export interface MalMapUpsertOpts {
  confirmed?: boolean;
  verdict?: 'matched' | 'uncertain';
  candidates?: MalCandidate[];
  /** The AniList id for this entry, when the provider gave one. */
  anilistId?: number | null;
  /**
   * Which provider `malId` names (default 'mal'). When it is 'anilist', the
   * caller passes the AniList id as `malId` and `anilist_id` is set from it.
   */
  idSpace?: 'mal' | 'anilist';
}

/** Store/replace the MAL candidate for one library entry. */
export function upsertMalMap(
  libraryId: number,
  malId: number,
  title: string,
  episodes: number | null,
  opts: MalMapUpsertOpts = {}
): void {
  if (!Number.isInteger(malId) || malId <= 0)
    throw new Error('Invalid MAL id');
  const idSpace = opts.idSpace === 'anilist' ? 'anilist' : 'mal';
  // An 'anilist'-space row has no MyAnimeList id, so both columns hold the
  // AniList id; a 'mal'-space row keeps whatever AniList id came with it.
  const anilistId =
    idSpace === 'anilist' ? malId : opts.anilistId ?? null;
  // a match that names an AniList title also says what the ENTRY is.
  // If another entry already claims that title, this one stays unmatched — the
  // library screen offers to fold them, and folding is a user's choice, never
  // an import's.
  if (anilistId !== null && anilistId > 0) {
    const claimed = d()
      .prepare('SELECT id FROM library l WHERE anilist_id = ? AND id != ?')
      .get(anilistId, libraryId);
    if (!claimed) {
      d().prepare('UPDATE library SET anilist_id = ? WHERE id = ?').run(anilistId, libraryId);
    }
  }
  d()
    .prepare(
      `INSERT INTO mal_map (library_id, mal_id, anilist_id, id_space, title, episodes, confirmed, verdict, candidates)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (library_id) DO UPDATE SET
         mal_id = excluded.mal_id,
         anilist_id = COALESCE(excluded.anilist_id, mal_map.anilist_id),
         id_space = excluded.id_space,
         title = excluded.title,
         episodes = COALESCE(excluded.episodes, mal_map.episodes),
         confirmed = MAX(mal_map.confirmed, excluded.confirmed),
         verdict = excluded.verdict,
         candidates = COALESCE(excluded.candidates, mal_map.candidates)`
    )
    .run(
      libraryId,
      malId,
      anilistId,
      idSpace,
      title,
      episodes,
      opts.confirmed ? 1 : 0,
      opts.verdict ?? 'matched',
      opts.candidates ? JSON.stringify(opts.candidates) : null
    );
}

export function removeMalMap(libraryId: number): void {
  d().prepare('DELETE FROM mal_map WHERE library_id = ?').run(libraryId);
}

function parseCandidates(json: string | null): MalCandidate[] {
  if (!json) return [];
  try {
    const arr: unknown = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return (arr as Record<string, unknown>[])
      .filter(
        (c) =>
          !!c &&
          Number.isInteger(c.malId) &&
          typeof c.title === 'string'
      )
      .map((c) => ({
        malId: c.malId as number,
        title: c.title as string,
        episodes: typeof c.episodes === 'number' ? (c.episodes as number) : null,
        // Rows written before v23 have no anilistId; null means "not known".
        anilistId:
          typeof c.anilistId === 'number' ? (c.anilistId as number) : null
      }));
  } catch {
    return [];
  }
}

export function listMalMap(): MalMapRow[] {
  return (
    d()
      .prepare('SELECT * FROM mal_map ORDER BY mal_id')
      .all() as MalMapRowDb[]
  ).map((r) => ({
    library_id: r.library_id,
    mal_id: r.mal_id,
    anilist_id:
      typeof r.anilist_id === 'number' && r.anilist_id > 0
        ? r.anilist_id
        : null,
    id_space: r.id_space === 'anilist' ? 'anilist' : 'mal',
    title: r.title,
    episodes: r.episodes,
    confirmed: r.confirmed !== 0,
    verdict: r.verdict === 'uncertain' ? 'uncertain' : 'matched',
    candidates: parseCandidates(r.candidates)
  }));
}

// ---- MAL review skips ----
// Skipped entries are not exported. Unmatched entries have no mal_map row,
// so skips live in their own table. Rows cascade with the library row.

export function skipMalEntry(libraryId: number): void {
  d()
    .prepare('INSERT OR IGNORE INTO mal_skip (library_id) VALUES (?)')
    .run(libraryId);
}

export function unskipMalEntry(libraryId: number): void {
  d().prepare('DELETE FROM mal_skip WHERE library_id = ?').run(libraryId);
}

export function listMalSkip(): number[] {
  return (
    d()
      .prepare('SELECT library_id FROM mal_skip ORDER BY library_id')
      .all() as { library_id: number }[]
  ).map((r) => r.library_id);
}

/** Apply the automatic-date patch for an event. No-op for
 *  titles that are not in the library or when the patch is empty. */
function applyAutoDates(
  sourceId: string,
  animeId: string,
  event: { type: 'playback'; now: number } | { type: 'status'; status: LibraryStatus; now: number }
): void {
  const row = d()
    .prepare(
      'SELECT started_at, finished_at FROM library WHERE id = ?'
    )
    .get(entryIdForSourceRow(sourceId, animeId)) as
    | { started_at: number | null; finished_at: number | null }
    | undefined;
  if (!row) return;
  const patch = autoDatePatch(
    { startedAt: row.started_at, finishedAt: row.finished_at },
    event
  );
  if (!patch) return;
  if (patch.startedAt !== undefined) {
    d()
      .prepare(
        'UPDATE library SET started_at = ? WHERE id = ?'
      )
      .run(patch.startedAt, entryIdForSourceRow(sourceId, animeId));
  }
  if (patch.finishedAt !== undefined) {
    d()
      .prepare(
        'UPDATE library SET finished_at = ? WHERE id = ?'
      )
      .run(patch.finishedAt, entryIdForSourceRow(sourceId, animeId));
  }
}

export function setLibraryStatus(
  sourceId: string,
  animeId: string,
  status: LibraryStatus
): void {
  if (!LIBRARY_STATUSES.includes(status)) {
    throw new Error(`Invalid status: ${status}`);
  }
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) throw new Error('Anime is not in the library.');
  const info = d()
    .prepare(
      'UPDATE library SET status = ? WHERE id = ?'
    )
    .run(status, entryId);
  if (info.changes === 0) throw new Error('Anime is not in the library.');
  // Automatic dates: completion sets finished_at if empty.
  applyAutoDates(sourceId, animeId, { type: 'status', status, now: Date.now() / 1000 });
}

/**
 * hide an entry from Continue watching (or show it again).
 * Only the mark changes; status, progress and everything else stay.
 */
export function setContinueHidden(sourceId: string, animeId: string, hidden: boolean): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) throw new Error('Anime is not in the library.');
  d()
    .prepare('UPDATE library SET cw_hidden_at = ? WHERE id = ?')
    .run(hidden ? Date.now() : 0, entryId);
}

/** Replace the full bookshelf membership of a library entry. */
export function setBookshelves(
  sourceId: string,
  animeId: string,
  bookshelfIds: number[]
): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) throw new Error('Anime is not in the library.');
  const valid = new Set(listBookshelves().map((b) => b.id));
  const ids = [...new Set(bookshelfIds.filter((x) => Number.isInteger(x)))];
  for (const id of ids) {
    if (!valid.has(id)) throw new Error(`Unknown bookshelf id: ${id}`);
  }
  // a change by hand, not a replace. A shelf added here is the
  // user's placement; a shelf kept keeps who made it; an auto placement the
  // user took away is remembered so auto bookshelves never puts it back.
  const tx = d().transaction(() => {
    const before = d()
      .prepare('SELECT bookshelf_id, origin FROM library_bookshelves WHERE library_id = ?')
      .all(entryId) as Array<{ bookshelf_id: number; origin: string }>;
    const want = new Set(ids);
    const had = new Map(before.map((b) => [Number(b.bookshelf_id), b.origin] as const));
    for (const [bid, origin] of had) {
      if (want.has(bid)) continue;
      d().prepare('DELETE FROM library_bookshelves WHERE library_id = ? AND bookshelf_id = ?').run(entryId, bid);
      if (origin === 'auto') {
        d().prepare('INSERT OR IGNORE INTO auto_shelf_skips (library_id, bookshelf_id) VALUES (?, ?)').run(entryId, bid);
      }
    }
    const ins = d().prepare(
      "INSERT INTO library_bookshelves (library_id, bookshelf_id, origin) VALUES (?, ?, 'user')"
    );
    for (const id of ids) {
      if (had.has(id)) continue;
      ins.run(entryId, id);
      d().prepare('DELETE FROM auto_shelf_skips WHERE library_id = ? AND bookshelf_id = ?').run(entryId, id);
    }
  });
  tx();
}

// ---- auto bookshelves ----

export interface AutoShelfEntry {
  libraryId: number;
  anilistId: number;
}

/** Library entries of one media with an AniList id (what auto can place). */
export function autoShelfCandidates(media: LibraryMedia): AutoShelfEntry[] {
  return (
    d()
      .prepare('SELECT id, anilist_id FROM library WHERE media = ? AND anilist_id IS NOT NULL AND anilist_id > 0')
      .all(media) as Array<{ id: number; anilist_id: number }>
  ).map((r) => ({ libraryId: Number(r.id), anilistId: Number(r.anilist_id) }));
}

/** Cached AniList genres for these titles (missing ids are absent). */
export function cachedGenres(media: LibraryMedia, anilistIds: number[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const sel = d().prepare('SELECT genres FROM anilist_genres WHERE anilist_id = ? AND media = ?');
  for (const id of anilistIds) {
    const r = sel.get(id, media) as { genres: string } | undefined;
    if (!r) continue;
    try {
      const g = JSON.parse(r.genres) as unknown;
      if (Array.isArray(g)) out.set(id, g.map((x) => String(x)).filter((x) => x !== ''));
    } catch {
      /* a bad row is fetched again */
    }
  }
  return out;
}

export function cacheGenres(media: LibraryMedia, rows: Map<number, string[]>): void {
  const up = d().prepare(
    `INSERT INTO anilist_genres (anilist_id, media, genres, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(anilist_id, media) DO UPDATE SET genres = excluded.genres, fetched_at = excluded.fetched_at`
  );
  const now = Date.now();
  d().transaction(() => {
    for (const [id, g] of rows) up.run(id, media, JSON.stringify(g), now);
  })();
}

/**
 * Place entries on their genre shelves. A shelf whose name is the genre
 * (ignoring case) is used — the user's own included (merge); otherwise one is
 * created and marked auto. A placement that exists stays as it is (a user
 * placement stays the user's); a skipped one is not made. Returns the number
 * of placements added and shelves created.
 */
export function applyAutoShelves(
  placements: Array<{ libraryId: number; genres: string[] }>
): { added: number; created: number } {
  let added = 0;
  let created = 0;
  const find = d().prepare('SELECT id FROM bookshelves WHERE lower(name) = lower(?) ORDER BY id LIMIT 1');
  const make = d().prepare('INSERT INTO bookshelves (name, position, auto) VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM bookshelves), 1)');
  const skipped = d().prepare('SELECT 1 FROM auto_shelf_skips WHERE library_id = ? AND bookshelf_id = ?');
  const place = d().prepare(
    "INSERT INTO library_bookshelves (library_id, bookshelf_id, origin) VALUES (?, ?, 'auto') ON CONFLICT(library_id, bookshelf_id) DO NOTHING"
  );
  const exists = d().prepare('SELECT 1 FROM library WHERE id = ?');
  const declined = d().prepare('SELECT 1 FROM auto_shelf_declined WHERE name = ?');
  d().transaction(() => {
    const shelfOf = new Map<string, number>();
    for (const p of placements) {
      if (!exists.get(p.libraryId)) continue;
      for (const raw of p.genres) {
        const name = String(raw).trim();
        if (name === '') continue;
        const key = name.toLowerCase();
        let id = shelfOf.get(key);
        if (id === undefined) {
          const row = find.get(name) as { id: number } | undefined;
          if (row) id = Number(row.id);
          else if (declined.get(key)) continue; // the user deleted this shelf
          else {
            id = Number(make.run(name).lastInsertRowid);
            created++;
          }
          shelfOf.set(key, id);
        }
        if (skipped.get(p.libraryId, id)) continue;
        added += place.run(p.libraryId, id).changes;
      }
    }
  })();
  return { added, created };
}

/**
 * Undo auto bookshelves for one media: remove every auto placement of that
 * media's entries, then delete each auto-created shelf that is empty in both
 * media. Shelves the user made, renamed or put anything in by hand stay, with
 * exactly the user's placements. The media's skips are cleared.
 */
export function undoAutoShelves(media: LibraryMedia): { removed: number; deleted: number } {
  let removed = 0;
  let deleted = 0;
  d().transaction(() => {
    removed = d()
      .prepare(
        "DELETE FROM library_bookshelves WHERE origin = 'auto' AND library_id IN (SELECT id FROM library WHERE media = ?)"
      )
      .run(media).changes;
    deleted = d()
      .prepare(
        'DELETE FROM bookshelves WHERE auto = 1 AND id NOT IN (SELECT bookshelf_id FROM library_bookshelves)'
      )
      .run().changes;
    d()
      .prepare('DELETE FROM auto_shelf_skips WHERE library_id IN (SELECT id FROM library WHERE media = ?)')
      .run(media);
    d().prepare('DELETE FROM auto_shelf_declined').run();
  })();
  return { removed, deleted };
}

/** Update the "last watched" pointer on a library row (no-op if absent). */
export function setLastEpisode(
  sourceId: string,
  animeId: string,
  episodeId: string,
  episodeNumber: number | null,
  position: number,
  duration: number
): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return;
  d()
    .prepare(
      `UPDATE library
       SET last_episode_id = ?, last_episode_number = ?, last_position = ?,
           last_duration = ?, last_watched_at = ?,
           last_source_id = ?, last_anime_id = ?
       WHERE id = ?`
    )
    .run(
      episodeId,
      episodeNumber,
      position,
      duration,
      Date.now(),
      sourceId,
      animeId,
      entryId
    );
}

// ---- per-episode progress ----

export function getProgress(sourceId: string, animeId: string): ProgressMap {
  const rows = d()
    .prepare(
      'SELECT episode_id, position, duration, completed, episode_number FROM episode_progress WHERE source_id = ? AND anime_id = ?'
    )
    .all(sourceId, animeId) as Array<{
    episode_id: string;
    position: number;
    duration: number;
    completed: number;
    episode_number: number | null;
  }>;
  const out: ProgressMap = {};
  for (const r of rows) {
    out[r.episode_id] = {
      position: r.position,
      duration: r.duration,
      completed: r.completed === 1,
      episode_number: r.episode_number
    };
  }
  return out;
}

/**
 * Upsert progress for one episode and refresh the library's last-watched
 * pointer. `completed` is sticky: once completed, later partial saves cannot
 * downgrade it.
 */
export function saveProgress(
  sourceId: string,
  animeId: string,
  episodeId: string,
  position: number,
  duration: number,
  completed: boolean,
  episodeNumber: number | null = null
): void {
  const dbh = d();
  const prev = dbh
    .prepare(
      'SELECT completed FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
    )
    .get(sourceId, animeId, episodeId) as { completed: number } | undefined;
  dbh
    .prepare(
      `INSERT INTO episode_progress
        (source_id, anime_id, episode_id, position, duration, completed, episode_number, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_id, anime_id, episode_id)
       DO UPDATE SET
         position = excluded.position,
         duration = CASE WHEN excluded.duration > 0
                         THEN excluded.duration
                         ELSE episode_progress.duration END,
         completed = MAX(episode_progress.completed, excluded.completed),
         episode_number = COALESCE(excluded.episode_number, episode_progress.episode_number),
         updated_at = excluded.updated_at`
    )
    .run(
      sourceId,
      animeId,
      episodeId,
      position,
      duration,
      completed ? 1 : 0,
      episodeNumber,
      Date.now()
    );
  setLastEpisode(sourceId, animeId, episodeId, episodeNumber, position, duration);
  // the same position is recorded for the TITLE, keyed by the
  // 1-based number the app showed, so a position measured on one source is
  // honoured when the same title is played through another. Only a row
  // something matched has a title to be keyed by; an unmatched row keeps only
  // its per-source ledger, and the UI says the row is unmatched.
  if (episodeNumber !== null && Number(episodeNumber) > 0) {
    // The row may be the entry itself or one of its aliases — both belong to
    // the same title, so either one records the position for it.
    const own = getLibraryEntry(sourceId, animeId);
    const alias = own ? null : aliasOwner(sourceId, animeId);
    const entryId = own
      ? own.id
      : Number((alias && alias.libraryId) || 0);
    if (entryId > 0 && entryHasTitle(entryId)) {
      saveTitleProgress(
        entryId,
        Number(episodeNumber),
        position,
        duration,
        completed
      );
    }
  }
  // Automatic dates: first playback sets started_at if empty.
  applyAutoDates(sourceId, animeId, { type: 'playback', now: Date.now() / 1000 });
  if (completed && !prev?.completed) {
    const after = dbh
      .prepare(
        'SELECT duration FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
      )
      .get(sourceId, animeId, episodeId) as { duration: number };
    recordWatchEvent(
      dbh,
      sourceId,
      animeId,
      episodeNumber,
      'playback',
      Date.now(),
      toSeconds(after.duration)
    );
  }
}

/**
 * Manually toggle the watched flag for a single episode.
 * watched=true upserts a row with completed=1 (keeping any stored
 * position/duration) and moves the library last-watched pointer to it.
 * watched=false clears the flag; a row with no other state is deleted
 * entirely so it never shows as "opened".
 */
export function setEpisodeWatched(
  sourceId: string,
  animeId: string,
  episodeId: string,
  watched: boolean,
  episodeNumber: number | null = null
): void {
  const dbh = d();
  if (watched) {
    const prev = dbh
      .prepare(
        'SELECT completed FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
      )
      .get(sourceId, animeId, episodeId) as { completed: number } | undefined;
    dbh
      .prepare(
        `INSERT INTO episode_progress
          (source_id, anime_id, episode_id, position, duration, completed, episode_number, updated_at)
         VALUES (?, ?, ?, 0, 0, 1, ?, ?)
         ON CONFLICT (source_id, anime_id, episode_id)
         DO UPDATE SET
           completed = 1,
           episode_number = COALESCE(excluded.episode_number, episode_progress.episode_number),
           updated_at = excluded.updated_at`
      )
      .run(sourceId, animeId, episodeId, episodeNumber, Date.now());
    const r = dbh
      .prepare(
        'SELECT position, duration FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
      )
      .get(sourceId, animeId, episodeId) as {
      position: number;
      duration: number;
    };
    setLastEpisode(
      sourceId,
      animeId,
      episodeId,
      episodeNumber,
      r.position,
      r.duration
    );
    if (!prev?.completed) {
      recordWatchEvent(
        dbh,
        sourceId,
        animeId,
        episodeNumber,
        'manual',
        Date.now(),
        toSeconds(r.duration)
      );
    }
  } else {
    const r = dbh
      .prepare(
        'SELECT position, duration FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
      )
      .get(sourceId, animeId, episodeId) as
      | { position: number; duration: number }
      | undefined;
    if (!r) return;
    if (r.position === 0 && r.duration === 0) {
      dbh
        .prepare(
          'DELETE FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
        )
        .run(sourceId, animeId, episodeId);
    } else {
      dbh
        .prepare(
          'UPDATE episode_progress SET completed = 0 WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
        )
        .run(sourceId, animeId, episodeId);
    }
  }
}

/**
 * Mark a prefix of episodes (this episode and every earlier one) as
 * watched, keeping any stored position/duration. The library last-watched
 * pointer moves to the last episode in the list.
 */
export function markUpToWatched(
  sourceId: string,
  animeId: string,
  episodeIds: string[],
  episodeNumbers: (number | null)[]
): void {
  const dbh = d();
  const upsert = dbh.prepare(
    `INSERT INTO episode_progress
      (source_id, anime_id, episode_id, position, duration, completed, episode_number, updated_at)
     VALUES (?, ?, ?, 0, 0, 1, ?, ?)
     ON CONFLICT (source_id, anime_id, episode_id)
     DO UPDATE SET
       completed = 1,
       episode_number = COALESCE(excluded.episode_number, episode_progress.episode_number),
       updated_at = excluded.updated_at`
  );
  const prevSel = dbh.prepare(
    'SELECT completed, duration FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
  );
  const tx = dbh.transaction((ids: string[], nums: (number | null)[]) => {
    for (let i = 0; i < ids.length; i++) {
      const prev = prevSel.get(sourceId, animeId, ids[i]) as
        | { completed: number; duration: number }
        | undefined;
      upsert.run(sourceId, animeId, ids[i], nums[i] ?? null, Date.now());
      if (!prev?.completed) {
        recordWatchEvent(
          dbh,
          sourceId,
          animeId,
          nums[i] ?? null,
          'manual',
          Date.now(),
          toSeconds(prev?.duration ?? 0)
        );
      }
    }
  });
  tx(episodeIds, episodeNumbers);
  const lastId = episodeIds[episodeIds.length - 1];
  const r = dbh
    .prepare(
      'SELECT position, duration FROM episode_progress WHERE source_id = ? AND anime_id = ? AND episode_id = ?'
    )
    .get(sourceId, animeId, lastId) as { position: number; duration: number };
  setLastEpisode(
    sourceId,
    animeId,
    lastId,
    episodeNumbers[episodeIds.length - 1] ?? null,
    r.position,
    r.duration
  );
}

// ---- watch history ----

/** Duration in whole seconds for the event; null when unknown. */
function toSeconds(duration: number): number | null {
  return typeof duration === 'number' && Number.isFinite(duration) && duration > 0
    ? Math.round(duration)
    : null;
}

/**
 * Store one watch-history row for a library entry. The caller
 * performs the became-watched transition check; this only stores the row
 * (skipped when the entry is no longer in the library).
 */
function recordWatchEvent(
  dbh: Database.Database,
  sourceId: string,
  animeId: string,
  episode: number | null,
  origin: 'playback' | 'manual',
  at: number,
  durationSeconds: number | null
): void {
  const id = entryIdForSourceRowOn(dbh, sourceId, animeId);
  if (id === null) return;
  dbh
    .prepare(
      'INSERT INTO watch_events (library_id, episode, origin, at, duration_seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    )
    .run(id, episode ?? null, origin, at, durationSeconds);
}

export interface WatchEventRow {
  id: number;
  sourceId: string;
  animeId: string;
  title: string;
  cover: string;
  episode: number | null;
  origin: 'playback' | 'manual';
  at: number;
  durationSeconds: number | null;
}

/**
 * Newest-first watch-history events with their library row joined, for the
 * Library History tab. Paginate with the id of the last row
 * already shown (`beforeId`).
 */
export function listWatchEvents(
  limit: number,
  beforeId?: number,
  origin?: 'playback' | 'manual',
  media: LibraryMedia = 'anime'
): WatchEventRow[] {
  const lim = Math.max(1, Math.min(500, Math.round(limit) || 50));
  const where = 'WHERE l.media = ? AND e.id < ?' + (origin ? ' AND e.origin = ?' : '');
  const params: (number | string)[] = [
    media,
    beforeId ?? Number.MAX_SAFE_INTEGER
  ];
  if (origin) params.push(origin);
  const rows = d()
    .prepare(
      `SELECT e.id, l.source_id, l.anime_id, l.title, l.cover,
              e.episode, e.origin, e.at, e.duration_seconds
       FROM watch_events e
       JOIN library l ON l.id = e.library_id
       ${where}
       ORDER BY e.id DESC
       LIMIT ?`
    )
    .all(...params, lim) as Array<{
    id: number;
    source_id: string;
    anime_id: string;
    title: string;
    cover: string;
    episode: number | null;
    origin: 'playback' | 'manual';
    at: number;
    duration_seconds: number | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    sourceId: r.source_id,
    animeId: r.anime_id,
    title: r.title,
    cover: r.cover,
    episode: r.episode,
    origin: r.origin,
    at: r.at,
    durationSeconds: r.duration_seconds
  }));
}

/** Delete every watch-history event (never touches progress or library rows). */
export function clearWatchEvents(media: LibraryMedia | null = null): number {
  if (media === null) return d().prepare('DELETE FROM watch_events').run().changes;
  return d()
    .prepare('DELETE FROM watch_events WHERE library_id IN (SELECT id FROM library WHERE media = ?)')
    .run(media).changes;
}

/** a chapter read to its end (or marked read) on a manga entry. */
export function recordReadEvent(libraryId: number, chapter: number | null, origin: 'playback' | 'manual'): void {
  d()
    .prepare('INSERT INTO watch_events (library_id, episode, origin, at, duration_seconds) VALUES (?, ?, ?, ?, NULL) ON CONFLICT DO NOTHING')
    .run(libraryId, chapter, origin, Date.now());
}

export function clearProgress(sourceId: string, animeId: string): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return;
  // The entry, not one source’s copy: clearing what is watched is a statement
  // about the title, and the library keeps one record per title (its source rows are
  // aliases of it).
  const rows = sourceRowsOfEntry(entryId, sourceId, animeId);
  const pairs: string[] = [];
  for (let i = 0; i + 1 < rows.length; i += 2) {
    pairs.push(`(source_id = ? AND anime_id = ?)`);
  }
  if (pairs.length > 0) {
    d().prepare(`DELETE FROM episode_progress WHERE ${pairs.join(' OR ')}`).run(...rows);
  }
  d().prepare('DELETE FROM title_progress WHERE library_id = ?').run(entryId);
  d()
    .prepare(
      'UPDATE library SET last_episode_id = NULL, last_episode_number = NULL, last_position = 0, last_duration = 0, last_source_id = NULL, last_anime_id = NULL WHERE id = ?'
    )
    .run(entryId);
}

/**
 * Store the last-known episode count for a library entry.
 * `count` is null when the count could not be determined; the check time is
 * recorded either way so the entry is not re-checked before the interval.
 */
export function setKnownEpisodeCount(
  sourceId: string,
  animeId: string,
  count: number | null,
  checkedAt: number
): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return;
  d()
    .prepare(
      'UPDATE library SET known_episode_count = ?, known_episode_checked_at = ? WHERE id = ?'
    )
    .run(count, checkedAt, entryId);
}

/**
 * Library entries (status watching) whose known episode count is stale:
 * never checked, or checked more than `minIntervalMs` ago. Returns up to
 * `limit` rows, never-checked first, then oldest check first.
 */
export function listStaleWatching(
  limit: number,
  minIntervalMs: number
): Array<{ source_id: string; anime_id: string }> {
  const cutoff = Date.now() - minIntervalMs;
  return d()
    .prepare(
      `SELECT source_id, anime_id FROM library
       WHERE status = 'watching' AND media = 'anime' AND source_id != 'anilist'
         AND (known_episode_checked_at IS NULL OR known_episode_checked_at <= ?)
       ORDER BY
         CASE WHEN known_episode_checked_at IS NULL THEN 0 ELSE 1 END,
         known_episode_checked_at ASC
       LIMIT ?`
    )
    .all(cutoff, limit) as Array<{ source_id: string; anime_id: string }>;
}

/**
 * Library entries due for a new-episode check: never checked,
 * or checked more than `minIntervalMs` ago. Never-checked first, then
 * oldest check first, up to `limit` rows. Shares the known-episode-count
 * staleness ledger with listStaleWatching so the notification cycle never
 * double-checks an entry that was just refreshed.
 */
export function listNotifyCandidates(
  limit: number,
  minIntervalMs: number,
  onlyWatching: boolean,
  onlyFavorites: boolean
): Array<{
  source_id: string;
  anime_id: string;
  title: string;
  last_notified_episode: number | null;
}> {
  const cutoff = Date.now() - minIntervalMs;
  const statusClause = onlyWatching ? "status = 'watching'" : '1 = 1';
  const favClause = onlyFavorites ? 'favorite = 1' : '1 = 1';
  return d()
    .prepare(
      `SELECT source_id, anime_id, title, last_notified_episode FROM library
       WHERE media = 'anime' AND source_id != 'anilist' AND ${statusClause} AND ${favClause}
         AND (known_episode_checked_at IS NULL OR known_episode_checked_at <= ?)
       ORDER BY
         CASE WHEN known_episode_checked_at IS NULL THEN 0 ELSE 1 END,
         known_episode_checked_at ASC
       LIMIT ?`
    )
    .all(cutoff, limit) as Array<{
    source_id: string;
    anime_id: string;
    title: string;
    last_notified_episode: number | null;
  }>;
}

/** Record the last-notified episode for a library entry. */
export function setLastNotifiedEpisode(
  sourceId: string,
  animeId: string,
  ep: number | null
): void {
  const entryId = entryIdForSourceRow(sourceId, animeId);
  if (entryId === null) return;
  d()
    .prepare(
      'UPDATE library SET last_notified_episode = ? WHERE id = ?'
    )
    .run(ep, entryId);
}

// ---- recent searches ----

export interface RecentSearch {
  query: string;
  lastUsedAt: number;
  useCount: number;
}

/** Record a search (idempotent per query: bumps recency + use count). */
export function recordRecentSearch(query: string, media: LibraryMedia = 'anime'): void {
  const q = query.trim();
  if (q === '') throw new Error('Empty search query.');
  d()
    .prepare(
      `INSERT INTO recent_searches (media, query, last_used_at, use_count)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(media, query) DO UPDATE SET
         last_used_at = excluded.last_used_at,
         use_count = use_count + 1`
    )
    .run(media, q, Date.now());
}

/** Last `limit` distinct searches, most recent first. */
export function listRecentSearches(limit = 10, media: LibraryMedia = 'anime'): RecentSearch[] {
  const n = Number.isInteger(limit) && limit > 0 ? limit : 10;
  const rows = d()
    .prepare(
      `SELECT query, last_used_at, use_count FROM recent_searches
       WHERE media = ?
       ORDER BY last_used_at DESC, query ASC
       LIMIT ?`
    )
    .all(media, n) as Array<{
    query: string;
    last_used_at: number;
    use_count: number;
  }>;
  return rows.map((r) => ({
    query: r.query,
    lastUsedAt: r.last_used_at,
    useCount: r.use_count
  }));
}

export function removeRecentSearch(query: string, media: LibraryMedia = 'anime'): void {
  d()
    .prepare('DELETE FROM recent_searches WHERE media = ? AND query = ?')
    .run(media, query.trim());
}

export function clearRecentSearches(media: LibraryMedia = 'anime'): void {
  d().prepare('DELETE FROM recent_searches WHERE media = ?').run(media);
}

/** Last server that played successfully on a source, or null. */
export function getLastGoodServer(sourceId: string): string | null {
  const row = d()
    .prepare('SELECT server_id FROM source_server_pref WHERE source_id = ?')
    .get(sourceId) as { server_id: string } | undefined;
  return row ? row.server_id : null;
}

/** Remember the last-good server for a source. */
export function setLastGoodServer(sourceId: string, serverId: string): void {
  d()
    .prepare(
      `INSERT INTO source_server_pref (source_id, server_id, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET
         server_id = excluded.server_id,
         updated_at = excluded.updated_at`
    )
    .run(sourceId, serverId, Date.now());
}

/** Opening-skip range for an anime, or null. */
export function getAnimeOpening(
  sourceId: string,
  animeId: string
): { start: number; end: number } | null {
  const row = d()
    .prepare(
      'SELECT start, end FROM anime_opening WHERE source_id = ? AND anime_id = ?'
    )
    .get(sourceId, animeId) as { start: number; end: number } | undefined;
  return row ? { start: row.start, end: row.end } : null;
}

/** Store (or replace) the opening-skip range for an anime. */
export function setAnimeOpening(
  sourceId: string,
  animeId: string,
  start: number,
  end: number
): void {
  d()
    .prepare(
      `INSERT INTO anime_opening (source_id, anime_id, start, end, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(source_id, anime_id) DO UPDATE SET
         start = excluded.start,
         end = excluded.end,
         updated_at = excluded.updated_at`
    )
    .run(sourceId, animeId, start, end, Date.now());
}

/** Remove the opening-skip range for an anime. */
export function clearAnimeOpening(sourceId: string, animeId: string): void {
  d()
    .prepare('DELETE FROM anime_opening WHERE source_id = ? AND anime_id = ?')
    .run(sourceId, animeId);
}

/** Per-server protection choice: 'standard' | 'strict', or null. */
export function getServerProtection(serverKey: string): string | null {
  const row = d()
    .prepare('SELECT level FROM server_protection WHERE server_key = ?')
    .get(serverKey) as { level: string } | undefined;
  return row ? row.level : null;
}

/** Store the per-server protection choice. */
export function setServerProtection(serverKey: string, level: string): void {
  d()
    .prepare(
      `INSERT INTO server_protection (server_key, level, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         level = excluded.level,
         updated_at = excluded.updated_at`
    )
    .run(serverKey, level, Date.now());
}

/** Per-server REMOTE protection choice: 'sandboxed' | 'off'. */
export function getServerProtectionRemote(serverKey: string): string | null {
  const row = d()
    .prepare('SELECT level FROM server_protection_remote WHERE server_key = ?')
    .get(serverKey) as { level: string } | undefined;
  return row ? row.level : null;
}

/** Store the per-server REMOTE protection choice. */
export function setServerProtectionRemote(
  serverKey: string,
  level: string
): void {
  d()
    .prepare(
      `INSERT INTO server_protection_remote (server_key, level, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         level = excluded.level,
         updated_at = excluded.updated_at`
    )
    .run(serverKey, level, Date.now());
}

/** All remembered REMOTE protection choices. */
export function listServerProtectionRemote(): Array<{
  serverKey: string;
  level: string;
  updatedAt: number;
}> {
  const rows = d()
    .prepare(
      'SELECT server_key, level, updated_at FROM server_protection_remote ORDER BY updated_at DESC, server_key ASC'
    )
    .all() as Array<{
    server_key: string;
    level: string;
    updated_at: number;
  }>;
  return rows.map((r) => ({
    serverKey: r.server_key,
    level: r.level,
    updatedAt: r.updated_at
  }));
}

/** Remember a resolver failure for a server. */
export function recordResolverFailure(
  serverKey: string,
  failedAt: number,
  reason: string
): void {
  d()
    .prepare(
      `INSERT INTO resolver_failures (server_key, failed_at, reason)
       VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         failed_at = excluded.failed_at,
         reason = excluded.reason`
    )
    .run(serverKey, failedAt, reason);
}

/** The remembered resolver failure for a server, or null. */
export function getResolverFailure(
  serverKey: string
): { serverKey: string; failedAt: number; reason: string } | null {
  const row = d()
    .prepare('SELECT server_key, failed_at, reason FROM resolver_failures WHERE server_key = ?')
    .get(serverKey) as
    | { server_key: string; failed_at: number; reason: string }
    | undefined;
  return row
    ? { serverKey: row.server_key, failedAt: row.failed_at, reason: row.reason }
    : null;
}

/** Clear the remembered resolver failure for a server (UI "Try again"). */
export function clearResolverFailure(serverKey: string): void {
  d().prepare('DELETE FROM resolver_failures WHERE server_key = ?').run(serverKey);
}

/** All remembered resolver failures (Settings list; caller filters TTL). */
export function listResolverFailures(): Array<{
  serverKey: string;
  failedAt: number;
  reason: string;
}> {
  const rows = d()
    .prepare('SELECT server_key, failed_at, reason FROM resolver_failures ORDER BY failed_at DESC')
    .all() as Array<{ server_key: string; failed_at: number; reason: string }>;
  return rows.map((r) => ({
    serverKey: r.server_key,
    failedAt: r.failed_at,
    reason: r.reason
  }));
}

/**
 * Per-server ad-free override. true = force the resolver,
 * false = force the iframe; deleting the row restores the global setting.
 */
export function setResolverOverride(
  serverKey: string,
  adFree: boolean
): void {
  d()
    .prepare(
      `INSERT INTO resolver_overrides (server_key, ad_free, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(server_key) DO UPDATE SET
         ad_free = excluded.ad_free,
         updated_at = excluded.updated_at`
    )
    .run(serverKey, adFree ? 1 : 0, Date.now());
}

/** Delete the override (back to the global embedResolver setting). */
export function clearResolverOverride(serverKey: string): void {
  d().prepare('DELETE FROM resolver_overrides WHERE server_key = ?').run(serverKey);
}

/** The override for a server: true = force ad-free, false = force iframe, null = none. */
export function getResolverOverride(serverKey: string): boolean | null {
  const row = d()
    .prepare('SELECT ad_free FROM resolver_overrides WHERE server_key = ?')
    .get(serverKey) as { ad_free: number } | undefined;
  return row ? row.ad_free === 1 : null;
}

// ---------------------------------------------------------------------------
// the AniList-first surface (migration 24's tables)
//
// The library entry IS an AniList title. A source row (source_id, anime_id) is
// an ALIAS of it — this table is the only record of "the same show from two
// sources", the app never guesses that from titles. Episode progress lives
// under the entry by the 1-based episode number the app showed, which is why
// continuing on a different source works; a title nothing matched keeps its own
// source row as its identity and shows up as "unmatched".
// ---------------------------------------------------------------------------

export interface AliasRow {
  libraryId: number;
  sourceId: string;
  animeId: string;
  /** how the source names the row, as recorded when it was seen */
  title: string;
  cover: string;
  /** what the resolver noticed about the row (count-mismatch, merged-parts) */
  notes: string[];
  /** auto = the resolver picked it; user = the user chose it; ambiguous = the
  resolver could not choose and left the row there without a user's yes. */
  verdict: 'auto' | 'user' | 'ambiguous';
  /** resolver confidence (1 for a row the user chose). */
  confidence: number;
  /** how this source row maps onto title rows: by its own number, or by order.
  'position' only exists where the source numbers its rows wrong — see the
  resolver's mapping rule. */
  mapping: 'number' | 'position';
  at: number;
}

export interface TitleProgressInfo {
  position: number;
  duration: number;
  completed: boolean;
  updatedAt: number;
}

/** Read one entry by its AniList title. */
function entryByAnilist(anilistId: number): LibraryRow | null {
  const row = d()
    .prepare(
      `SELECT library.*, ${BOOKSHELF_IDS_SQL} AS bookshelf_ids, ${COMPLETED_COUNT_SQL} AS completed_episodes, ${TAG_NAMES_SQL} AS tag_names
       FROM library WHERE anilist_id = ?`
    )
    .get(anilistId) as LibraryRowDb | undefined;
  return row ? toLibraryRow(row) : null;
}

/** The resolver's words about a row, read back as data (never a throw). */
function parseAliasNotes(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((v) => (typeof v === 'string' ? v : ''))
      .filter((v) => v !== '');
  } catch {
    return [];
  }
}

/** Every alias of one entry, newest first. The row that started the entry is
one of them, so the list is never empty for an entry that exists. */
export function listAliases(libraryId: number): AliasRow[] {
  const rows = d()
    .prepare(
      `SELECT library_id, source_id, anime_id, title, cover, notes, verdict, confidence, mapping, at
       FROM source_map WHERE library_id = ? ORDER BY at DESC`
    )
    .all(libraryId) as Array<{
    library_id: number;
    source_id: string;
    anime_id: string;
    title: string;
    cover: string;
    notes: string;
    verdict: string;
    confidence: number;
    mapping: string;
    at: number;
  }>;
  return rows.map((r) => toAlias(r));
}

/** The entry an alias belongs to, if any. */
export function aliasOwner(sourceId: string, animeId: string): AliasRow | null {
  const row = d()
    .prepare(
      `SELECT library_id, source_id, anime_id, title, cover, notes, verdict, confidence, mapping, at
       FROM source_map WHERE source_id = ? AND anime_id = ?`
    )
    .get(sourceId, animeId) as {
    library_id: number;
    source_id: string;
    anime_id: string;
    title: string;
    cover: string;
    notes: string;
    verdict: string;
    confidence: number;
    mapping: string;
    at: number;
  } | undefined;
  return row ? toAlias(row) : null;
}

function toAlias(r: {
  library_id: number;
  source_id: string;
  anime_id: string;
  title?: string | null;
  cover?: string | null;
  notes?: string | null;
  verdict: string;
  confidence: number;
  mapping: string;
  at: number;
}): AliasRow {
  const verdict =
    r.verdict === 'auto' || r.verdict === 'ambiguous' ? r.verdict : 'user';
  return {
    libraryId: Number(r.library_id),
    sourceId: r.source_id,
    animeId: r.anime_id,
    title: typeof r.title === 'string' ? r.title : '',
    cover: typeof r.cover === 'string' ? r.cover : '',
    notes: parseAliasNotes(r.notes),
    verdict,
    confidence: Number(r.confidence),
    mapping: r.mapping === 'position' ? 'position' : 'number',
    at: Number(r.at)
  };
}

/**
 * Attach a source row to an entry. A row already under another entry moves
 * (one source row cannot sit under two entries), which is what the user's "add
 * this one here" choice means; returns true when the row was new.
 */
export function attachAlias(
  libraryId: number,
  sourceId: string,
  animeId: string,
  /** how the source names the row ('' when the caller never saw it) */
  title = '',
  cover = '',
  verdict: 'auto' | 'user' | 'ambiguous' = 'auto',
  confidence = 0,
  mapping: 'number' | 'position' = 'number',
  notes: string[] = []
): boolean {
  const owner = aliasOwner(sourceId, animeId);
  if (owner && owner.libraryId === libraryId) {
    d()
      .prepare(
        `UPDATE source_map SET verdict = CASE WHEN :verdict = 'user' THEN 'user'
                                              ELSE :verdict END,
           confidence = MAX(:confidence, confidence)
         WHERE library_id = :libraryId AND source_id = :sourceId AND anime_id = :animeId`
      )
      .run({
        verdict,
        confidence,
        title,
        notesJson: notes.length > 0 ? JSON.stringify(notes) : '',
        libraryId,
        sourceId,
        animeId
      });
    return false;
  }
  if (owner) {
    d()
      .prepare('DELETE FROM source_map WHERE source_id = ? AND anime_id = ?')
      .run(sourceId, animeId);
  }
  d()
    .prepare(
      `INSERT INTO source_map (library_id, source_id, anime_id, title, cover, notes, verdict, confidence, mapping, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      libraryId,
      sourceId,
      animeId,
      title,
      cover,
      notes.length > 0 ? JSON.stringify(notes) : '',
      verdict,
      confidence,
      mapping,
      Date.now()
    );
  return true;
}

/** Stop offering a source row for an entry. */
export function detachAlias(libraryId: number, sourceId: string, animeId: string): boolean {
  const held = d()
    .prepare('SELECT library_id FROM source_map WHERE library_id = ? AND source_id = ? AND anime_id = ?')
    .get(libraryId, sourceId, animeId);
  if (!held) return false;
  d().prepare('DELETE FROM source_map WHERE library_id = ? AND source_id = ? AND anime_id = ?')
    .run(libraryId, sourceId, animeId);
  return true;
}

/** The library entry for one AniList title, or null when nothing matches it. */
export function libraryRowByAnilist(anilistId: number): LibraryRow | null {
  if (!(anilistId > 0)) return null;
  return entryByAnilist(anilistId);
}

/** Mark that the resolver answered for this entry (the rows are in source_map). */
export function markTitleResolved(libraryId: number): void {
  d().prepare(`UPDATE library SET title_resolved_at = ? WHERE id = ?`)
    .run(Date.now(), libraryId);
}

/** When the resolver last answered for this entry, or null. */
export function titleResolvedAt(libraryId: number): number | null {
  const row = d()
    .prepare('SELECT title_resolved_at FROM library l WHERE id = ?')
    .get(libraryId) as { title_resolved_at: number | null } | undefined;
  return row ? (row.title_resolved_at as number | null) : null;
}

/**
 * Matched entries of one medium whose AniList title variants were never
 * fetched (migration 33 backfill): the ids the title-language option still
 * needs. Unmatched entries are absent — there is no AniList title behind
 * them to translate.
 */
export function libraryVariantCandidates(
  media: LibraryMedia
): Array<{ libraryId: number; anilistId: number }> {
  return d()
    .prepare(
      `SELECT id AS libraryId, anilist_id AS anilistId
       FROM library
       WHERE media = ? AND anilist_id IS NOT NULL AND title_variants_at IS NULL`
    )
    .all(media) as Array<{ libraryId: number; anilistId: number }>;
}

/**
 * Store the AniList title variants for one entry (migration 33). `variants`
 * null stamps "asked, nothing there" (the id is gone or adult-hidden) so the
 * entry is not re-asked on every render; the stored words keep showing.
 */
export function storeTitleVariants(
  libraryId: number,
  variants: {
    romaji: string | null;
    english: string | null;
    native: string | null;
  } | null
): void {
  d()
    .prepare(
      `UPDATE library
       SET title_romaji = ?, title_english = ?, title_native = ?, title_variants_at = ?
       WHERE id = ?`
    )
    .run(
      variants?.romaji ?? null,
      variants?.english ?? null,
      variants?.native ?? null,
      Date.now(),
      libraryId
    );
}

/** Entries with no AniList identity — the honest "unmatched" list. */
export function unmatchedLibraryRows(): LibraryRow[] {
  const rows = d()
    .prepare(
      `SELECT library.*, ${BOOKSHELF_IDS_SQL} AS bookshelf_ids, ${COMPLETED_COUNT_SQL} AS completed_episodes, ${TAG_NAMES_SQL} AS tag_names
       FROM library WHERE anilist_id IS NULL AND media = 'anime'`
    )
    .all() as LibraryRowDb[];
  return rows.map(toLibraryRow);
}

/**
 * The entry for one AniList title, created when missing. `anilistId` may be
 * null (nothing matched): the entry then keeps its own source row as its
 * identity and nothing here invents an AniList id. A source row already under
 * another entry joins that entry — the app never adds the same anime twice,
 * which is the reported bug's fix.
 */
export function addLibraryForTitle(
  anilistId: number | null,
  sourceId: string,
  animeId: string,
  title: string,
  cover: string,
  status: LibraryStatus,
  malId: number | null = null,
  knownEpisodeCount: number | null = null,
  knownEpisodeCheckedAt: number | null = null,
  media: LibraryMedia = 'anime'
): number {
  // One implementation of "add to the Library": the title page's
  // path and a source page's path are the same act on the same entry, so the
  // dedupe rule cannot exist twice and disagree.
  return addLibraryEntry(
    sourceId,
    animeId,
    title,
    cover,
    status,
    malId,
    anilistId,
    knownEpisodeCount,
    knownEpisodeCheckedAt,
    media
  ).libraryId;
}

/** Progress the entry remembers, keyed by the 1-based episode number it showed. */
export function getTitleProgress(libraryId: number): Record<number, TitleProgressInfo> {
  const rows = d()
    .prepare(
      `SELECT episode_number, position, duration, completed, updated_at
       FROM title_progress WHERE library_id = ?`
    )
    .all(libraryId) as Array<{
    episode_number: number;
    position: number;
    duration: number;
    completed: number;
    updated_at: number;
  }>;
  const out: Record<number, TitleProgressInfo> = {};
  for (const r of rows) {
    out[Number(r.episode_number)] = {
      position: Number(r.position),
      duration: Number(r.duration),
      completed: r.completed === 1,
      updatedAt: Number(r.updated_at)
    };
  }
  return out;
}

/**
 * Remember one episode of an entry. Two rules the per-source ledger has always
 * used are kept here: `completed` is sticky, and the furthest point watched
 * wins — so a source that reports a shorter position cannot rewind progress,
 * and the caller's choice of source stays the caller's, not the DB's.
 */
/** Does this entry have a title identity? Only a matched entry's positions can
 * be keyed by a title ("a row nothing matched keeps its own ledger"). */
function entryHasTitle(libraryId: number): boolean {
  const row = d()
    .prepare('SELECT anilist_id FROM library WHERE id = ?')
    .get(Number(libraryId)) as { anilist_id: number | null } | undefined;
  return row !== undefined && row.anilist_id !== null;
}

export function saveTitleProgress(
  libraryId: number,
  episodeNumber: number,
  position: number,
  duration: number,
  completed: boolean
): TitleProgressInfo {
  const ep = Number(episodeNumber);
  if (!(ep > 0)) throw new Error('Episode number must be a positive episode.');
  const pos = Number(position);
  const dur = Number(duration);
  if (!(pos >= 0) || !(dur >= 0)) throw new Error('Playback position cannot be negative.');
  const now = Date.now();
  d()
    .prepare(
      `INSERT INTO title_progress (library_id, episode_number, position, duration, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (library_id, episode_number)
       DO UPDATE SET
         completed = MAX(
           CAST(title_progress.completed AS INTEGER),
           CAST(excluded.completed AS INTEGER)
         ),
         position = CASE
           WHEN excluded.position >= title_progress.position
             THEN excluded.position ELSE title_progress.position END,
         duration = CASE
           WHEN excluded.position >= title_progress.position
             THEN excluded.duration ELSE title_progress.duration END,
         updated_at = MAX(excluded.updated_at, title_progress.updated_at)`
    )
    .run(libraryId, ep, pos, dur, completed ? 1 : 0, now);
  const row = d()
    .prepare(
      `SELECT position, duration, completed, updated_at
       FROM title_progress WHERE library_id = ? AND episode_number = ?`
    )
    .get(libraryId, ep) as {
    position: number;
    duration: number;
    completed: number;
    updated_at: number;
  };
  return {
    position: Number(row.position),
    duration: Number(row.duration),
    completed: row.completed === 1,
    updatedAt: Number(row.updated_at)
  };
}

/** Forget one episode of an entry. */
export function clearTitleProgress(libraryId: number, episodeNumber: number): boolean {
  const held = d()
    .prepare('SELECT episode_number FROM title_progress WHERE library_id = ? AND episode_number = ?')
    .get(libraryId, Number(episodeNumber));
  if (!held) return false;
  d().prepare('DELETE FROM title_progress WHERE library_id = ? AND episode_number = ?')
    .run(libraryId, Number(episodeNumber));
  return true;
}

/**
 * The next episode the entry has not finished, by the 1-based number — the
 * title-level resume that works whatever source plays it. `null` means no
 * remembered progress, which the UI shows as "not started yet".
 */
export function nextUnfinishedEpisode(libraryId: number): number | null {
  const progress = getTitleProgress(libraryId);
  const finished = new Set<number>();
  let highest = 0;
  for (const key of Object.keys(progress)) {
    const n = Number(key);
    if (progress[n].completed) finished.add(n);
    if (n > highest) highest = n;
  }
  for (let n = 1; n <= highest + 1; n++) {
    if (!finished.has(n)) return n;
  }
  return null;
}
