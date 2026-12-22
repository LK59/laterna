# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A self-hosted front end for one household's media server. It presents a Netflix-shaped browsing
experience over a Radarr / Sonarr / Jellyfin / Jellyseerr / qBittorrent / Bazarr / Jackett stack,
plays films in the browser through its own remuxing player, and gives the administrator a second
interface for running the stack itself. Next.js 16 (App Router) + React 19, TypeScript, Tailwind 4,
SQLite. One container, deployed by `docker compose`, image published to GHCR.

The app is called **Laterna**, its player engine **Lumen** (`APP_NAME` / `ENGINE_NAME`, `appBuild.ts`;
DECISIONS §118). It was called CineApp until 10.0: the repository, the image, the container, the
package and every key stored on a device or in `data/` (`cine:*`, `cine-reprise-2`, `cine.db`, the
session cookie) keep the old name on purpose — renaming them would sign everyone out or wipe their
devices. Jellyfin knows the app as « Laterna » / « Lumen by Laterna », and the old client names
(« CineApp », « CineEngine By CineApp ») are accepted forever in one place (`playbackClients.ts`),
since a device registered before the rename keeps its name until it signs in again.

| | Address | Audience |
|---|---|---|
| Cinema | `/` — route group `(player)` | Every Jellyfin account |
| Management | `/gestion` — route group `(dashboard)` | Admin only |

There are two household roles, `admin` and `user`, and a third for share links, `share`
(DECISIONS.md §112: one film or one series, a password, an end date). Permissions are never enforced
by the interface: `src/proxy.ts` refuses every write a `user` should not make, whatever the screen
shows, and sends every `share` session to `shareGate` (`src/lib/share/gate.ts`), a closed list where
each route's item is checked against the shared title — anything not listed does not exist for it.
Hiding the management button is presentation, not security.

## Commands

**There is no Node or npm on this host.** Everything runs through Docker.

```sh
# Iterate — hot reload against the working tree. Port 3001 is published on loopback only
# (`DEV_BIND` in .env changes that); the reverse proxy reaches cine-app-dev:3000 over the Docker
# network, or use `ssh -L 3001:localhost:3001 <server>`.
# Runs alongside production; does not rebuild the image.
docker compose -f docker-compose.dev.yml up

# The gate — identical to CI's verify job. Run it before every commit.
docker run --rm -v "$PWD":/app -w /app node:26-alpine sh -c \
  'set -e; npm run typecheck; npm run lint -- --max-warnings=0; npm test'

# One test file
docker run --rm -v "$PWD":/app -w /app node:26-alpine npx vitest run src/__tests__/<file>

# Deploy (the Dockerfile runs the tests before building). BUILD_REF names the build in the logs'
# `build` field: the short commit, `-dirty` if tracked files differ; without it, a timestamp.
# The prune keeps BuildKit's cache bounded: each build still adds ~0.5 GB (compile, test, final
# layers), and nothing else ever removes it.
BUILD_REF=$(tools/build-ref.sh) docker compose build && docker compose up -d && docker builder prune -f --max-used-space 15GB
# When the gate just passed on exactly this commit (no tracked file modified), the build may skip
# its own run of the suite: add `--build-arg SKIP_TESTS=1` (`docker build`) — CI's publish job does.
```

- **Read the gate's exit status before committing.** `set -e` and no pipes: `npm test | grep` swallows the exit code, and a
  red test has been pushed that way before.
- **Never `git stash` in a worktree**: `refs/stash` is shared by every worktree, and two sessions popped each other's work.
  Copy the file instead (`git show HEAD:f > f`).
- **Two TypeScripts, on purpose**: `tsc` is TypeScript 7, the package named `typescript` is the 6 compatibility package that
  typescript-eslint and `next build` import. The code passes both.
- Upgrading `better-sqlite3` or `unrs-resolver` also means approving the version in `allowScripts`. After upgrading an ESLint
  plugin, delete `node_modules/.cache/eslint/`. Before any Next upgrade, run `tools/compression-reelle/run.sh`.
- Tests run in `node`; a component test opts into jsdom with `// @vitest-environment jsdom` on its first line. Never set `TZ`
  in a test. A file that empties or rewrites whole tables gives itself its own `DATA_DIR`.
