# The logs, field by field

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read before diagnosing from `data/logs/`, or before adding a line or a field.

## player.log and server.log

**Diagnose against the running container rather than reasoning in the dark.**
`docker exec cine-app node -e '...'` has every service URL and API key in its environment, and
`data/logs/player.log` holds what each viewer's player reported about itself — path taken,
fallbacks, browser, file. Several bugs this repository has fixed were found there and nowhere else.
`player.log` records `start`, `fallback`, `network`, `rebuild`, `error`, `stop`, `seek`, `stall`
(a playing clock stuck for 5 s, with buffers, recoveries and the last 20 s of trace) **and `audio`** —
the last one added on 2026-09-20 because a track change was the one costly gesture leaving no
trace, and the `rebuild` lines that look like it are network recoveries. It carries the elapsed
time, both tracks described, whether the sound was copied or re-encoded, and `applied` — a track
the browser refuses leaves the previous one playing, and without that field a refusal reads as
slowness.
The server player writes there too since 2026-09-23 (`player: "serveur"`, `src/lib/serverPlayerLog.ts`):
its `start`, a refused negotiation or a missing first picture as `error`, and **`cast`** once a
television has actually taken the route. It used to write nothing, so a handover to it read as the
end of the session, and a television stuck loading was indistinguishable from one playing — an
AirPlay stall was diagnosed from the reverse proxy's access log instead. Since 2026-09-24 its lines
also carry a `session` id and the `agent`: without them they were rebuilt "the old way", each
`retry` a separate session with no device — a clean witness that exonerated failing titles in the
activity page's file-or-device diagnosis. A handover to it *to cast* is logged as `fallback` with
`cast: true`, and is not counted as a failure. Since 2026-10-10 every server-player `start` says
**why** it (re)negotiated (`why`: `open`, `handover`, `audio`, `audio-reload`, `retry`,
`cast-relaunch`, `ladder` with `rung` and `trigger`, `retry-reload`, and since 2026-10-12
`reload-direct` — on WebKit a native → server handover reloads the page at once instead of trying
native HLS in a page that served the native player, its stop carrying `reloadGapMs`, decision to
first picture, DECISIONS §78) — four identical « transcodé
par le serveur » lines used to hide whether a Fire TV was climbing the audio ladder or a viewer
was changing tracks — and its `stop` is a summary like the native one (`waits`/`waitedMs`/
`longestWaitMs`, `seeks`/`seekWaitMs`, `audioSwitches`, `subtitleSwitches`, `backgrounds`,
`duration`, `ended`, `restarts` + `restartWhy`, `gaveUpAfterMs`), with `why` `close` / `next` /
`page` / `unmount`, and a copy kept on the device for iOS-killed pages (`why: "lost"`, same
`unsentStop` mechanism). An HLS seek does not renegotiate, so it has no `start`; the activity page
counts the stop's `seeks`, marks ladder rungs as incidents and viewer restarts apart.
Since 2026-10-11 a Chromecast handover writes the same lines from `ChromecastPlayer` (the page is a
remote control there, DECISIONS §64), marked `target: "chromecast"` with the receiver's `device` and,
on a refused load, the Cast error `code`; AirPlay lines carry no `target`. And when a casting page
goes quiet, the **server** keeps the resume point from the segments the television fetches
(`castProgress.ts`) and says so with a `cast` line marked `serverRelay: true` — no `session`, the
activity page attaches it to the account's latest session of that title. Only a request without a
session cookie is a television: the in-page server player loads the same signed address, and until
8.36.3 every server session (paused for a minute) went through that relay.
The offline player (downloads read from the device) writes one `start` and one `stop` with
`player: "hors-ligne"` since 2026-11-02 (`useOfflineSessionLog`) — before, only Jellyfin saw those
sessions; lines sent without network wait in the device's queue. Sessions from before were rebuilt
from Jellyfin's activity log and carry `retro: true` (watched = announce to stop, approximate).
`data/logs/server.log` is its counterpart for the server's own errors, with the stack the console
line omits: `docker logs` dies with the container, which is recreated on every deploy — several a
day — so an error a viewer hit in the evening was gone before anyone went looking. Since
2026-09-21 it also receives the **browser's** errors (`scope: "client"`, sent by
`reportClientError` from every error screen, every `ErrorBoundary`, `window.onerror` and unhandled
rejections; signed-in accounts only). Before that, a crash on a phone left nothing anywhere, and
the boundary around the root player made a film vanish without a word. The same day `stop` began
to be sent — declared from the start, emitted by nothing: 444 `start` and not one `stop`, so a
film watched to the end and one abandoned after thirty seconds read the same. Since 2026-09-23
every native-player line carries a `session` id (a rebuild rewrites `start`, so lines are joined
by that, never by account and time), and `stop` is the session's summary: `watched`, `waits` /
`waitedMs` / `longestWaitMs` (stops of 250 ms or more mid-playback — `stall` only fires at 5 s),
`seeks` / `seekWaitMs`, `audioSwitches`, `backgrounds` / `backgroundMs` / `backgroundRebuilds` (a
return from the background that finds the source closed also writes a `rebuild` line with `hiddenMs`),
and since 2026-09-24 `evictions` / `evictionsAhead` (ranges ManagedMediaSource dropped on its own,
heard through `bufferedchange` — the player's own removals are not counted; one ahead of the head
is read again at once). A `seek` line carries `ranges`, the
element's buffered ranges when the viewer asked, and its trace the two buffers separately. A page iOS kills in the background never gets to send
it, so the summary is kept in `localStorage` while the session lives (`src/lib/unsentStop.ts`;
exact on every trip to the background and at `pagehide`, otherwise rewritten — with sampled
percentiles — only when it changed, a 15-byte sign of life in between, since 2026-10-13)
and sent on the next launch as `why: "lost"` with `lateByMs`; the weekly reading keeps the last
line per `session`. Since 2026-10-01 any other line that fails to send (no response, or a 5xx — a
restart, a dropped network) waits in a bounded `localStorage` queue (`src/lib/unsentLines.ts`) and
is resent after the next successful send or launch, marked `resent: true` with `lateByMs`; a
`lineId` the route remembers keeps it from being written twice, and `lineLateByMs` places it where
it happened (DECISIONS §42). Since 2026-09-25 every native- and server-player line carries `build`, the code the *browser* ran:
a tab left open all day wrote an evening of stalls with the morning's code, and only the reverse
proxy's `/sw.js?v=` requests said so. Since the same day `rebuild`, `fallback`, `error` and `stall` lines
carry `shownAgoMs` / `lastHiddenMs` (or `hiddenNow`), and the trace records each trip to the
background with the element's state — a decode failure just after an unlock read like any other. Such a tab now reloads itself when nothing is playing
(`src/lib/staleBuild.ts`) — by navigating to the same address rather than `location.reload()` when there
is no `#` (`refreshPage`, `BuildRefresh.tsx`, 26/10/2026): on a reload WebKit revalidates every image
already cached, and the home banner stood empty for a round trip to TMDB on a slow link. Both files are one
JSON object per line, rotated at 5 MB (`src/lib/logFile.ts`) — `player.log` keeping 120 archives
(`.1` newest … `.120`, `PLAYER_LOG_KEEP`), `server.log` 60 (`SERVER_LOG_KEEP`, since 24/09/2026) — and read with `tail`/`jq`; `logGenerations` lists a log
and its archives oldest first for any reader. **A line written on behalf of an account or an anonymous address is
bounded in bytes** (DECISIONS §203.6): it goes through `appendJsonLine` with `maxLineBytes` and, when its author can
repeat it, a `quota` (`LogQuota`, bytes per author per day, essential player kinds included) — a new log or line kind a
browser can trigger needs both; only the server's audit lines for a real gesture go uncounted.
Since 2026-09-28 `stall` and `stop` also carry `diag.*` (`src/lib/webcodecs/playbackDiagnosis.ts`,
under its own field budget): throughput received and while the link was busy against the file's
bitrate, time the remuxer waited for bytes, time spent building segments, re-encoding sound and
appending, main-thread long tasks, what `navigator.connection` says (Wi-Fi or cellular on Android),
and each wait classified *réseau* / *calcul* / *décodeur*. It exists because a phone waited fifty
times an episode while a Mac on the same router never did, and nothing said which of the three it was.
Since 2026-10-12 (DECISIONS §77) a give-up that the measured link explains says so: `reason:
"connexion trop lente"` with `recvMbps`/`needMbps`/`measuredS`/`bytes` (only when ≥ 10 s of reception
delivered < half the stream's bitrate); since §78 the same day, a slow link is pre-warmed then switched to a lighter Jellyfin transcode on
its own, and what it did rides on the lines already sent — `slowLink` (a bounded `event +12.3 s
(recv/need)` thread: hint, pre-warm, switch, screen, « instable ») and `slowChoice` on `opening`,
`fallback`, `error`, `stop` and the server's `start`, plus `lighterMbps`/`lighterTier`/`lighterCarried`/
`lighterCleared`, `switch.*`, `prewarm.*`, `switchGapMs` and `quality`; since 2026-10-28 `opening` also carries `swMs` (what the service worker cost the first stream request, or `sw: "hors"`) and `mcSmooth`/`mcEfficient`, the browser's `decodingInfo` verdict for the file (DECISIONS §126) — measured only; since 2026-11-18 a first `start` says where its position came from (`resumeFrom`: `appelant`, `serveur`, `lecture`, `reconstruction`, `début`, with `serverResumeS` when the caller supplied it) and both players' `stop` carry the last position actually reported to Jellyfin (`diag.beatPos`, `diag.beatAgoS`, `diag.beatOk: false` on a failure) — a film closed at 96 % reopened 30 min before the end, every report answered « ok », and nothing said what they had carried; server-player `start`/`error`/`stop` carry `startup.*` (lists,
first segment, picture, ms from the request, and `startup.stage` on a failure — `startup.pictureMs` is the picture *before*
the resume seek; since 2026-10-15 a resumed session's `stop` also carries `diag.resumeAt`, `diag.resumeSeekMs` and
`diag.resumePictureMs`, the picture at the resume position); `stall`, `error`,
`fallback`, `rebuild`, `network` and `stop` carry `timeline`, the last two minutes sampled every 5 s in
memory (`pos,s,Mb/s,ahead,reserveMB,state;…`, `playbackTimeline.ts`) — no extra line is ever sent for it.
Since 2026-10-14 a source loss's `rebuild` (and the `fallback`/`error` that ends a run of them) also carries `lastBuffered` (both buffers' ranges after the last successful append or removal — once the source has closed they read « illisible »), `videoQuality` (`getVideoPlaybackQuality` at the failure), `mediaError` (code and `MediaError.message`), and `lastFragment`/`headFragment` (the fragment last sent and the one under the head: `mfhd` number, rank since the seek, first dts/pts and the head's offset, read from the moof by `fragmentProbe.ts`), each in its own guard; a seek's trace says « vidage fait » with each buffer's removal time and what is left in it.
`docker logs cine-app` itself (since 2026-10-25) carries one readable line per background action —
`[tâche] what happened · key=value` through `taskLog` (`src/lib/taskLog.ts`): the schedule at startup,
notifications sent and to whom, torrents, a service going down or coming back, the daily backup,
offline preparations, generated subtitles, the integrity and quotes passes, the library check, share
links ending. Never one per tick: a check that finds nothing stays silent. `server.log` keeps its JSON.

## The other logs

`data/logs/auth.log` (since 2026-09-24) records sign-ins, refusals, sign-outs, closed sessions and
refused tokens, with device and address; `data/logs/notifications.log` records every push sent,
with what happened to it per account (delivered, failed, subscription removed, turned off). Both are
written by `src/lib/eventLogs.ts` and read by the activity panel like the others.
`data/logs/audit.log` (since 11/12/2026, `src/lib/auditLog.ts`, DECISIONS §203.10) is the audit trail:
original-file downloads (`logDownload`), admin actions (`logAdminAction`) — written by the server
only, never a line a browser causes, sixty archives like `server.log`, 256 KB per author, per day and per kind, so no
browser can rotate it away. Lines from before that date stay in `server.log`, and the Activity reads both (Logs →
« Audit », Downloads, reports).
`data/logs/startup.log` (since 2026-09-25, same module) records each opening of the cinema: whether
it was drawn from the catalogue kept on the device (`src/lib/persistentCache.ts`, IndexedDB, one per
account, seven days, wiped at sign-out) and how old that cache was, and when the cache and then the
network answered (`cacheMs`, `networkMs`, from navigation start), and since 2026-10-26 how the page was
reached (`navType`: `navigate` / `reload` / `back_forward`). Since 2026-10-10 it splits that
wait: `bootMs` (when the cache read starts — JavaScript boot), `idbMs` (the IndexedDB read itself)
and `resumeNetworkMs` (« Reprendre » from the network). The same day showed the device was never
the problem: the home's routes answered together in 4.3 s because folder matching (§47) scanned the
whole Jellyfin library for every title — ~0.6–1.2 s of blocked event loop per catalogue, list or
discovery call — while the resume feed alone costs 50 ms; `matchIndex` (server-cache.ts) indexes
each list once. Since 2026-10-15 the line also carries `routes` (`routeTimingsOf`): for the
four opening requests (`movies`, `series`, `resume`, `nextUp`), when each left (`startMs`), its wait
for the first byte (`waitMs`), the route's own time (`appMs`, from the `Server-Timing: app` header
`timedRoute` adds — the same one the stream relay sends), the read (`readMs`) and the compressed
size (`kB`). `waitMs − appMs` is the proxy, Node's queue and the network. The cache exists because every
launch used to ask for the whole catalogue again — one to two seconds of loading screen for a phone
roaming abroad; the log says what it actually saves. Since 2026-09-28 the same line carries the
device's storage (`storageFacts`): the answer to `persist()` and whether storage is persistent,
`quotaMB` / `usageMB` (and `idbMB` / `cacheMB` / `opfsMB` where Chromium details them), and what the
resume cache holds for the account — measured before keeping more on the device. On a Fire TV (Silk), the same
log also receives one `kind: "télécommande"` line per tab (`installRemoteDiag`, `src/lib/fireTv.ts`, since
2026-10-10): the first 30 keydowns as they arrived (key, code, keyCode, target, handled) and cursor/wheel counts —
Silk navigates by an on-screen cursor by default and then sends the page no arrow keys, which is why it exists.
In the installed app on iPhone and iPad, it also receives `kind: "hauteur"` lines (`viewportWatch.ts`, since
2026-11-05): the window, visual viewport, root and shell heights when the window comes back shorter than the
screen — iOS 26 can leave it at its keyboard height after a keyboard in another app. Three repairs were
measured useless and removed; the lines say when an iOS release fixes it. A fourth (`scrollTo(0, 0)` three times, published by other installed apps for iOS 27) was tried on 2026-11-18 and removed the same day: six stuck states, none repaired — here the window reports itself 0 high (`inner` and the visual viewport at 0, `outer` right), notably when Control Center or screen recording opens. The lines keep `vvScale` and `bodyTop`.
On iPhone and iPad it also receives `kind: "retour"` lines (`returnDiag.ts`, since 2026-11-07): after a
return to the foreground from at least 2 s hidden, three seconds of frames (`firstFrameMs`, `maxGapMs` and
when it ended, `janks` over 50 ms, `longJanks` over 200 ms) and what the return triggered, with its time
(`events`: `version:même|nouvelle|rechargement`, `catalogue:films-inchangé|…-changé`, `listes:N`); `cut` when
the page reloads or hides again first. Eight per tab. Measured only — it exists to find what freezes the
interface for a moment after a return.
`data/logs/recherche.log` (since 2026-11-07, `logDescribeSearch`) has one line per description search
(DECISIONS §135): account, device, word count, `ms`, `source` (`cache` or `modèle` — only the second is a
paid call, with `modelMs`), titles recognised, results kept and how many are in the library, `status`
(`ok` / `erreur` / `limite`). Never the sentence typed. Since 2026-11-08 it also has one `kind:
"précédemment"` line per « Précédemment » prepared in the background (DECISIONS §137, `logRecap`):
account, series, episode and minute, `source` (`dialogues` or `résumés`), `status` (`ok` / `gardé` — the
previous text kept — / `officiel` — one episode's summary shown as is — / `rejeté` — with the `names` the
sources did not contain — / `vide` / `erreur` / `limite`), tokens. Never the text, which is in `series_recaps`.
Its use is measured in `startup.log` (`kind: "précédemment"`, `logRecapView`):
`affiché` each time a sheet shows one (series, episode, `ia` or `officiel`, `idleMin`), `synopsis` when
the viewer switches to the synopsis.
Since 2026-11-09 `recherche.log` also has one `kind: "question"` line per « Poser une question » (DECISIONS §139,
`logAskQuestion`): account, device, item, `where` (`fiche` / `lecteur`), the ten-minute bucket of the position,
`ms`/`firstMs`/`firstWordMs`, `contextMs`/`ttftMs`, `ctx` (`prêt` / `construit`), tokens with cache writes/reads,
`dialogue`, `meta`, `status` (`ok` / `rejeté` / `limite` / `erreur` / `indisponible` / `abandon`) — and
one `kind: "jusquici"` line per « Jusqu'ici » (`logJusquici`): person, `bucket` (five-minute mark) and `cutS` (the
cut actually used, the start of the current scene — or, since 10.30.2, the position's half-minute for a person whose
first presence is the current scene) with `cutWhy` (`scene` / `step` / `present` / `fallback`), `cache` (`partagé` / `compte` / `nouveau`), the same timings,
`status` (adding `vide`, `attente` — subtitles not ready —, `tôt` — a film before 10 min —, `attente-erreur` —
back-off after a transient failure, with `waitBy`/`waitLeftS`). Never the question, the answer nor the text.
`startup.log` also receives, on touch screens, `kind: "clavier"` lines (the ask panel's on-screen keyboard: what
iOS reported and where the input was placed) and `kind: "xray-ui"` lines (the « À l'écran » row and the person
panel: computed and *effective* opacity, what `elementFromPoint` finds on top, how the panel closed) — both
through `/api/viewport-diag`, bounded per session; they exist because a WebKit painting fault left the panel
invisible and nothing else could see it.
Its format is versioned
(`PERSISTED_CACHE_SCHEMA`), and `persistentCache-schema.test.ts` fails when the kept responses'
types change without the version moving.
**Reports** (« Signaler un problème », `src/lib/reports.ts`) freeze a snapshot of the author's logs
when sent (`src/lib/reportLogs.ts`) — the logs rotate, the ticket must stay readable. Their paths
come from one tree, `src/lib/reportTaxonomy.ts`, read by both the wizard and the route; screenshots
live in `data/reports/<id>/`, the original kept beside a WebP made by `sharp`.
`data/logs/bench.log` holds the device test bench's results — one line per film, failures with the
player's trace — started by an administrator from the cinema's Account panel (DOC-TECH "Device test
bench"). **The player lines a bench causes do not go to `player.log`**: any line carrying `bench`
is written to `data/logs/bench-player.log` (same format, same cleaning, two archives). A full
bench used to rotate the previous day's viewers out of `player.log`, and the bench plan — which
picks its films from that log — counted the bench's own stalls as a viewer's.
Likewise every player line written by a `next dev` server goes to `data/logs/dev-player.log`: the dev stack shares `data/`, and StrictMode's double mount wrote a `stop "unmount"` into production's `player.log` at each opening.
