# The cinema: navigation, data freshness, sheets

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read before touching the catalogue, SWR, a sheet, a panel or the service worker.

## Navigation

**Cinema navigation lives in the URL hash** (`src/lib/cinemaRoute.ts`): open sheet, tab, panels.
`cinemaClose` goes through `history.back()`, and each entry records what it covers, so a sheet
stays drawn under the one above it.

## Data freshness

- **Background traffic during a film was measured and trimmed (2026-10-08)** — about 780 small
  requests an hour, one every 4.6 s, kept the radio awake between `MemoryReserve` bursts. The
  progress heartbeat now beats every 60 s while paused, and its response carries the maintenance
  state (`noteMaintenanceState`). **Since 2026-10-13 (DECISIONS §84)** it beats every 30 s while
  playing without events — pause, resume, seeks (watched every second, no network), track changes
  (`reportNow`), hiding the page, closing, the next episode and the network coming back still go at
  once — and it carries presence too (`recordPlaybackBeat`): while a beat succeeded in the last 90 s
  (`progressBeat.ts`), `PresencePinger`'s minute and `useMaintenance`'s poll are silent during a film
  and resume on their own if it stops (outside a film: 15 s maintenance, 60 s presence, unchanged).
  Measured on 13/10: ~59 player-log posts and ~320 heartbeats an hour of film, plus 73 presence and
  60 maintenance requests.
  **Trickplay tiles stay prewarmed automatically** (`PlayerControls`): fetching them on the
  first touch of the seek bar saved ~2.4 MB per opening and left one to two seconds without a
  preview — it was reverted the same day; do not try it again without a better idea. **Since
  2026-10-15 they start after the first picture** (`playing`, or `readyState` ≥ 3 outside a seek),
  the tile covering the position first, then the nearest ones one request at a time: all at the
  mount, nine tiles (≈ 7 MB) held a 2 Mb/s link for 26 s ahead of the film's own init segment.
- **SWR is paused while a film fills the screen** (`isPaused: isWatchingFullScreen`). Two
  consequences, each of which has caused an outage: a query the player needs *in order to exist*
  must carry `playerBootstrapOptions`, or the film taking the screen prevents learning how to play
  it; and a paused query is **dropped, not deferred** — SWR never replays it, so
  `PlaybackProvider` re-asks for every key left with neither data nor error when the screen comes
  back.
- **`mutate(key)` revalidates through the first hook registered on that key, and only that one**
  (`revalidators[0]` in SWR). A hook that merely follows a list must still carry the fetcher, with
  `followOnlyOptions` so it never fetches on its own: `useResumeCache` followed "Reprendre" with a
  `null` fetcher, mounted before the cinema, and every refresh after playback became a no-op —
  the home row kept the old time remaining while the sheet was right.
