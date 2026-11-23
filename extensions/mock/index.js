/**
 * Mock extension: hardcoded data to exercise the full pipeline
 * (search -> details -> episodes -> servers -> stream) without any real site.
 *
 * This is a development/test extension: it loads only when
 * SAKUGA_ENABLE_MOCK=1 is set and is invisible in normal runs.
 *
 * The "Mock Embed" server exists only when SAKUGA_EMBED_FIXTURE is set
 * (the embed-protection harness points it at a local fake player;
 * it never shows in normal use).
 */

const CATALOG = [
  {
    id: 'naruto-shippuden',
    title: 'Naruto: Shippuden',
    cover:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/100721-46LfyRVclD8k.jpg',
    description:
      'Half a decade after leaving his village to train, Naruto Uzumaki returns ' +
      'to protect Konoha from new threats — and to find his friend Sasuke.',
    genres: ['Action', 'Adventure', 'Shonen'],
    status: 'completed',
    episodes: 479
  },
  {
    id: 'frieren',
    title: 'Sousou no Frieren',
    cover:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/51132.jpg',
    description:
      'After the hero party defeats the Demon King, elven mage Frieren embarks ' +
      'on a journey to understand the humans who walked beside her.',
    genres: ['Adventure', 'Drama', 'Fantasy'],
    status: 'ongoing',
    episodes: 28
  },
  {
    id: 'demon-slayer',
    title: 'Demon Slayer: Kimetsu no Yaiba',
    cover:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/38024.jpg',
    description:
      'Tanjiro joins the Demon Slayer Corps to avenge his family and turn his ' +
      'sister Nezuko back into a human.',
    genres: ['Action', 'Supernatural', 'Shonen'],
    status: 'ongoing',
    episodes: 55
  },
  {
    id: 'one-piece',
    title: 'One Piece',
    cover:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/21.jpg',
    description:
      'Monkey D. Luffy and his crew sail the Grand Line in search of the One ' +
      'Piece and the throne of King of the Pirates.',
    genres: ['Action', 'Comedy', 'Adventure'],
    status: 'ongoing',
    episodes: 1100
  },
  {
    id: 'violet-evergarden',
    title: 'Violet Evergarden',
    cover:
      'https://s4.anilist.co/file/anilistcdn/media/anime/cover/small/35564.jpg',
    description:
      'Automaton letter writer Violet Evergarden learns the meaning of the ' +
      'words "I love you" while delivering letters across a war-scarced land.',
    genres: ['Drama', 'Fantasy'],
    status: 'completed',
    episodes: 13
  }
];

const EMBED_FIXTURE = process.env.SAKUGA_EMBED_FIXTURE || '';
// full-URL embed servers for the mobile resolver phase
// (the fixture's /click success page + /challenge fallback page).
// Separate env vars so the SAKUGA_EMBED_FIXTURE path is untouched.
const RESOLVER_EMBED = process.env.SAKUGA_RESOLVER_EMBED || '';
const RESOLVER_EMBED_FAIL = process.env.SAKUGA_RESOLVER_EMBED_FAIL || '';

// AnimeHeaven-shaped server LABELS (same shapes as that
// site's real list: "CDN CW", "SUB | 1080p", "AllToCloud MVF", and a long
// single word no browser can hyphenate). The phone harness runs this mock
// source offline, so these are what make the detail-page server chips get
// measured for wrapping/overflow at 360-430px. They play like mock-mp4 and
// no play case selects them by index — servers are always addressed by id.
const AH_LABEL_FIXTURE_SERVERS = [
  { name: 'CDN CW', id: 'ah-cdn-cw' },
  { name: 'SUB | 1080p', id: 'ah-sub-1080p' },
  { name: 'AllToCloud MVF', id: 'ah-alltocloud' },
  { name: 'JMSX_HDFullQualityMirror', id: 'ah-long-word' }
];

const SERVERS = [
  ...(EMBED_FIXTURE ? [{ name: 'Mock Embed', id: 'mock-embed' }] : []),
  ...(RESOLVER_EMBED ? [{ name: 'Mock Embed OK', id: 'mock-embed-ok' }] : []),
  ...(RESOLVER_EMBED_FAIL
    ? [{ name: 'Mock Embed Fail', id: 'mock-embed-fail' }]
    : []),
  { name: 'Mock HLS', id: 'mock-hls' },
  { name: 'Mock MP4', id: 'mock-mp4' },
  // LAST on purpose: pickServer() takes the first non-embed server as the
  // default, and the play/resolver cases rely on the real mock servers.
  ...AH_LABEL_FIXTURE_SERVERS
];

