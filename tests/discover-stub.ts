/**
 * Shared stub for the provider-CHAIN tests (AniList first, official MyAnimeList
 * API second). One object feeds both halves of `ChainDeps`:
 *
 *   - `fetchImpl` — AniList GraphQL transport (see tests/anilist-stub.ts)
 *   - `fetch`     — the official REST API transport
 *
 * AniList fixtures are real captured payloads; the official-API fixtures below
 * are literals, because the REST API needs a Client ID we do not have. They use
 * the v2 field set our own `fields=` parameter asks for, and tests/mal-official
 * .test.ts asserts that mapping — they are NOT proof the live API answers.
 */
import type { ChainDeps } from '../core/mal/discover';
import type { FetchLike } from '../core/mal';
import {
  anilistStub,
  fixture,
  singlePage,
  type Responder,
  type StubResponse
} from './anilist-stub';

export { fixture, singlePage };

export type { StubResponse as Respond, Responder };

/** The setting's format: 32 hex characters (see shared/mal.ts). Not a real ID. */
export const CLIENT_ID = 'cd'.repeat(16);

export interface ChainStub {
  deps: ChainDeps;
  anilistCalls: { query: string; variables?: Record<string, unknown> }[];
  malCalls: { url: string; clientId: string | undefined }[];
  /** side effects the MAL limiter saw: 'wait', 'pause:30000', ... */
  limiterLog: string[];
}

export function chainStub(opts: {
  /** AniList GraphQL responder (default: a hard outage — 503 twice) */
  anilist?: StubResponse | StubResponse[] | Responder;
  /** Official REST responder: fixed, or a function of the requested URL */
  mal?: StubResponse | StubResponse[] | ((url: string) => StubResponse);
  /** what limiter.nowPlusMs() returns (breaker hand-off assertions) */
  limiterNowPlusMs?: (ms: number) => number;
  /** set true to let a test use the process-wide provider breaker */
  useBreaker?: boolean;
} = {}): ChainStub {
  const a = anilistStub(opts.anilist ?? { status: 503, body: { data: null } });
  const malCalls: ChainStub['malCalls'] = [];
  const limiterLog: string[] = [];
  let malIdx = 0;
  const malNext = (url: string): StubResponse | undefined => {
    if (typeof opts.mal === 'function') return opts.mal(url);
    if (Array.isArray(opts.mal)) return opts.mal[Math.min(malIdx++, opts.mal.length - 1)];
    return opts.mal;
  };
  const fetchMal: FetchLike = async (url, init) => {
    const u = String(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    malCalls.push({ url: u, clientId: headers['X-MAL-CLIENT-ID'] });
    const r = malNext(u);
    if (!r) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.body,
      text: async () => JSON.stringify(r.body)
    };
  };
  return {
    deps: {
      fetch: fetchMal,
      fetchImpl: a.fetchImpl,
      // Isolation: chain tests must not inherit another test's provider state,
      // and no test may sleep for real. The provider breaker has its own test
      // (tests/discover-chain.test.ts) that sets useBreaker: true.
      anilist: {
        useBreaker: !!opts.useBreaker,
        backoffMs: 1,
        sleep: async () => {}
      },
      mal: { backoffMs: [1, 1] },
      limiter: {
        wait: async () => {
          limiterLog.push('wait');
        },
        pause: (ms: number) => {
          limiterLog.push(`pause:${ms}`);
        },
        nowPlusMs: (ms: number) =>
          opts.limiterNowPlusMs ? opts.limiterNowPlusMs(ms) : Date.now() + ms
      } as unknown as ChainDeps['limiter']
    },
    anilistCalls: a.calls,
    malCalls,
    limiterLog
  };
}

// ---------------------------------------------------------------------------
// Official API fixtures (v2 shape, `fields=` set: id, title, alternative_titles,
// num_episodes, status, media_type, start_season, genres, synopsis, mean,
// studios, broadcast)
// ---------------------------------------------------------------------------

export const OFFICIAL_FRIMEREN = {
  id: 50363,
  title: "Frieren: Beyond Journey's End",
  main_picture: {
    medium: 'https://cdn.myanimelist.net/images/anime/5/c4/149247.jpg',
    large: 'https://cdn.myanimelist.net/images/anime/5/c4/149247l.jpg'
  },
  alternative_titles: {
    english: 'Frieren',
    ja: '\u8299\u83b2\u548c\u65c5\u7684\u5c3e\u58f0',
    synonyms: ['Sousou no Frieren', 'Frieren: Beyond Journey\u2019s End']
  },
  media_type: 'tv',
  status: 'currently_airing',
  num_episodes: 28,
  start_season: { year: 2023, season: 'fall' },
  genres: [
    { id: 1, name: 'Action' },
    { id: 2, name: 'Adventure' }
  ],
  synopsis: "The party has already beaten the demon king; this is what comes after.",
  mean: 9.1,
  studios: [{ id: 1, name: 'Madhouse' }],
  broadcast: { day_of_the_week: 'friday', start_time: '23:00', timezone: 'JST' }
};

/** An official node with no broadcast block at all — no grid row is invented. */
export const OFFICIAL_NO_BROADCAST = {
  id: 21,
  title: 'A Title Without Broadcast Info',
  main_picture: { medium: 'https://cdn.myanimelist.net/images/anime/21.jpg' },
  status: 'finished_airing',
  media_type: 'tv',
  num_episodes: 12
};

/** Every field of the wrong type — a normalizer must not produce a row. */
export const OFFICIAL_ALL_BAD = {
  id: 'banana',
  title: '',
  main_picture: {},
  status: 'bogus_status',
  media_type: 'hologram',
  num_episodes: 'zero'
};

export const OFFICIAL_MADE_UP = {
  id: 22,
  title: 'A Title With Unparseable Enums',
  main_picture: { medium: 'https://cdn.myanimelist.net/images/anime/22.jpg' },
  status: 'made_up_status',
  media_type: 'made_up_media_type',
  num_episodes: 0,
  mean: 0
};

/** Wrap nodes the way the official list endpoints wrap them: `{data:[{node}]}` */
export function officialList(
  ...nodes: Record<string, unknown>[]
): { status: number; body: unknown } {
  return {
    status: 200,
    body: { data: nodes.map((node) => ({ node })), paging: {} }
  };
}
