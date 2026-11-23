/**
 * Reusable phone-harness seed. Seeds a realistic library
 * into the temp data dir so the stricter mobile harness measures real
 * layouts: 15 entries (mix of long/short titles incl. one 70+ characters),
 * resume positions, "new episode" counts, varied statuses, scores, tags,
 * favorites, two bookshelves, one stale entry, watch history, recent
 * searches.
 *
 * All entries use the 'mock' source (loaded only under
 * SAKUGA_ENABLE_MOCK=1 — ). The five catalog ids
 * (frieren, demon-slayer, one-piece, naruto-shippuden, violet-evergarden)
 * have extension details; the seed-* ids exist only in the library table
 * (their titles are the DB-stored ones) and exercise list/grid layouts.
 *
 * The existing walk keeps frieren at e4 resume (3600/5400) because the
 * resolver phase plays mock/frieren frieren:e4.
 */
import {
  addLibrary,
  setLastEpisode,
  saveProgress,
  setKnownEpisodeCount,
  createBookshelf,
  setBookshelves,
  addLibraryTag,
  updateLibraryFields,
  setEpisodeWatched,
  recordRecentSearch
} from '../../db/db';

const DAY = 86400000;

const COVERS = [
  'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/51132.jpg',
  'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/38024.jpg',
  'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/21.jpg',
  'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/100721-46LfyRVclD8k.jpg'
];

interface SeedSpec {
  id: string;
  title: string;
  status?: 'watching' | 'completed' | 'on_hold' | 'dropped' | 'plan_to_watch';
  /** Resume episode (n of <id>:e<n>) with position/duration seconds. */
  resume?: { ep: number; pos: number; dur: number };
  /** Episodes completed 1..n (watch history + progress rows). */
  completedEps?: number;
  /** Known episode count (drives the "new episode" badge). */
  known?: number;
  /** checkedAt offset for the known count (default now); stale when far past. */
  knownAgoMs?: number;
  score?: number | null;
  favorite?: boolean;
  tags?: string[];
  bookshelves?: number; // 1 = first shelf, 2 = second shelf
  startedDaysAgo?: number;
  finishedDaysAgo?: number;
}

const SPECS: SeedSpec[] = [
  {
    id: 'frieren',
    title: 'Sousou no Frieren',
    status: 'watching',
    resume: { ep: 4, pos: 3600, dur: 5400 },
    completedEps: 3,
    known: 28,
    score: 9,
    favorite: true,
    tags: ['favorites'],
    bookshelves: 1,
    startedDaysAgo: 20
  },
  {
    id: 'demon-slayer',
    title: 'Demon Slayer: Kimetsu no Yaiba',
    status: 'watching',
    resume: { ep: 12, pos: 2700, dur: 2500 },
    completedEps: 11,
    known: 55,
    score: 8,
    tags: ['action'],
    bookshelves: 1,
    startedDaysAgo: 45
  },
  {
    id: 'one-piece',
    title: 'One Piece',
    status: 'watching',
    known: 1100,
    tags: ['long-running'],
    startedDaysAgo: 3
  },
  {
    id: 'naruto-shippuden',
    title: 'Naruto: Shippuden',
    status: 'completed',
    known: 479,
    score: 10,
    favorite: true,
    startedDaysAgo: 200,
    finishedDaysAgo: 100
  },
  {
    // the "none" detail entry — a catalog id seeded with an
    // empty library row (no score/dates/tags/resume/known) so the detail
    // page renders fully (details + 12 episodes) with an empty entry panel.
    id: 'violet-evergarden',
    title: 'Violet Evergarden',
    status: 'plan_to_watch'
  },
  {
    id: 'seed-05',
    title:
      'The Unbearably Long Title of a Certain Anime That Absolutely Refuses to Fit on One Line',
    status: 'on_hold',
    score: 6,
    tags: ['drama'],
    bookshelves: 2,
    startedDaysAgo: 60
  },
  {
    id: 'seed-06',
    title: 'Zeta',
    status: 'plan_to_watch'
  },
  {
    id: 'seed-07',
    title: 'Midnight Diner',
    status: 'watching',
    resume: { ep: 7, pos: 1080, dur: 1980 },
    completedEps: 6,
    known: 12,
    startedDaysAgo: 12
  },
  {
    id: 'seed-08',
    title: 'Kaguya',
    status: 'on_hold',
    score: 7,
    bookshelves: 2,
    startedDaysAgo: 90
  },
  {
    id: 'seed-09',
    title: 'Spiral Vortex Zero',
    status: 'dropped',
    score: 3,
    startedDaysAgo: 15
  },
  {
    id: 'seed-10',
    title: 'Hikari',
    status: 'watching',
    resume: { ep: 1, pos: 300, dur: 1500 },
    known: 24,
    tags: ['new'],
    bookshelves: 1,
    startedDaysAgo: 1
  },
  {
    id: 'seed-11',
    title:
      'A Very Long Title Indeed for the Grid View Stress Test With Many Words',
    status: 'plan_to_watch'
  },
  {
    id: 'seed-12',
    title: 'Echo',
    status: 'completed',
    score: 9,
    favorite: true,
    startedDaysAgo: 30,
    finishedDaysAgo: 10
  },
  {
    id: 'seed-13',
    title: 'Starfall: Chronicles of the Shattered Sky',
    status: 'watching',
    known: 18,
    knownAgoMs: 30 * DAY, // stale: checked 30 days ago
    startedDaysAgo: 40
  },
  {
    id: 'seed-14',
    title: 'Neko',
    status: 'on_hold',
    resume: { ep: 15, pos: 900, dur: 1700 },
    completedEps: 14,
    known: 30,
    startedDaysAgo: 75
  }
];