const STREAMS = {
  ...(EMBED_FIXTURE
    ? {
        'mock-embed': {
          url: EMBED_FIXTURE + '/ad-player.html',
          type: 'embed',
          headers: {},
          subtitles: []
        }
      }
    : {}),
  ...(RESOLVER_EMBED
    ? {
        'mock-embed-ok': {
          url: RESOLVER_EMBED,
          type: 'embed',
          headers: {},
          subtitles: []
        }
      }
    : {}),
  ...(RESOLVER_EMBED_FAIL
    ? {
        'mock-embed-fail': {
          url: RESOLVER_EMBED_FAIL,
          type: 'embed',
          headers: {},
          subtitles: []
        }
      }
    : {}),
  'mock-hls': {
    url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    type: 'hls',
    headers: { Referer: 'https://reanime.to/' },
    subtitles: []
  },
  // AnimeHeaven-shaped label fixtures stream the same mp4 (see above).
  ...Object.fromEntries(
    AH_LABEL_FIXTURE_SERVERS.map((s) => [
      s.id,
      {
        url: 'https://vjs.zencdn.net/v/oceans.mp4',
        type: 'mp4',
        headers: {},
        subtitles: []
      }
    ])
  ),
  'mock-mp4': {
    url: 'https://vjs.zencdn.net/v/oceans.mp4',
    type: 'mp4',
    headers: {},
    subtitles: [
      {
        lang: 'en',
        label: 'English (mock)',
        url:
          'data:text/vtt,WEBVTT%0A%0A00:00:00.000%20-->%2000:00:04.000%0AMock%20subtitle%0A%0A00:00:05.000%20-->%2000:00:10.000%0ASecond%20cue'
      }
    ]
  }
};

module.exports = {
  metadata: {
    id: 'mock',
    name: 'Mock Source',
    version: '1.0.0',
    baseUrl: 'https://example.invalid/mock',
    audio: ['sub', 'dub'],
    player: 'mixed'
  },

  async search(query, page) {
    if (typeof query !== 'string') {
      return { error: true, message: 'query must be a string' };
    }
    if (page !== 1) {
      // only one page of mock data
      return [];
    }
    const q = query.trim().toLowerCase();
    const hits = CATALOG.filter(
      (a) =>
        !q || a.title.toLowerCase().includes(q) || a.id.includes(q)
    );
    return hits.map((a) => ({
      title: a.title,
      url: 'https://example.invalid/mock/anime/' + a.id,
      cover: a.cover,
      id: a.id
    }));
  },

  async getDetails(id) {
    const a = CATALOG.find((x) => x.id === id);
    if (!a) return { error: true, message: `Anime not found: ${id}` };
    return {
      title: a.title,
      description: a.description,
      cover: a.cover,
      genres: a.genres,
      status: a.status
    };
  },

  async getEpisodes(id) {
    const a = CATALOG.find((x) => x.id === id);
    if (!a) return { error: true, message: `Anime not found: ${id}` };
    const n = Math.min(a.episodes, 12); // keep the mock list short
    const eps = [];
    for (let i = 1; i <= n; i++) {
      eps.push({ number: i, title: `Episode ${i}`, id: `${a.id}:e${i}` });
    }
    return eps;
  },

  async getServers(episodeId) {
    if (typeof episodeId !== 'string' || !episodeId.includes(':e')) {
      return {
        error: true,
        message: `Invalid episode id: ${episodeId} (expected <anime>:e<n>)`
      };
    }
    return SERVERS;
  },

  async getStream(serverId) {
    const s = STREAMS[serverId];
    if (!s) return { error: true, message: `Unknown server: ${serverId}` };
    return s;
  },

  async getLatest(page) {
    // the mock's latest feed spans 4 pages on purpose, so
    // the Browse row's fill-to-width and the "Show more" continuation have a
    // deterministic multi-page feed to measure. Page 1 is the catalog
    // newest-first (the order every other test pins); later pages repeat the
    // catalog in the opposite order — mock data only, nothing in the app
    // reads duplicates specially. The feed still ENDS, at a named page.
    if (page < 1 || page > 4) return []; // past the end: no results
    const list = [...CATALOG];
    if (page % 2 !== 0) list.reverse(); // newest first on odd pages
    return list.map((a) => ({
        title: a.title,
        url: 'https://example.invalid/mock/anime/' + a.id,
        cover: a.cover,
        id: a.id
      }));
  }
};