- **A second copy of the app acts on the real services** (DECISIONS §145) unless started with `CINE_BACKGROUND_JOBS=off`.
- **A player refactor needs both nets**: the behaviour fingerprints (`src/__tests__/empreinte/`) and the real-browser bench
  (`tools/regress-lecteur/`, on an otherwise quiet machine).
- **Diagnose against the running container rather than reasoning in the dark**: `docker exec cine-app node -e '...'` has every
  service URL and key in its environment, and `data/logs/` says what each viewer's player reported.

## Read before touching

This file carries what applies to every session. The rest — mechanisms, measurements, the symptom behind each rule — was moved
word for word on 22/12/2026. **Open the matching document before working in its area; the summaries below do not replace it.**

| Before touching | Read |
|---|---|
| Dependencies, the test setup, a bench | [`docs/agents/testing.md`](docs/agents/testing.md) |
| `data/logs/*`, a diagnosis, a new log line or field | [`docs/agents/logs.md`](docs/agents/logs.md) |
| `src/proxy.ts`, `server-boot/`, an API route, a cache, a limit, accounts | [`docs/agents/server.md`](docs/agents/server.md) |
| The catalogue, SWR, navigation, a sheet or panel, `public/sw.js` | [`docs/agents/cinema.md`](docs/agents/cinema.md) |
| `src/lib/webcodecs/`, a player host, tracks, audio, buffers | [`docs/agents/player.md`](docs/agents/player.md), then [`DOC-TECH.md`](DOC-TECH.md) and [`docs/cycle-de-vie-lecteur.md`](docs/cycle-de-vie-lecteur.md) |
| X-Ray, books, chalet and rooms, subtitle sync, scene restart, AI | [`docs/agents/features.md`](docs/agents/features.md) |
| Any rule made in several places | its section of [`DECISIONS.md`](DECISIONS.md) — 1 MB: `grep -n '^## ' DECISIONS.md`, then read that section only |

A new rule goes to the document of its area; it enters this file only if breaking it is possible from anywhere in the code.

## Architecture in short

**Server** (`docs/agents/server.md`)
- **`src/proxy.ts` is the single gate**: sessions, the guest write whitelist, `ADMIN_ONLY_READS`, `ADMIN_ONLY_PAGES`, cross-site
  writes. It is the only emitter of `x-session-expired: 1`, except `/api/reports*`, which is outside its matcher and checks
  itself. A new read route is a decision: list it in `proxy-user-reads-inventory.test.ts` or gate it.
- **Every route that serves an item by id calls `assertVisible`**; a hidden title answers exactly like an absent one.
- **A route never writes `Content-Encoding` or `Content-Length` itself** (§131): markers through `responseFraming.ts`.
- **An expected absence is never a 404** on a route called per item, and no page bursts more than ~40 distinct names: the
  firewall in front bans the viewer. Answer 204. Every `<Link>` carries `prefetch={false}`.
- **An upstream error goes through `upstreamErrorResponse`**; Jellyfin is authenticated only in `jellyfinAuth.ts`; a password
  reaches Jellyfin only after `reserveLoginAttempts`; the stream relay serves only the shapes of `classifyStreamPath`.
- An inline `<script>` carries `nonce={nonce}` (§204). A file served without a session is listed in `ACTIFS_PUBLICS`, twice.
- **API routes are thin**; logic lives in `src/lib`, upstream services in `src/lib/clients/*`, behind `server-cache.ts`
  (`cachedMovies` / `cachedSeries`). Keep projections of TMDB answers, never whole responses.
- **The cache's state lives on `globalThis`**: `instrumentation.ts`, the routes and the proxy each get their own copy of a
  module, so a singleton shared between them must too.
- **Every SQLite query is synchronous and holds the event loop**: batch large deletes under a time budget.
- A log line a browser can trigger needs `maxLineBytes` and a `quota` (§203.6). A background task sits behind `if (jobs)`.
- **A file from elsewhere dictates neither the size nor the count** (§203.7): parsers are capped, no `X[^Y]*Y` regex on its text.

**Cinema** (`docs/agents/cinema.md`)
- **One place per fact**: "Favorite" is Jellyfin's, "to watch" is local; "watched" goes through `setWatched` / `syncWatched` only.
- Navigation lives in the URL hash (`cinemaRoute.ts`); `cinemaClose` is the only way out of a sheet.
- **SWR is paused while a film fills the screen**: a paused query is dropped, not deferred, and one the player needs in order to
  exist carries `playerBootstrapOptions`.