- **Only `/api/jellyfin/resume` and `/api/cinema/next-up` revalidate on focus** (`liveFeedOptions`).
  Apart from SWR's focus, a return to the foreground also re-reads the open sheet's state
  (`revalidateWatchState`, `freshLists.ts`, 24/12/2026, DECISIONS §27); a tab change does not.
  The rest of the catalogue is deliberately frozen — but **not because it is heavy**. Measured on
  2026-09-20 over 720 films: 623 KB raw, **118 KB gzipped**, of which the synopses alone are 76%
  of the compressed size (without them it is 28 KB, since URLs and repeated structure compress to
  nothing while prose does not). The number to quote is the compressed one; an earlier note said
  "1.4 MB" and that raw figure made the payload look like a bottleneck it is not. It is half the
  JavaScript bundle. Remeasured on 2026-10-15 over 812 films, with taglines, trailers and cast added (§55):
  1 MB raw, 381 KB gzip, **297 KB brotli** — `respondPrepared` serves brotli (quality 11,
  computed once per version off the main thread, gzip until it is ready), labelled through the
  `x-cine-encoding` marker since Next 16.4.5 (see "A route never writes `Content-Encoding`"). The opening's wait on an
  iPhone was not the size, though: the catalogue request left ~1 s after the code started (the
  `<link rel="preload">` was off on WebKit, which downloaded it twice) and then took ~0.3 s
  (`routes` in startup.log). **Since 8.65.3 the catalogue, « Reprendre » and « À suivre » leave with
  the HTML on every engine** (`earlyFetch.ts`): an inline script in the `(player)` layout starts the
  three bare `fetch`es, and `fetcher` / `cinemaFetcher` take theirs once (`fetchOrEarly`) — our code
  pairs them, not the browser, so one request per address. Not on a page reloaded to reopen a film;
  not taken past 20 s. A pressed poster's logo is decoded at the press, like its backdrop
  (`prefetchTitleSheet`, 15/10/2026). The freeze is about not re-asking a question whose answer changes daily, not
  about bytes — and splitting the catalogue into a "first screen" payload would buy nothing.
  **Since 2026-10-15 (DECISIONS §96) the two catalogues are re-read on return to the foreground
  once the last successful read is 15 min old** (`useCatalogueRefresh`, `catalogueRefresh.ts`) —
  not through SWR's focus revalidation: a hand-sent `If-None-Match` gets a real 304 that touches
  nothing, never during a film or under the full grid (re-checked when they close), one request at
  a time; a `stale` fallback (§92) older than the held catalogue only lends its marks. Rows show the
  change through `useCatalogueRow` (arrival settles, departure fades, nothing moves under a finger,
  a scroll or focus); an open sheet on a removed title stays and its Play says so (`useRetainedTitle`).
  **Since 28/12/2026 (DECISIONS §211) an arrival does not wait for those 15 minutes**: `/api/maintenance` carries
  `library`, an opaque version; when it changes, `libraryArrival.ts` marks both catalogues due and they are re-read
  through the same conditional request, under the same prohibitions (never during a film or under the grid).
  Since 2026-10-08 the catalogue also carries what a sheet and the desktop banner used to fetch
  per title (DECISIONS §55): `tagline`, `trailerKey`, `castNames` (from the same TMDB call as the
  translations, `append_to_response=translations,videos,credits`), and for series `episodeRuntime`,
  `firstEpisode`, `seasonCount` (one Jellyfin call each for the whole library). An absent field means
  "not known yet" (the sheet falls back to its description, with the late fade); `""`/`null` means
  "none". Any change to these types bumps `PERSISTED_CACHE_SCHEMA` — `persistentCache-schema.test.ts`
  prints the fingerprint to record. A guessed target (`firstEpisode`) is never launched as-is: a press
  before the server's answer waits for it (`useQueuedPlay`, `waitForServer` on `PlayButton`).
- **Closing the player leaves four views stale, and it revalidates all four**
  (`refreshAfterPlayback`): the resume feed, next-up, the title's own progress, and — through a key
  filter, since a close only knows the *episode* id — every series episode list. It waits for two
  things first, and neither is optional: the stop report, or it re-reads the value it meant to
  replace; and the screen being free, because a paused SWR query is dropped, not deferred.
- **A TMDB or person sheet covers the library stack, it does not replace it** — keep the stack
  rendered and inert. And a sheet is never behind itself: a discover push keeps the current `film`
  in the address.
- **Sheets and panels leave through `useDelayedClose`**, which holds the address for the length of
  the animation. Anything closing by changing the route directly cuts its own animation short.

## Trailers

The app plays its own copy (DECISIONS §218): `/api/cinema/trailer/<item>/ready` fetches and analyses it, then the same path
without `/ready` serves the bytes by range. Two players share that answer: `TrailerModal` (the popup, under the film's
`PlayerControls` in `trailer` mode) and `HeroTrailer` (the desktop banner). Subtitles come from a route of their own (`/subtitles`), so that the picture never waits for the AI; `useTrailerSubtitles.ts`
times them with a hidden text track and `SubtitleLayer` draws them. Four things to keep:

