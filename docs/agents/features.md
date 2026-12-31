# Optional features and sidecar services

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read the matching section before touching X-Ray, books, the chalet, subtitle sync or an AI feature.

## X-Ray library scheduler

**The X-Ray library scheduler analyses the whole library in the background** (DECISIONS §138,
« Le planificateur de la bibliothèque », `src/lib/xray/scheduler.ts`): three tiers — what accounts are
watching (films in progress, the next five episodes of each series in progress), arrivals of the last
14 days, then the rest newest first — dated by Radarr/Sonarr's import date, never Jellyfin's `DateCreated`
(the storage migration stamped 2 015 items with one day), and only files under `/media/movies/` or
`/media/tv/` (`isLibraryPath`, checked on the real path before every order — never downloads, seeds or
books). It feeds the service during playback too (since 10/11/2026, `scanWaitsForPlayback`: the service
yields the iGPU to a Jellyfin transcode and its container's `cpu_shares` sit below Jellyfin's;
`XRAY_SCAN_DURING_PLAYBACK=false` waits for §88's `mustWaitForPlayback` instead), in `low`, two items ahead at most, one tick per minute on `globalThis`;
state lives in `cine.db` (`scanStore.ts`). A file replaced at the same duration (± 1 s) is rebound
(`rebindIfSameDuration`), never re-analysed, and the player serves its old scenes. Progress and controls:
Configuration → Fonctions intelligentes → Acteurs à l'écran (`/api/admin/xray/scan`, admin only). Above tier 1, a tier 0 the admin
fills by hand (a film, or a whole series season by season — from that page only; the title sheet's « Analyser en
priorité » was removed on 13/11/2026): ordered `normal`, fed even during playback, animation still refused — but only while the
service's queue holds nothing but our own orders, so it never overtakes a viewer's. One item's TMDB or
Jellyfin error fails that item, never the queue; a failed library read backs off (15 min, 1 h, 6 h); with
every tier paused, or during playback with nothing forced, nothing is read; it never runs under `next dev`.
Within a tier a series goes in episode order, and a series whose plan is all done is relabelled once by the
service (its first episodes gain the whole series' memory; retried an hour later after a passing outage, 24/12/2026). The allowed folders are `XRAY_LIBRARY_ROOTS`
(`.env` only). The same page shows the quality of the names per series and resets a series' memory.

## Books

**Books are an option, off by default, kept apart from the cinema** (DECISIONS §127–§128, since
28/10/2026): `BOOKS_ENABLED`, `BOOKS_REQUESTS_ENABLED`, `BOOKS_GOOGLE_ENRICH` + `GOOGLE_BOOKS_API_KEY`.
Everything lives in `src/lib/books/`, `src/components/books/`, `/api/books/*` and the `/livres` page
(outside the `(player)` group). The cinema imports one light module (`BooksMode.tsx`), and books are a
*mode* in the address (`#livres=1`, `#livre=<id>&lire=1`, `#tous=…`), never a third value of `tab` —
widening `"movies" | "series"` would ripple through twenty places. Turned off, every books route answers
404 and no books code loads; `books-isolation.test.ts` fails otherwise.
- **One shared index** (`bookIndex.ts`): the library read once with the server key, kept on disk
  (`DATA_DIR/book-index.json`), prepared after the catalogue warm-up (`prewarm.ts`) and when the option is
  switched on, refreshed in the background. Each account gets a filtered view (`rights.ts`): its Jellyfin
  libraries and blocked tags; a session with no Jellyfin id that is not an admin sees nothing. A failed
  preparation goes to `server.log` — it once failed silently and every account paid the first build.
- **Jellyfin names the series after the parent folder**, so an author folder (Readarr/Bookshelf) or a pack
  folder became a « series ». Series and authors come from the EPUB's OPF (`epubMeta.ts`, read in the
  background, slowed — not stopped — while a film plays), never from folders. Duplicates of one book
  (same folded title and first author) are hidden in the index, not deleted: a seeding pack would
  re-download a deleted file. An EPUB that cannot be read (truncated zip, no OPF — `EpubDefectError`, `failed = 2` in `book_meta`)
  is hidden the same way while that file stays (same `Etag`), re-read after a week or as soon as it changes; a
  transient failure (Jellyfin unreachable) is not a defect and hides nothing.
- **The reader** is foliate-js, vendored in `src/lib/books/foliate/` (outside the lint). EPUB content is
  untrusted: sanitized, chapter frames without `allow-scripts`, and the `/livres` page's own CSP
  (`frame-src blob:`, nothing external). That page opens in a same-origin frame laid over the cinema
  (`ReaderFrame.tsx`, messages checked in `readerFrame.ts`), so closing a book reloads nothing; the global
  CSP gained only `frame-src 'self'` for it. `tools/livres-securite/` opens a trapped EPUB in Chromium,
  Firefox and WebKit, standalone and framed — run it after touching the reader, its CSP or the sanitizer.
- **Google Books** (`googleBooks.ts`) only fills what is missing, one request every two seconds, 900 a day counted on Google's own day (midnight Pacific time),
  key in the `X-Goog-Api-Key` header. Measured on 28/10/2026: its field operators (`intitle:`, `inauthor:`,
  `isbn:`) return nothing with a key, so queries are free text and the right edition is picked among
  twenty candidates by title, author, tome and language; a summary is only taken in the book's own
  language. Rules carry a version (`RULES_VERSION`): bumping it re-evaluates what an older rule filled.
- **Logs**: `docker logs` carries `[livres]` lines (index prepared, Google Books passes); `server.log`
  carries `books/meta` (unreadable EPUBs), `books/file` (Jellyfin refusing a download) and
  `component:BookReader` (why a book did not open). `data/logs/lectures.log` (`eventLogs.ts`, since
  29/10/2026, §129) has one `séance` line per reading session (visible time, progress, pages, device,
  `offline`/`lateByMs`) plus `terminé` / `retiré`; Activity → « Lectures » reads it with `book_progress`.
- **Per account** (§129): reader settings per account × device type (`book_reader_prefs`,
  `readerPrefsStore.ts` — a type with none takes the account's latest; the device keeps a local copy);
  the reading list `book_list` (`readingList.ts`, « À lire » in Ma liste through `BooksMode`, kept on finish like a watched film).

## The chalet's rooms

**The chalet's rooms are a sidecar service, off by default** (DECISIONS §146, since 11/11/2026): `laterna-salons`
(`salons/`, Node 26 + WebSocket, its own Dockerfile, tests, CI and deployment guide `salons/docs/DEPLOIEMENT.md`,
outside the app's typecheck, lint and tests) carries Immersion multiplayer — rooms, shared lamps/door/fire/music,
the shared TV, presence and avatars, chat and « Devine le film » (`immersion/docs/MULTIJOUEUR.md`). Browsers only ever open
`/api/salons/ws` **on Laterna's own address**; `server-boot/salonsRelay.mjs` (installed by `boot.mjs` before Next)
relays that upgrade to `SALONS_URL` on the Docker network — no reverse-proxy change, no published port. Entry is a
five-minute pass signed with the shared `SALONS_KEY` (`GET /api/salons/pass`, always 200, `{ available: false }` when
off for that session, share links included); the format lives in `src/lib/salons/pass.ts` and `salons/src/pass.ts`,
held together by a shared test vector. The protocol is one file, `salons/src/protocol.ts`, imported as-is by the
chalet; `.dockerignore` lets in only it, `quiz.ts` and `tv.ts` (the quiz engine and the shared TV, also imported by
the chalet), `seal.ts` (imported by the app) and `pass.ts`. What crosses players' hands is sealed or signed with
`SALONS_KEY` by purpose (`seal.ts`): a quiz's answers (the app seals, the service opens), the room's roster and a
game's result (the service signs, the app records only those), and the right to put a title on the shared TV (the
app signs it after checking that **every** member present can see it — `/api/salons/titre`). Without the service,
the chalet and its games stay single-player. Settings: Configuration → Connections → « Salons du chalet ».

## Actors on screen

**Actors on screen are a sidecar service, off by default** (DECISIONS §138, since 09/11/2026):
`laterna-xray` (its code under `xray/`, its own image, outside the gate) recognises actors scene by
scene; Laterna only commands and reads it (`src/lib/clients/xray.ts`, `src/lib/xray/`), behind
`XRAY_ENABLED` + `XRAY_URL` + `XRAY_API_KEY` (address and key in Configuration → Connections, the audience in
Configuration → Smart features → Actors on screen, DECISIONS §142). The trigger is the player
log's `start` line — the only one all three players send, with the item and the position: the item
goes out `high` from there, the next episode `normal`, fire-and-forget, one order per item. The player's
read, `GET /api/player/xray/[itemId]`, answers 200 with `scenes: []` and a `status` for every absence —
a title hidden from the account reads exactly like one never analysed. `XRAY_ENABLED` is an audience
(`off` / `admins` / `tous`, `featureAudience.ts`). The viewer screens: the « À l'écran » row of
`PlayerControls` (`PlayerOnScreen`, with the controls in play and pause; scenes read once per item, the
current one found in memory) and the person panel (`AskPanel` + `AskPersonHeader`: TMDB facts through
`src/lib/tmdbPerson.ts`, the cinema's own person path). Since 13/11/2026 the row is **hidden by default** (§151): a round button left of the title opens it and turns into a cross (also a touch swipe up/down, or I), the choice lasting the session (`onScreenSession.ts`). **No mask or `background-clip: text` on anything that
carries `backdrop-filter` children** — on iOS it left the row and panel unpainted (DECISIONS §138, 10.29.1).
Usage is measured without a line of its own: the session's `stop` carries `xray: "s3 t2 p2"` (scenes where the row
showed someone, actor taps, people tapped — `src/lib/xrayUsage.ts`, absent when the option is not offered), and
Activity's « Acteurs à l'écran, questions et « Jusqu'ici » » fold reads it with `recherche.log` (`activity/aiUsage.ts`).
A session's order only reaches the service for a title the account can see (`assertVisible`), inside the library
roots, and never for animation the plan excluded (11/11/2026).
`xrayAvailable` / `askAvailable` / `askPersonAvailable` / `sofarAvailable` are read from the public config
with `followOnlyOptions` and absent from the player fingerprints' doubles: the fingerprints must not change
when touching these features.

## Subtitles and scenes

**Subtitle sync is measured on request and corrected at display** (DECISIONS §141, since 10/11/2026):
Configuration → Fonctions intelligentes → Synchro des sous-titres asks `laterna-xray` (`POST /subsync/jobs`, `xray/app/subsync.py`) whether
each text subtitle lands on the speech (offset, drift, verdict); nothing is measured unless an admin clicks
« Scanner », nothing applied unless « Recaler », the library scheduler never triggers it, and no media or
subtitle file is ever written — corrections live in `subtitle_sync` (`cine.db`), keyed by the file's Jellyfin
`ETag` (another version is stale, never applied). The native player gets them in the `direct` description (no
extra request; `cueLookupTime` in `src/lib/subtitleSync.ts`, identical arithmetic at scale 1, so the player
fingerprints do not move); the server player and downloads get a WebVTT rewritten by the subtitle route when the
address carries `&sync=`. Image subtitles are out of scope.

**« Revenir au début de la scène » ships off, marked « Lab bêta »** (DECISIONS §143, `SCENE_RESTART_ENABLED`, audience, default `off`;
the card carries `lab` in `CONFIG_LAYOUT` — a blind pass on 24 unseen titles covered ~1.5 % of resumes and found a
too-early target, so it stays off and nothing else reads `cut`).
On a resume after ≥ 4 h, a button offers for 8 s to go back to the start of the current scene — only to a *real*
scene start, which the service decides per boundary (`xray/app/scenecuts.py`: `entry` and `cut {ok, why}` on
`/scenes`, an authored chapter, a fade to black (since `CUTS_VERSION` 3) or colours **and** people changing, never mid-dialogue, and since `CUTS_VERSION` 2
never beside a scene under 40 s, without a line in the next minute or with less than 1.5 s of silence at the cut;
`pauses`, the ≥ 5 s silences, per scene; rules apply at read time, the stored measures carry `BOUNDS_VERSION`, so a
rule change needs no backfill; `RESULT_VERSION` untouched, existing scenes and people byte-identical). Laterna goes
back 20 to 90 s, never to `début`/`après-saut`, never across a refused boundary or a 5 s pause. Its one decision is
`decideSceneRestart` (`src/lib/sceneRestart.ts`), run by `useSceneRestart` in `PlayerControls` on the scenes « À
l'écran » already read, once per session across rebuilds and handovers (`sceneRestartSession.ts`, last play from
`playback-state`'s `lastPlayedAt`, frozen at open). Off, nothing is shown but the `stop` line carries
`sceneRestart: "aurait-proposé" | "non:<raison>"` — read that before turning it on. On: `proposé:<issue>` and one
`debut-scene` line per session. Without X-Ray offered, nothing at all; the fingerprints do not move.

**A replayed passage is subtitled for a moment** (DECISIONS §150, since 13/11/2026, for everyone, no setting): a
−10 s while playing, with no full subtitle on screen, shows the passage in a full text track — the language of the
forced track on screen, else of the audio, else of the account — until 2 s past where the first rewind started, then
gives back the previous display. Never a choice (no preference, no `subtitleSwitches`): each player draws it on a lane
of its own (`showReplay` natively, `<track>` modes on the server player, the kept file offline); rules in
`src/lib/replaySubtitles.ts`, trigger and pill in `useReplaySubtitles`. The `stop` line carries `replaySubs: "a2 g1"`
(shown, kept) only once one has appeared, so the existing fingerprints do not move.

## Immersion

**The « Immersion » mode is a separate project the app only serves** (DECISIONS §144, since 10/11/2026):
`immersion/` at the root — its own `package.json`, Vite build (a `Dockerfile` stage copies `dist` to
`immersion-dist`), Playwright tests and journal (`immersion/PROGRESS.md`, read it before touching anything
there) — excluded from the app's typecheck, lint and tests like `streamdeck-plugin`. A first-person 3D chalet
whose televisions play the library; mouse and keyboard, or touch (phone in landscape) since 11/11/2026. The app's whole share: searching exactly `immersion` adds one
poster, « Le Chalet », to the results (`src/lib/immersionTrigger.ts`, one caller, `PlayerSearchPanel`); the page
is served at `/immersion` and its files under `/api/immersion/*` (`src/lib/immersionFiles.ts`) — under `/api/`
because the service worker caches every other non-image GET forever — both behind the proxy like any address.
It plays through the server player's negotiation (`POST /api/jellyfin/playback/start`, stereo only, server-side
HDR → SDR for HDR files; an audio track change renegotiates with `audioStreamIndex`, text subtitles come from the
server player's subtitle route), sends `stop` on every exit, and its `player.log` lines carry `player: "immersion"`,
which the activity page recognises and keeps out of the file-or-device diagnosis. Its « Mesurer » button writes
one `kind: "immersion-bench"` line per pass to `startup.log` through `/api/viewport-diag` (average fps, 1 % low,
the GPU the browser names, the resolution actually rendered). The player fingerprints do not know it.

## AI features

**AI features share one provider, one key and one monthly ceiling** (DECISIONS §135, §137, §139, §140):
generated subtitles, description search, « Précédemment », questions about a title or a person, « Jusqu'ici »
— Anthropic, OpenAI, Google or OpenRouter (`subtitleGen/providers/`), every call written to `ai_spend_days` /
`subtitle_gen_spend` at the model's price (`recordAiSpend`, interrupted calls included), and
`aiBudgetReached` stops each one cleanly. Only Claude Haiku has been measured on a bench. The rules live
server-side (`src/lib/ask/`): the sources contain only what the account has watched, and `AnswerGate`
withholds, word by word, any name the sources do not contain, backstage words and player times, and
strips Markdown.
« Jusqu'ici » texts are keyed by a SHA-256 of exactly what is sent (model, `SOFAR_VERSION`, prompt, message):
the key follows the prompt and the message by itself, so **bump `SOFAR_VERSION` when anything else that shaped
a kept text changes** (the filters, a rule of the cut), or texts written under the old rules are served; its cut
(`sofarCut.ts`) is shared by client and server and must stay identical on both — so it reads only what both
hold (the scenes and their people), never server-only data such as named lines or past summaries. `ASK_ENABLED`,
`ASK_PERSON_ENABLED`, `SOFAR_ENABLED` are audiences (the last two follow the first when empty); share links
get no AI feature whatever they say (`aiAudienceAllows`).

## Lumen serveur (archived)

**Lumen serveur — the same remuxer run by the server and served as HLS to Safari — is archived** (17/11/2026,
DECISIONS §196; its last state is the tag `lumen-serveur-final-2026-11-17`, its design and measurements stay in
`docs/archives/lumen-serveur/`). Every file plays through Lumen client (MediaSource) on every engine, and casting stays on
the Jellyfin server player. Its two surviving gestures live in Lumen client: the audio output kept awake during a
pause on iPhone/iPad (`audioKeepAwake.ts`) and the reopen at the next keyframe after a repeated loss. Every old
`/api/lumen/*` address answers **410** `lumen-archive` from one catch-all route, without a session — never a burst of
404s from a stale tab or a television.