- **`mutate(key)` revalidates only through the first hook registered** (`revalidators[0]`): a follower still carries the fetcher,
  with `followOnlyOptions`.
- **Only `/api/jellyfin/resume` and `/api/cinema/next-up` revalidate on focus.** Changing the kept responses' types bumps
  `PERSISTED_CACHE_SCHEMA`.

**Player** (`docs/agents/player.md`)
- One local path — remux → native `<video>` — and the Jellyfin server player when it cannot carry a file. **A refusal is a named
  error**; keep the strings exact, the activity page groups by them.
- **Every audio track change rebuilds the player**; the track is chosen before the pipeline is built.
- The WebAssembly decoders are committed and rebuilt by `tools/*-wasm/build.sh`; an FFmpeg change ships only with its benches.
- Track names are written once, in `trackLabel.ts`. A Matroska track with no `Language` element is English.
- **The channel count does not name the layout**, and channel order is never settled by reasoning: measure against ffmpeg, then
  listen on each browser.
- **A pathological file is the normal case here.** Test player changes against `The Exorcist (1973)` before believing them.

**Options and sidecars** (`docs/agents/features.md`): X-Ray (`xray/`), rooms (`salons/`), Immersion (`immersion/`), the Stream Deck
plugin and books are off by default or separate projects; turned off, their code does not load. AI features share one provider,
one key and one monthly ceiling (`recordAiSpend`, `aiBudgetReached`). Lumen serveur is archived (§196).

## Conventions

**Comments carry the why and the original symptom.** 17% of source lines are comments, and they are
how a decision's history survives. Match that density; a comment restating the code is worse than
none.

**The same decision is made in several places, and they drift.** `CinemaClient.tsx` /
`mobile/CinemaMobileClient.tsx`, `CinemaMovieDetail` / `CinemaMobileDetail`. A fix on one side is
half a fix — and a guard present on one side and missing on the other has cost five failed attempts
at a single bug. Better than fixing both: give them one shared function so they cannot diverge again.
**`DECISIONS.md` is the register of these decisions** — for each: the rule, the one function that
carries it, its callers, its tests, and what differs *on purpose*. Look a decision up there before
touching it; add one there when you find it. `decisions-partagees.test.ts` fails if a copy comes
back.

Having two interfaces is not the debt — desktop and mobile are genuinely different products here
(focus-following hero and arrow-key grid on one side, flick rows and inline hero actions on the
other), and merging them would spoil both. The debt is duplicated *decisions*, and the axis is not
screen size: a resume fix landed in the movie sheet and its mobile twin, and missed
`CinemaSeriesDetail` — film versus series, not mobile versus desktop. Count the places that make
the decision, not the layouts.

**`resumeAt: 0` means "from the beginning"; omitting it means "ask the server".** They are not
interchangeable, and treating them as such cost two opposite bugs in one day. The old server-side
player only honoured a truthy value, so callers took the habit of leaving the field out to restart;
the native player reads `session.resumeAt ?? playbackState?.resumeSeconds`, where an absent field
names exactly the position you wanted to discard. Every caller that knows the position passes a
number — zero included. Absence is reserved for a caller that genuinely does not know yet
(`resumeKnown` on `PlayButton`), and it defers to the server rather than asserting a start.

**Ask the browser, never a list.** `MediaSource.isTypeSupported`, real `SourceBuffer` probes,
`AudioEncoder.isConfigSupported`. But ask the question you actually mean:
`canPlayType("application/vnd.apple.mpegurl")` answers "can you play HLS", not "are you WebKit" —
Chrome on Android says yes to the first and no to the second. `isWebKitEngine` is for engine
defects; probes are for capabilities.

**Anything written into an MP4 box that a reader may compare against another box must come from the
file, not a constant.** Chrome rejects a whole init segment over a FLAC sample size that disagrees
with STREAMINFO; Safari does not check. The forgiving browser is not the specification.

**A check that runs on someone else's error path must not become the error.** Detection that threw
replaced the server's real message on screen; reconciliation that threw made a live subscription
read as off. Both now sit in their own guard.

**The React Compiler lint is enforced at zero warnings** — no `setState` in an effect body, no
writes to outer variables during render, no ref mutation during render. Existing
`eslint-disable-next-line` comments are deliberate and each is explained.