- **Nothing of the still may show through or around the moving picture**: it cuts in once `playing` fires, over an opaque
  background drawn from the video itself, and freezes on its way out until the next still has faded in.
- **`useHeroTrailerTarget` alone decides whether a title plays**, from primitive inputs only (the React Compiler refuses
  objects there). A new surface covering the home without changing its address needs `aria-modal="true"`: that is what holds
  the trailer back.
- **The browser names a title, never a video.** YouTube's player lives in `TrailerModal` only.
- **Nothing moves under a mouse on its way to the banner's button**: `useWideBanner` waits for the mouse to stop on the rows, and
  `requireDwell` (`pointerHover.ts`) keeps a poster merely crossed from taking the banner while a trailer plays.

## The sheet lifecycle

Six pieces, wired by hand into every sheet, and nothing but this section declares the contract
between them. Every UI bug found on 2026-09-16 lived in the wiring, never in a piece.

- `useExitDelay` (parent-driven) keeps a screen mounted through its exit; `useDelayedClose`
  (self-driven) delays the close callback instead. A sheet uses one or the other, never both for
  the same decision.
- `arrivedByBack()` is read **once, at mount**, and suppresses the entry animation on a Back.
- `useHideOnScroll` drives the phone's floating bar, and is disabled while a sheet covers it.
- `useSwipeToDismiss` is the drag-down gesture; its pointer handling belongs to
  `usePointerCapture` and nowhere else.
- `cinemaClose` is the only way out, and only one of its `history.back()` is ever in flight.

Title sheets (the phone sheet, both desktop sheets, the TMDB sheet) also carry `useSheetMorph`
(DECISIONS.md §61): the poster touched becomes the sheet's visual, and the sheet flies back into it.
It owns their entry and exit — none of them keeps a CSS exit of its own — and a close returns the
address at once: a clone of the sheet (`.sheet-morph-clone`) plays the exit in a layer inserted just
before it, so the home answers taps during the flight. Where the sheet came from is the last press
on something carrying an image, noted at the capture phase (`sheetMorph/source.ts`) — a new card
needs nothing to be a source; a card that isn't a button declares itself with `data-sheet-source`.
On a computer (hover + fine pointer) the desktop sheets do not grow the poster: the hero already
shows that title's backdrop, so `useSheetTransition` picks `useDesktopContinuity` at mount — the
backdrop stays (the sheet's fades over the hero's), the hero logo glides to the sheet's logo, the
hero text fades, the rows (`data-sheet-hero` / `data-sheet-rows` in CinemaClient) slide down and
fade; iPad and phone keep the poster morph. On the phone the whole card is the morphing window
(`cardOpenPoses`): it grows out of the poster and shrinks back into it as one piece — a banner flying
on its own over a separately rising card dived and came apart (audit of 10/10/2026). Only transform
and opacity animate (no animated radius); the close is built paused and starts on the next frame; what
sits below the fold mounts once the morph has settled (`settled`). Every timer the sheet motion
schedules goes through `sheetTimeout` / `sheetFrame` (`sheetMorph/dom.ts`) so tests can cancel them all.

Four rules, each of which cost a real failure:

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

## The service worker's cache

- **`CACHE_NAME` in `public/sw.js`.** Bumping it evicts every cached asset for every installed PWA;
  the version history in that file's header says why each bump happened. Since v12 the app's code lives in
  per-build caches (`cine-static-<build>`, the build number rides on `/sw.js?v=`): the current
  generation and the previous one, an unchanged file carried over without a download — so a
  deploy no longer needs a bump, and the cache no longer grows. Images are left to the HTTP cache —
  which WebKit only reads back across launches when the worker *answers* the request: on WebKit the
  worker relays images and the two catalogues + Nouveautés through `respondWith(fetch(request))`
  (`RELAY_THROUGH_WORKER`, DECISIONS §121); a request it lets fall through was re-downloaded in full
  at every iPhone launch.