export function seedMobileLibrary(): void {
  const now = Date.now();
  const shelfA = createBookshelf('Watching now');
  const shelfB = createBookshelf('Backlog');

  for (const s of SPECS) {
    addLibrary(
      'mock',
      s.id,
      s.title,
      COVERS[SPECS.indexOf(s) % COVERS.length],
      s.status ?? 'watching'
    );
    if (s.known !== undefined) {
      setKnownEpisodeCount(
        'mock',
        s.id,
        s.known,
        now - (s.knownAgoMs ?? 0)
      );
    }
    if (s.completedEps) {
      for (let n = 1; n <= s.completedEps; n++) {
        const epId = `${s.id}:e${n}`;
        saveProgress('mock', s.id, epId, 1980, 1980, true, n);
        setEpisodeWatched('mock', s.id, epId, true, n);
      }
    }
    if (s.resume) {
      const epId = `${s.id}:e${s.resume.ep}`;
      saveProgress('mock', s.id, epId, s.resume.pos, s.resume.dur, false, s.resume.ep);
      setLastEpisode('mock', s.id, epId, s.resume.ep, s.resume.pos, s.resume.dur);
    }
    if (s.score !== undefined || s.favorite !== undefined || s.startedDaysAgo !== undefined || s.finishedDaysAgo !== undefined) {
      updateLibraryFields('mock', s.id, {
        ...(s.score !== undefined ? { score: s.score } : {}),
        ...(s.favorite !== undefined ? { favorite: s.favorite } : {}),
        ...(s.startedDaysAgo !== undefined
          ? { startedAt: Math.floor((now - s.startedDaysAgo * DAY) / 1000) }
          : {}),
        ...(s.finishedDaysAgo !== undefined
          ? { finishedAt: Math.floor((now - s.finishedDaysAgo * DAY) / 1000) }
          : {})
      });
    }
    for (const t of s.tags ?? []) addLibraryTag('mock', s.id, t);
    if (s.bookshelves) {
      setBookshelves(
        'mock',
        s.id,
        s.bookshelves === 1 ? [shelfA.id] : [shelfB.id]
      );
    }
  }

  // Recent searches (Browse dropdown).
  recordRecentSearch('frieren');
  recordRecentSearch('demon');
  recordRecentSearch('one piece');
  recordRecentSearch('kaguya');
}
