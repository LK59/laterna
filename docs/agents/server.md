# The server: access, relay, caches, limits

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read before touching `src/proxy.ts`, `server-boot/`, an API route, a cache or a per-account limit.

## Who gets in

**`src/proxy.ts` is the single gate.** Next 16's "Proxy" (formerly middleware), always on the Node
runtime — so it can call `verifySessionFull`, whose SQLite revocation check is impossible under
Edge. It owns the public-path list (shared with the client through `src/lib/publicPaths.ts`), the
guest write whitelist, `308` redirects for addresses that moved (`/player`, `/cinema` → `/`),
sliding session refresh, the reads a `user` may not make although they are `GET`s
(`ADMIN_ONLY_READS`: interactive release/subtitle searches, `/api/activity`, and since 2026-10-08
every read only `(dashboard)` uses — Radarr/Sonarr lists and items, calendar, queues, qBittorrent,
Jackett, stats, `/api/status`, `/api/jellyfin/items`; they leaked titles hidden by blocked tags.
Grep the cinema's callers before gating a route. Every other read is open to a `user`, so since
30/11/2026 `proxy-user-reads-inventory.test.ts` asks the real proxy about every `GET` route and fails
on one it lets through that its inventory does not list — a new read route is a decision: list it
there, or gate it here; an open `/api/admin/…` route must check the role itself), the `(dashboard)` pages themselves
(`ADMIN_ONLY_PAGES`, since 2026-10-15: `/gestion` rendered `/api/dashboard`'s payload server-side
to a `user`; a `user` is redirected to `/`, and a test walks the route group), the refusal of any
`/api/` write sent from another page (`crossSiteWrite`: `Sec-Fetch-Site`, else `Origin` — the
`Lax` cookie rides along with sibling subdomains' POSTs), and the
`x-session-expired: 1` header. **It is that header's only
emitter** (with the one exception below): a bare 401 may come from an upstream service whose key
is wrong, and only this header means the viewer's own session is gone. The rule « Jellyfin refuses this session's
token » lives in `src/lib/sessionRevocation.ts` (`apiSessionVerdict`), called by the proxy and by `reportCaller` —
never a second copy. GETs that make a service act (interactive searches, `/api/health`, `/api/stats/storage`) are
refused when another page sends them (`UPSTREAM_TRIGGER_READS`, `sentFromAnotherPage`; DECISIONS §203.2, §203.5).

**The language cookie lasts a year and follows the session** (`keepLocaleCookie` in `src/proxy.ts`, since
24/12/2026): the proxy extends it with the session, and sets it again from the account's preference on a page
requested without it — its absence means French to everything the server translates.

**The only accesses without a session are a television's** (`castToken.ts`): a `GET` on the stream
or subtitle routes carrying a valid cast pass for that title (`castPassFor`), and since 2026-10-11 the
CORS `OPTIONS` preflight a Chromecast receiver sends for the same address (`castPreflightFor`, answered
by the route — DECISIONS §64). Responses served to a cast pass without a session cookie, and only
those, carry `Access-Control-Allow-Origin: *` without credentials (`castCors.ts`). **The other one is
the server itself** (`selfWarm.ts`, since 2026-10-15): at startup it asks its own two catalogue routes
(`GET /api/cinema/movies`, `/api/cinema/series`) over loopback — peer checked through `x-cine-peer`,
plus a per-process token in `process.env` — so the routes' own module copies load every title's data
before the first viewer does (390 ms of route after each deploy otherwise). The answer, the whole
catalogue with no account's blocked tags removed, never leaves loopback. **And a Stream Deck**
(since 2026-10-27, DECISIONS §120): `/api/streamdeck` is in `PUBLIC_PATHS`, and every route under it
checks a bearer token of its own first (`verifyStreamDeckToken`, `src/lib/streamdeck/tokens.ts` —
created per device in Configuration → Administration, kept as a SHA-256, revocable). It reads the
plays in progress and the posters of titles playing, nothing else; `streamdeck.test.ts` fails if a
route in that folder forgets the check. The plugin itself lives in `streamdeck-plugin/` (its own
package, outside the image, the typecheck and the lint).

**Client addresses come from the connection** (DECISIONS §57). `server-boot/boot.mjs` wraps
`http.createServer` and writes the socket's address into `x-cine-peer` on every request (overwriting
whatever the client sent) and sets `CINE_PEER_HEADER=1`; `clientAddressOf` (`src/lib/trustedProxy.ts`)
believes `X-Forwarded-For` only when that peer is in `TRUSTED_PROXIES` (address, IPv4 CIDR or a
container name resolved every 5 min). Without a trusted proxy configured — or before its name first
resolves — the last entry is believed only from a loopback or private peer (a reverse proxy on the
Docker network); a direct client's own address is used otherwise (20/10/2026).
`getClientIp`, `forwardedFor` and the proxy all read it. Under `next dev` there is no boot script, so
`x-cine-peer` is ignored and the old rule applies. `/_next/image` needs a session since 2026-10-08
(anyone could fill `data/image-cache`); without one, only the loopback carrying the per-process token passes
(`localWarmPassFor`, sent by `posterPrewarm`) — loopback alone no longer does, since any relay on the host is loopback.
Its `remotePatterns` carry `search: ""` (one image, one cache key) and `maximumDiskCacheSize` is a fixed 1 GiB.

