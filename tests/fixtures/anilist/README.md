# AniList fixtures

Real `https://graphql.anilist.co` responses captured 2026-11-01 by
`tmp/anilist-probe.mjs` (scratch tool, not shipped) and trimmed by
`tmp/anilist-mkfixtures.mjs`. Public data, no secrets, no user data.

Recapture: `node tmp/anilist-probe.mjs` (spaces calls ~3.5 s; the anonymous
rate limit on this host is 30 requests/min), then `node tmp/anilist-mkfixtures.mjs`.

## What the files are

| File | Query it answers | Notes |
| --- | --- | --- |
| `search-one-piece.json` | `Page.media(search:"one piece", type:ANIME, sort:SEARCH_MATCH)` 25/page | 6 entries kept |
| `search-frigitarian.json` | same shape, query "Frieren" | 6 entries, **2 have `idMal: null`** |
| `search-no-malid.json` | `format:SPECIAL, sort:POPULARITY_DESC` | one entry with `idMal: null` (id 162314) |
| `discover-season.json` | `season/seasonYear + POPULARITY_DESC + isAdult:false` | 10 entries |
| `discover-schedule.json` | `Page.airingSchedules(airingAt_greater, airingAt_lesser, sort:TIME)` | 12 rows, each with `media` |
| `discover-top-popular.json` | `sort:POPULARITY_DESC, isAdult:false` | 10 entries |
| `discover-top-airing.json` | `status:RELEASING, sort:POPULARITY_DESC` | 10 entries |
| `discover-top-upcoming.json` | `status:NOT_YET_RELEASED, sort:POPULARITY_DESC` | 10 entries |
| `genres.json` | `{ GenreCollection }` | 19 names, no counts (AniList has no per-genre totals) |
| `genre-p1.json` / `genre-p2.json` | `genre:"Action", sort:POPULARITY_DESC` pages 1 and 2 | 6 entries each |
| `detail.json` | `Media(id: 9253, type: ANIME)` full field set | **not trimmed**: relations (12 edges), recommendations, studios, trailer |
| `relations.json` | `Media(id: 5114)` relations only | FMA:B; relationType values: ADAPTATION, SIDE_STORY, ALTERNATIVE, SPIN_OFF, CHARACTER; nodes include MANGA entries |
| `recommendations.json` | `Media(id: 5114)` recommendations, `sort:RATING_DESC` | 8 nodes |
| `trailer.json` | `Media(id: 5114){ trailer }` | `{ id: "1ac3_YdSSy0", site: "youtube", thumbnail }` |
| `random-id.json` | `Media(id: 19603, type: ANIME)` light field set | the random-pick lookup shape |
| `adult-entry.json` | `isAdult:true, sort:POPULARITY_DESC` first entry | used to prove adult entries never reach the UI |
| `error-404.json` | `Media(id: <deleted>)` | HTTP 404 + `data.Media: null` |
| `error-400.json` | a query using the non-existent `notGenre` argument | HTTP 400, `errors[]` with `message`/`status` |

## The write side (v0.5.4 step 4a, `tmp/anilist-oauth.mjs`)

These are what an Export write looks like **before a token exists** — there is
no AniList app registration on this machine (and the repo keeps no client id,
which `tests/no-secrets.test.ts` enforces), so the write surface was measured
as far as an anonymous client can see it.

| File | Request | Notes |
| --- | --- | --- |
| `export-oauth-unregistered-client.json` | `POST api/v2/oauth/token`, unknown `client_id`, PKCE verifier, no secret | HTTP 401 `invalid_client`. Byte-identical when a `client_secret` is sent: an unregistered id makes a public and a confidential client indistinguishable, so a registration is required. |
| `export-invalid-token.json` | `saveListEntry` with `Authorization: Bearer not-a-token` | HTTP 400, `data: null`, `errors[]` = `Invalid token` |
| `export-anonymous-schema.json` | the same write with **no** `Authorization` | HTTP 400: `Unknown type "SaveListInput"` + `Cannot query field "saveListEntry" on type "Query"` — the write is not in the schema an anonymous client is given |
| `export-rate-limit.json` | a 429 | **a stub**: no probe here reached a 429 (same practice as v0.5.3 step 2a, where the 429 path is unit-tested with a stub); the app's client already waits on `Retry-After` when the host sends it |
| `export-clean.json` | — | **not a measured success body.** No token exists, so nothing about an accepted write's answer is claimed; the app reads only "`errors[]` is empty and `data` is present" from it, and counts the rows **it sent** |

## Trimming rules

List fixtures (`search-*`, `discover-*`, `genre-*`) keep only the entries shown
above, and each entry carries exactly the **list field set** the provider asks
for: `description`, `synonyms`, `relations`, `recommendations`, `trailer`,
`studios`, `meanScore`, `bannerImage` are removed there, because list queries in
`core/anilist/query.ts` never request them (smaller responses, fewer rate-limit
points). Detail fixtures (`detail.json`, `relations.json`,
`recommendations.json`, `trailer.json`, `adult-entry.json`, `random-id.json`)
keep the full shape. No kept field was renamed, retyped or recolored.
