# Cross-source resolve fixtures

Real payloads captured **2026-11-04** by `tmp/resolve-mkfixtures.mjs` (a scratch
tool, not shipped) — the step 1a probe of the same directory is `tmp/resolve/probe.mjs`
with its log at `/tmp/sakuga-logs/1a-probe.log`. Public site and AniList data: no
secrets, no user data, nothing user-supplied.

Recapture: `node tmp/resolve-mkfixtures.mjs` (network; AniList anonymous limit
30/min, sources ~250 ms apart). Keep the *titles and ids* exactly as they are —
the tests below are about the names the sources really answer, so a "cleaned"
fixture stops being the thing they claim.

| File | What it is | Notes |
| --- | --- | --- |
| `cards.json` | 4 real `Media(id:)` responses for one franchise | 16498 main (TV, 25 eps, 15 synonyms, `relations` incl. `SEQUEL:20958`, `SPIN_OFF:21281`, `SIDE_STORY:18397`, `OTHER:19391`), 20958 Season 2 (12), 99147 Season 3 (12, and a Part 2 sibling with 10), 110277 Final Season (16) |
| `search-anikoto.json` | `anikoto.search(name, 1)` for the 10 names above | full lists trimmed to `{id,title}`, 40 rows max per name |
| `search-reanime.json` | same for reanime | |
| `search-animeheaven.json` | same for animeheaven | its season spelling differs: `Attack on Titan 2nd Season`, `Attack on Titan 3rd Season: Part II` |

Names asked (the same list in all three files, **taken from the cards themselves**
by `tmp/resolve-mkfixtures.mts` — nothing is typed by hand): the main card's
romaji, english and native names, its two shortest synonyms (`AoT`, `SnK`), one
Cyrillic and one Spanish synonym, then the Season 2 card's romaji/english/native.
The names the *main* card answers on anikoto are visible in the fixture keys. What the
capture shows, and what the tests rely on:

- the three primary names reach every row the short synonyms reach (`SnK` answers
  nothing on anikoto, `AoT` answers 4 unrelated-plus-the-show rows there, and the
  Cyrillic/Spanish synonyms answer 0 on anikoto, 8/4 on reanime, 0 on
  animeheaven — the widening names cost requests, they do not add coverage);
- the foreign-script synonyms of the *main* card were probed in `tmp/resolve/probe.mjs`
  (see `1a-probe.log`): on anikoto they return unrelated rows, on reanime they
  return subsets of the primary set — a widening name adds cost, not coverage;
- anikoto lists `Season 3` as one row with **22** episodes while AniList splits
  `Season 3` (12) + `Season 3 Part 2` (10): the count is not comparable, and a
  rule that rejected on it would drop the right answer;
- `episodes.json` numbers, as measured: most lists are `1..N`, one real list
  (`anikoto/giant-gorg-eligf`, an unrelated row anikoto returns for the short
  synonym `AoT`) is numbered `[1..7, 9..26]` — 25 rows, number 8 missing, top
  number 26. That is the positional-mapping fixture; it is a *wrong-title* row
  as well, which is why it must never be accepted for anything.