**Sign-in attempts are reserved before they reach Jellyfin** (DECISIONS §203.5): `reserveLoginAttempts`
(`src/lib/loginGuard.ts`) reads Jellyfin's lockout counter from an unknown address and checks and reserves in one
synchronous step, so a stranger can neither lock the owner out nor get the account disabled. Never forward a
password to Jellyfin by another path.

**The stream relay serves only the shapes Jellyfin writes** (DECISIONS §203.4): `classifyStreamPath`
(`src/lib/streamQuery.ts`) is a closed list — `stream.<container>?static=true`, HLS master/variant/segments, subtitle and
trickplay lists — and anything else answers 400; a new address shape in a player is added there first. A transcode
needs a strict `PlaySessionId` (`playSessionIdOf`), and its slot in `transcodeBudget.ts` is given back only after
Jellyfin's `DELETE /Videos/ActiveEncodings` succeeded.

**Inline scripts carry a nonce** (DECISIONS §204, since 22/12/2026): `src/proxy.ts` (`observeScripts`) gives each page a
fresh one and sends the strict script policy as `Content-Security-Policy-Report-Only` — observed, nothing blocked yet.
Both policies are written once, in `server-boot/contentPolicy.mjs`. An inline `<script>` without `nonce={nonce}` fails
`csp-observation.test.ts`; what the browser would refuse goes to `server.log` (`source: "csp"`), and `startup.log` says
per opening whether the page was observed (`cspWatched`). `tools/csp-pages/` opens every page in four browsers under it.

## What a route may answer