**i18n covers `fr`, `en`, `es`, `de`**; a key must exist in all four. Displayed strings never use
infrastructure vocabulary ("dashboard", "tableau de bord", "stack") — a test enforces this over the
dictionaries' values.

## The sheet lifecycle

The six pieces and the poster morph are described in `docs/agents/cinema.md`. Four rules, each of which cost a real failure:

1. **A different title is a different sheet.** Give it a `key`. A reused instance freezes
   `arrivedByBack`, keeps the previous title's scroll and focus, and lets a close started before
   the swap land on the screen after it.
2. **A screen on its way out has no opinion.** No key handler, no pointer events. Two panels are
   mounted during a switch, and both listening to Escape stepped back twice on one key.
3. **A gesture never outlives its element.** Capture through `usePointerCapture`, which releases
   on unmount — a capture held by a detached node stops WebKit routing pointers to the page at
   all: everything painted, nothing responding.
4. **Closing is a request, not a fact.** The address changes a tick later, so nothing may assume
   it already has.

## Do not change these without a reason

- **The reverse proxy.** It is shared with other sites on the same host. The dev stack exists
  on its own port precisely so it never has to be touched.
- **Media files.** `/mnt/media/video` is mounted read-only and belongs to Radarr/Sonarr. Anything
  writing there goes through them.
- **The WebKit reload in `changeAudio`** (`PlayerHost.tsx`): WebKit cannot open a second HLS session in one page.
- **The rebuild on every audio track change**: no live buffer ever changes track (`docs/agents/player.md`).
- **`CACHE_NAME` in `public/sw.js`**: bumping it evicts every cached asset for every installed PWA (`docs/agents/cinema.md`).
- **`SESSION_SECRET`.** Startup exits on the default value rather than warning — a forged admin
  session is not a log line. The check runs in `server-boot/boot.mjs` before the server is imported
  (rules in `server-boot/startupChecks.mjs`, re-exported by `src/lib/sessionSecret.ts`): thrown from
  `instrumentation.ts` alone, Next caught it and the container stayed "Up" answering 500.

## Deployment

**Configuration is read app setting → `.env` → default** (DECISIONS.md §48): `config.ts` fields are
getters, and every client rereads its address and key per call — never copy a `config.*` value into a
module-level constant. A fresh install needs no `.env`: secrets are generated into
`data/config/secrets.json`, and a first-launch assistant (`/setup`, gated by the proxy until its flag
is set) creates the admin account and asks for Jellyfin, TMDB and Radarr/Sonarr. Existing installs
configured through `.env` are detected and skip it. The minimal compose is `docker-compose.example.yml`;
the annotated one is `docker-compose.advanced.yml`.

`RUNBOOK.private.md` has the operator's checklist. Push to `main` publishes the image's **`edge`** channel (`:edge`, `:<sha>`), whose
first job is the same verify workflow. `./data:/app/data` is the only writable volume — SQLite,
the image cache, and the player log all live there. Never commit `.env`, `data/`, or `*.db*`.
Behind a reverse proxy, set `TRUSTED_PROXIES` (deployment option, `.env`) to the proxy's container
name.

**Two channels: production follows `main`, the public follows releases** (since 19/11/2026,
`.github/workflows/docker.yml`). The household's production is built on this host from `main` and
deployed as before, as often as needed. A push to `main` publishes only `ghcr.io/lk59/{laterna,cine-app}:edge`
(and `:<sha>`) — never `:latest`. **A GitHub release is what reaches other installations**: publishing one
(`gh release create vX.Y.Z --target main --latest`, the tag on a commit that contains the current
workflow) builds that commit and tags it `:X.Y.Z`, `:X.Y`, `:stable` and `:latest`, under both image
names. Cut a release only once a version has run in production for a few days without regressions
(the player log's fallbacks, `server.log`), with notes in English drawn from the versions it gathers;
releases are spaced, deployments are not. A release whose tag points at a commit older than this
workflow builds nothing (GitHub runs the workflow file of the tagged commit).

**Before each deployment, the version in `package.json` is chosen by the weight of what ships** —
major for a redesign, minor for new features or a batch of behaviour changes, patch for fixes
only — in a commit of its own. It is the only source: `APP_VERSION` / `displayVersion`
(`src/lib/appBuild.ts`) show it iOS-style (« 8.1 », « 8.1.1 ») next to the commit, send it to
Jellyfin as the client version, and write it beside `build` on every player line.