**A route never writes `Content-Encoding` or `Content-Length` itself** (DECISIONS §131, 06/11/2026).
Next 16.4.5 (GHSA-pc58-hwjq-p385) strips both, and `Transfer-Encoding`, from every route response
(`send-response.js`, `FORBIDDEN_HEADERS`): on 05/11/2026 the brotli catalogue reached browsers
unlabelled and was read as JSON (« The string did not match the expected pattern »), and the gate
was green because no test went through Next's real response path. Routes set internal markers
instead — `x-cine-encoding: br|gzip`, `x-cine-length: <n>` — through `src/lib/responseFraming.ts`
(`encodedBodyHeaders`, `lengthHeader`, `upstreamLengthHeader`), and the same `boot.mjs` wrapper turns
them into the real headers the moment Next sets them (`server-boot/responseFraming.mjs`): at
`setHeader` time, so Next's `compression` already sees `Content-Encoding` and never gzips a
precompressed body; a marker never leaves the server; and the bytes actually sent are counted
against a declared length — a longer or shorter body cuts the connection rather than desync it.
Only a length the route *holds* is declared: a body in memory, a file range read with
`createReadStream({ start, end })`, or an upstream (Jellyfin) length when `fetch` did not decode the
body (no `Content-Encoding` upstream). `boot.mjs` sets `CINE_FRAMING_HEADERS=1`; without it (`next
dev`, tests) `framingAvailable()` is false and routes answer **uncompressed, without a length** —
never a compressed body without its label. Up to 16.4.5, Next's own `compression` compressed pages and
static files only (route headers reached it as arrays, which its `compressible` filter rejects); since
16.4.6 (vercel/next.js#101280) it compresses route responses too — a plain JSON route now goes out
gzipped, and a body sent in the clear with its declared length (a client accepting only `deflate`) is
recompressed by Next, which drops `Content-Length` before the framing's byte count can arm.
`response-framing.test.ts` drives Next's real `sendResponse` and `compression`;
`tools/compression-reelle/run.sh` builds the app, starts `boot.mjs` on the standalone output with a
throwaway `DATA_DIR`, a fake Jellyfin and an app-made session, and reads the catalogue-shaped route,
an HLS list, a relayed 206 and a HEAD byte for byte — run it before any Next upgrade.

**`/api/reports*` is outside the proxy's matcher** (`HORS_PROXY`) and carries its checks itself, in
`reportCaller` (`src/lib/reportRequest.ts`), before any body is read: `crossSiteWrite` (the same
function, `src/lib/crossSite.ts`), the session with `x-session-expired`, and a declared-size cap
(a chunked body with no `Content-Length` answers 411), the proxy's Jellyfin-token revocation (`apiSessionVerdict`),
and, for the routes that read images, an upload slot taken before the body is read (two per account, four in all,
else 429 `busy` — `reportUploads.ts`) with the image caps checked and reserved in one synchronous step (§203.9).
Next buffers every body the proxy covers up to `proxyClientMaxBodySize` before the proxy decides
anything; raised to 100 MB for report screenshots, it let anonymous POSTs fill the container's
memory, so that setting stays at Next's default.

It also owns `ACTIFS_PUBLICS`, **the files served without a session** — the manifest, the service
worker, the offline page, the icons, and `/splash/`. These are what a browser or an operating
system fetches on its own, outside any page, with no reason to present a cookie. Forgetting one
does not look like a bug: `/splash/*` was missing for a day and every launch image answered `307`
to `/login`, so iOS silently fell back to its own background and nothing appeared in any log.
**A redirect is not a failure — it leaves no trace.** When something served over HTTP behaves
oddly, ask what the URL actually returns before reading any more code. The list is written twice,
because Next demands a literal string for its `matcher`; a test compares the two.
The icons, the maskable icon, the notification badge and the 42 launch images are generated from the
SVG sources in `tools/brand/` (`generate.mjs`, README there) — never edited by hand; `brand-assets.test.ts`
checks every file the manifest, `layout.tsx`, `sw.js` and the push code name exists at its size.

- **An expected absence is never a 404 on a route the interface calls per item** (29/10/2026). An
  intrusion-prevention layer in front of the reverse proxy (CrowdSec's `http-probing`: more than ten
  *distinct* paths answering 404/403/400 from one address within seconds) bans the address for hours — a
  grid of books without covers did it to a viewer, cutting them off the whole app. A missing image answers
  `204` (`/api/books/<id>/cover`, `/api/jellyfin/image`), and code that keeps an image with `fetch` accepts
  only a non-empty `200`. Before adding a per-item route, decide what its "nothing here" answers.
  Successes count too (11/11/2026): `http-crawl-non_statics` bans an address that asks for more than ~40
  *distinct* non-static names in a burst (bucket of 40, leaking two a second) — Next's viewport prefetch of
  the Statistics page's ~60 `/person/<id>` links banned the administrator's computer, and the Immersion
  chalet's ~70 asset files an iPhone. Every `<Link>` carries `prefetch={false}`, hover prefetch of a grid
  is throttled (`prefetch.ts`), and `pare-feu-rafales.test.ts` fails otherwise; a page that loads many
  files bundles them (Immersion's packs, its `15-requetes` test).

- **A file from elsewhere dictates neither the size nor the count** (DECISIONS §203.7). The MP4, Matroska
  (dialogue index) and EPUB parsers cap what they read at once and how many objects they build, and refuse by
  name beyond; text from a file is never parsed with an unanchored `X[^Y]*Y` regex (quadratic) but with `indexOf`
  walks. An identifier pasted into a browser-side URL goes through `itemSegment`.

## Routes, clients, caches and the database

**API routes are thin** (~59 lines average). Logic lives in `src/lib`:

- `src/lib/clients/*` — one module per upstream service. Jellyfin is authenticated through
  `src/lib/jellyfinAuth.ts` and nowhere else: `Authorization: MediaBrowser Token="…"`. The old
  `X-Emby-Token` header is refused by default from Jellyfin 12 onwards, and a test forbids it
  reappearing anywhere in `src/`. **An upstream error reaches a response through `upstreamErrorResponse`**
  (`src/lib/api-helpers.ts`, also behind `withErrorHandling`): the upstream's words — internal `host:port`, its error
  body — go to an admin only, never `NextResponse.json({ error: err.message })` (DECISIONS §203.3).
- `src/lib/server-cache.ts` — TTL-keyed caching in front of them. Prefer `cachedMovies` /
  `cachedSeries` over hitting a client directly from a route. **Bounded** since 2026-10-08 (LRU of
  4 000 entries, 1 500 stale, swept every 10 min): it used to keep every key ever produced — one per
  search query, per calendar range — until a restart. **The library lists are kept warm**
  (`withKeptCache`, since 2026-10-15): Radarr, Sonarr and Jellyfin's admin lists (movies, series,
  first episodes, seasons, recent episodes, episode counts) are read at startup (`catalogueWarm.ts`)
  and re-read in the background once three quarters of their TTL has passed, so no opening waits for
  them (it used to: ~1.1 s of route after two quiet minutes, Jellyfin's movie list alone 0.8 s) and
  no value is ever older than its TTL — the freshness bound is unchanged. An invalidation re-reads at
  once; a list no route has read for a day stops being kept. **The cache's state lives on
  `globalThis`** (`Symbol.for("cine-app.serverCache")`): `instrumentation.ts` and the routes are
  bundled as separate entry points and the module existed in several copies — 8.65.4 kept warm a copy
  the movie catalogue route never read (940 ms measured in production). A module-level singleton
  written from `instrumentation.ts` and read by a route must do the same (`statusCron.ts`,
  `jellyfinBreaker.ts`) — and so must one written by a route and read by `src/proxy.ts`, which the build
  compiles with its own copy of every module it imports (`jellyfinToken.ts`, 29/10/2026). `withPersistentCache` values are not copied into
  the stale store; the disk is their fallback. Cache *projections* of TMDB answers (versioned keys:
  `search:person-credits:v3:`, `credits:v2:`), never whole responses — 75 MB of `kv_cache` was
  filmographies and credits nobody read past five fields. Consultation caches are pruned after 14
  days, the rest after 30 (`tmdb:titles` lives 14 days, spread). A process-lifetime memory keyed per title
  (`titleNames.ts`, `title-art.ts`) is an `LruMap` / `LruSet` (`src/lib/lruMap.ts`) — routes accept any TMDB id.
- `src/lib/db.ts` — SQLite through better-sqlite3, `migrate()` creating tables idempotently.
  **Every query is synchronous and holds the event loop.** Deletes over large tables are batched
  under a time budget for exactly that reason. The daily backup skips its startup run when today's
  file exists (its `VACUUM` blocked the loop ~630 ms after every deploy) and leaves regenerable
  caches out of the copy.

## Limits, accounts and visibility

**Per-account limits where one account could cost everyone:** search 120/min, watchlist ratings
30/min and 50 uncached titles per request (OMDb's daily quota is shared), MDBList 100 uncached lookups a day and 800
for the household (counted in `kv_cache`), « Ma liste » 120 writes/min and 2 000 titles, book bookmarks 300 writes/min
and 5 000 (`src/lib/listLimits.ts`), offline requests 120 per 10 min — and a *new* offline version is refused
(429 `offline-unfetched`) once the account's ready-but-unfetched copies pass `OFFLINE_SERVER_QUOTA_GB`, resuming an
existing one never is —, dialogue search 20/min and 3 s of search time/min on top of the 120 (`src/lib/repliques/searchLimit.ts`;
a 429 reads « too many searches », not a failure), `/api/player/title` 120/min and `/_next/image` 1 500/min
(`src/lib/readLimits.ts`, 429 + `Retry-After`; nine and five times the worst minute in seven weeks of the reverse
proxy's access log, the server's own poster prewarm not counted), a share link 20 live sessions
(`SHARE_MAX_LIVE_SESSIONS`: past it the least recently seen one closes and its Jellyfin device is revoked; entry is
never refused), player-log detail lines
400/hour (`start`/`stop`/`error`/`fallback`/`cast` always written). A Jellyseerr request from a
non-admin whose Jellyseerr identity cannot be resolved answers 503 — filed under the API key it
would be Jellyseerr's administrator's, auto-approved and outside quotas. `/api/jellyfin/image` with a
`tag` is `immutable` with `ETag: "<tag>"` and answers 304 before calling Jellyfin.

**The local account's notifications are filed apart** (DECISIONS §203.8, 11/12/2026): push subscriptions and
notification preferences of an admin session without a Jellyfin identity live under `local:<name>` (`pushAccountOf`,
`src/lib/pushAccountKey.ts` — Jellyfin forbids `:` in a user name); Jellyfin and share accounts keep their bare name.
Rows filed under the bare name before that are moved once, only when Jellyfin's user list proves no account carries
that name (`settleLocalPushAccount`, marker in `migrations_done`); a push addressed to the local account's bare name
(a request, a report) also reaches `local:` once moved (`pushKeysFor`). A route reading or writing the caller's
`push_subscriptions` / `notification_preferences` takes its key from `pushAccountReady(session)`.

**Blocked tags** (DECISIONS §54) are Jellyfin's parental control, applied to every catalogue-shaped
answer; the title's own routes (`radarr|sonarr/.../info`, `/api/player/title`) answer as if it did not
exist. New Jellyfin accounts receive `NEW_ACCOUNT_BLOCKED_TAGS` once (`src/lib/newAccountTags.ts`,
every 5 min, §56): the first pass only records existing accounts in `known_accounts`; administrators
are never touched; a recorded account is never modified again. **Since 11/12/2026 the whole Jellyfin policy counts**
(library folders, allowed tags, parental rating — DECISIONS §203.1), with one decision for lists, `accountViewOf` /
`hiddenByView` (`blockedTags.ts`), and one per item, `assertVisible` (`itemVisibility.ts`): **every route that serves
an item by id calls `assertVisible`**, and a hidden title answers exactly like an absent one, writing nothing upstream.

**One place per fact.** "Favorite" is Jellyfin's (`useJellyfinItemState`); "to watch" is local. A
second copy always diverges — a film finished on the TV read as unwatched here for weeks before that
was fixed. **"Watched" is the one deliberate exception** (DECISIONS §51): Jellyfin stays authoritative
for titles it holds, and `src/lib/watched.ts` keeps a per-account copy so a title watched elsewhere,
or gone from the library, stays watched — every write goes through `setWatched`, every reconciliation
through `syncWatched`, never a third path.
