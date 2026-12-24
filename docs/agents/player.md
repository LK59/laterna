# The player: what each rule cost

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read with [`DOC-TECH.md`](../../DOC-TECH.md) before touching `src/lib/webcodecs/` or a player host.

## Structure and paths

**The player's files were split by pure moves in October 2026** (9.3.13, 9.3.14, 10.0): the hosts keep
their orchestration and call pieces placed exactly where their hooks were, so effect order is
unchanged — `src/components/playerControls/` (controls), `src/components/player/server/` (server
player), `src/components/playerNative/` (native host), `src/lib/webcodecs/mse*.ts` (engine, with
pass-through accessors for the private members tests drive), and rules both players share in
`src/components/player/session/` and `src/components/player/playerClose.ts` (DECISIONS §114–§116).
`playerControls/` and `playerNative/` sit outside `src/components/player/` on purpose: the colour
rule of `design-tokens.test.ts` reads that folder, and the controls carry hand-written text colours.

**The player** has its own reference: read `DOC-TECH.md` before touching `src/lib/webcodecs/`,
and `docs/cycle-de-vie-lecteur.md` before touching `ExperimentalPlayerHost`, `PlayerHost` or the
session layer — its states, transitions, races and known fragile paths, none of which the code
stores anywhere.
One local path — remux → native `<video>` — and the server player when it cannot carry a file.
Every file goes through it, MP4 included: `mediaFile.ts` reads Matroska or MP4 into the same
description, and a good container does not mean everything in it plays natively (there used to be
a "direct play" path for MP4 — silent E-AC3 on Chrome, no track menus, no embedded subtitles).
**Reprendre and À suivre open from the device** (since 2026-09-25, `src/lib/resumeCache/`): in the
background, idle, never during a film or with the page hidden, the opening bytes of a few titles
(header, index, blocks from the keyframe before `openingPosition`) are kept in OPFS in
`HttpByteSource`'s 1 MiB chunks, capped per title and in total, and `HttpByteSource` reads them
before the network. They serve only the same file: Jellyfin's MediaSource `ETag`, the size, and
the stream's `Last-Modified` (forwarded by the stream route for that) — a mismatch discards them
and says so in the trace. The `start` line carries `openedFrom` (`appareil` / `réseau` / `mixte`)
and `deviceBytes` (`mémoire` when a title reopened seconds after its stop is served by what the previous
source still held). Since 2026-09-28 the device keeps **only what a start needs, in bytes** (`budget.ts`):
16 MiB past header and index for an « À suivre » title; for a « Reprendre » title, from the keyframe
before the position to one group past it (64 MiB at most). **At rest nothing is downloaded ahead**, and
stopping keeps only that same passage from what the player held (`keepOnStop`). Re-recording a title
reads the device first — header and index are never fetched twice — and trims anything beyond the
minimum. **Lead lives in RAM, never on disk** (`MemoryReserve`, `src/lib/webcodecs/memoryReserve.ts`):
after a minute actually watched (a quarter of sessions are shorter), once the browser's buffer has
10 s and no read waits, it downloads 8 MiB ranges beyond the player's readahead into a reserve inside
`HttpByteSource`, apart from its 64 MiB cache, which the player reads before the network — **in
bursts**: filled at up to 50 Mb/s, then silent until it falls to half, so the radio sleeps between
refills (what costs energy is the number of wake-ups, not the volume); five minutes of film at most,
150 MB on iPhone/iPad (Safari hides device memory and kills greedy pages), 100–500 MB elsewhere by
`deviceMemory`; emptied when the page is hidden; silent for 10 s after the last seek; kept across a
rebuild through the source's handover. Hidden controls follow the clock once a second, not
on every `timeupdate` — except the last one before a pause or the end, which the end screen needs. A disk reserve existed for a few hours that day
(`DiskReserve`): nearly every watched byte went through flash — ~12 GB per hour of 4K — and it was
removed for the devices' sake. **A view is never written as-is** (`exactBytes`): Safari wrote a 1 MiB
`subarray` of an 8 MiB range as the whole 8 MiB — 7 GB on an iPhone after two sessions; the store moved
to `cine-reprise-2`, wiping the old folder. A chunk read back at the wrong size is deleted, and
`overQuota` stops adding titles once the browser's *measured* usage passes the ceiling — offline downloads
of every account on the device excluded since 24/12/2026 (one kept film stopped every addition), while
`deviceBudget` still counts the whole usage. The next episode's 16 MiB opening is written a minute before
the end, except under data saver (header and index only, DECISIONS §104). `player.log` gets **no running
`reserve` lines any more** (2026-10-13, DECISIONS §84): `point` (34 posts per hour of film, read by
nothing) and the ordinary `arrêt` are gone, `départ` rides on `start` (`reserveAllowedMB`,
`reserveSpeedMbps`), and the session's reserve summary is in `stop`'s `diag.reserve*` — summed over
every pipeline of the session: `reserveNetMB`, `reserveBursts`, `reserveEmptied`/`reserveEmptiedMB`,
`reserveMaxAheadMB`/`reserveMaxAheadS`, `reserveS`, `reserveFetchMbps`, `reserveRuns`, `reserveIdle`,
plus the instant (`reserveAheadMB`, `readReserveMB`/`readDeviceMB`/`readNetworkMB`) also on `stall`.
Only `reserve/erreur` and an `arrêt` the reserve decides itself (session gone) are still written; the
local trace keeps its 30 s summary. None of it is load-bearing: any chunk may vanish (system
eviction, « Vider le cache » in the Account panel) and is read from the network instead.
`PlayerHost` chooses between the native player and the legacy server-transcoding one;
`fallToStable` hands over rather than closing — unless `PLAYER_SERVER_FALLBACK=false`, where there
is no server-side player to hand to and the same call surfaces a clean playback error instead.

**A refusal is a named error, and the server player is its answer.** `tryRemux` returns the
opened remuxer or a string saying why it cannot carry the file; `choosePlaybackPath` throws it as
`Aucun chemin de lecture disponible pour ce fichier. remux : …`, and the host hands the file over
(`fallToStable`) — except a network failure, rethrown as such, which gets the "connection lost"
screen instead. There was a second local path, a WebCodecs → canvas player, tried before the
server; it was removed on 2026-09-24 (`docs/lecteur-canvas.md`, tag `lecteur-canvas-final-2026-09-24`)
after ten sessions in three weeks, all tests, each ending in the same fallback a second later. It
also forced every refusal to say whether it meant "not by this path" or "not by this player" —
twice the log showed the canvas opened only to fail on something already known (Dolby Vision
without a base layer, MP2). That distinction is gone with it. Keep the refusal strings exact —
they are what the activity page's file-or-device diagnosis groups by — and keep the **same
predicate** that refuses at runtime: `playableAudio` means "cannot cross MediaSource", and
`audioDecoderExists` only names the MP2 case more precisely in the log.

## Decoders

**TrueHD is decoded by FFmpeg's own decoder, compiled to WebAssembly and committed**
(`src/lib/webcodecs/truehd/truehd-wasm.mjs`, 466 KB). `tools/truehd-wasm/build.sh` rebuilds it
reproducibly — pinned FFmpeg (**7.1.6** since 2026-12-18, the 7.1 branch on purpose; DOC-TECH "Audio
delivery" says what it changed and how it was proved), checked SHA-256, pinned emscripten — and exists
so nobody has to take the file on trust. A version change ships only with `ffmpeg-wasm-regress-bench`
run before and after on every TrueHD and PCE track: every fingerprint that moves is explained against
`ffmpeg astats`, or the new files stay out. It runs in a Web Worker since 2026-11-06 (`truehdWorker.mjs`,
plain JavaScript run as-is: the build copies it byte for byte into `static/media` and the page starts it
from a one-line `blob:` module that imports the copy — DECISIONS §132), on the main thread only when no
worker can be created (a quarter-second batch at a time with a real yield between batches; the `start`
line says which, `truehdThread`), and in Node, where `truehd-bench.spec.ts` compares it with ffmpeg
channel by channel and `ffmpeg-wasm-regress-bench.spec.ts` with `FFW_WORKER=1` proves the worker
delivers the main thread's floats bit for bit. Four things it cost to learn: FFmpeg's `mlp_parser` loses sync when started
mid-stream — no sound after every seek — so each Matroska block goes to the decoder whole;
FFmpeg's TrueHD *encoder* (6.1 to 8.1) writes multichannel streams its own decoder rejects, so the
proof is the bench (only mono and stereo have synthetic fixtures, `fixtures/truehd/generate.sh`); emscripten's Node variant imports `module`, which
breaks Next's browser build, so the module is built for web and worker only (Node runs it anyway);
and **Turbopack did not compile `new Worker(new URL("./x.worker.ts", import.meta.url))`** — it
copied the TypeScript source into `static/media` as-is, a worker that would never have started.
Since Next 16.4.3 it *does* recognise that form (even through a variable) and builds a worker of its
own, recompiled into its chunks and loaded by `importScripts` with `type: "module"` dropped — read in
the build output on 2026-11-06. Either way, the gate and the build pass whatever it does; only reading
what the build emitted shows it. Once TrueHD
became playable, per-file audio unification made the Dolby track of 19 mixed films re-encoded too —
which is what per-track delivery (below) undoes.
Its twin, **FFmpeg's native AAC decoder** (`src/lib/webcodecs/aac/aac-wasm.mjs`, 915 KB,
`tools/aac-wasm/build.sh`, same FFmpeg and emscripten pins), decodes an AAC whose layout is a PCE
outside Chromium once the browser has refused to take it as-is (DECISIONS §62): Safari's own
AudioDecoder fails on such a PCE, so it is never used for one. A separate module rather than an
addition to the TrueHD one, so the measured TrueHD file stays byte-identical;
`aac-wasm-bench.spec.ts` is its proof against ffmpeg.
The third, **FFmpeg's AC-3, E-AC3 and DTS decoders** (`src/lib/webcodecs/ac3dts/ac3dts-wasm.mjs`, ~1.1 MB,
`tools/ac3dts-wasm/build.sh`, same pins), replaced mediabunny's `@mediabunny/ac3`
and `/dts` on 19/11/2026 (DECISIONS §197): it exposes the TrueHD module's functions, so the same worker script
runs it — one worker instance per module, a film with only AC-3 never loads the TrueHD one — and the main thread
only when no worker starts. A version change of FFmpeg therefore rebuilds three modules, and only
`audio-ref-bench.spec.ts` proves this one. Which decoder produced a decoded track rides on `start`
(`lumenDecoder`, e.g. `ffmpeg-7.1.6-eac3`, with `lumenThread` and `lumenWorkerError`, `lumenFacts.ts`), and
`stop` carries the page's running decoder count (`lumenDec: "o… c… n… m… w… l… p…"`) — a decoder left open
after a seek reads as `n` growing from one film to the next.

## Tracks

**Track names are written once, in `src/lib/trackLabel.ts`** — by both players, and by the
`<track>` elements the browser and the Apple TV display in their own pickers. The form is fixed:
*language — [remarkable codec] — channels*, and *language — type* for subtitles. What it leaves
out is as deliberate as what it keeps: ordinary codecs are silent (AAC, Dolby Digital, Dolby
Digital+ are 949 of 1 097 tracks here — naming them lengthened the label until it was cut on
screen and departed nothing); channel counts are only named where unambiguous (1.0, 2.0, 5.1,
7.1 — 99.7 % of the library measured); regional variants join the language (`VFQ` → "Français
(Canadien)") rather than trailing in a bracket. A bracket appears **only** when two tracks would
read identically, and then it carries the raw title — *2001* has two English 5.1 E-AC3 tracks
that are two different masters. `Intl.DisplayNames` gives the language names in all four
languages, so there is no dictionary to keep.

**Which audio track is opened, in order: the language asked for (100), then what this path can
carry (20), then the most channels *delivered* — min(source, what this browser's encoder outputs:
Apple's AAC stops at six) —, then a copied track over a re-encoded one, then the file's own default
flag, then file order** (`deliveredAudio`, DECISIONS §3). Counting source channels opened a TrueHD
7.1 on an iPhone — decoded in WebAssembly and re-encoded to AAC 5.1 — beside an AC-3 5.1 that would
have been copied untouched. The flag
used to be worth points *in the score* and so outranked channels, which opened *2001* on its
stereo track while the 5.1 sat next to it. And the track is chosen **before the pipeline is
built** — it used to be built on the file's default and switched a second later, which cost 429 ms
on a copied file, 1 784 ms on DTS and 7.9 s on the slowest device in the house. The opening choice
and the screen's own `chooseAudioTrack` must agree, or that switch simply comes back.

**A Matroska track with no `Language` element is English.** The spec says so, and many muxers rely
on it — *1917* declares `fre` on its French track and nothing on its English one. Reading that as
`null` made every such film unreachable for an account set to English, subtitles included; the
giveaway was that Jellyfin reported `eng` for the same track. When two readings of one file
disagree, that gap *is* the bug.

**A track's sound may start long after its picture** — *The Circle*'s AC-3 has no block before 30 s,
*Green Book*'s VF none before 24 s, while the container says 0 (DECISIONS §148). A MediaSource plays
only the intersection of its buffers, so the player fills that gap with silence through the re-encode
(`withLeadSilence`, `audioLeadGap.ts`) rather than landing past it; a copied track with such a gap is
re-encoded for it. Which track starts late is decided by `audioLeadGapSeconds` alone.

**A subtitle is forced when the flag says so — or when only its title does** (51 of 392 here).
Its type comes from flags and not from text: 459 of 855 tracks have no title at all.

## Boxes and channel order

**Anything written into an MP4 box that a reader may compare against another box must come from the
file, not a constant.** Chrome rejects a whole init segment over a FLAC sample size that disagrees
with STREAMINFO; Safari does not check. The forgiving browser is not the specification.

**A `AudioData` is in the standard channel order — Chrome's encoder converts, Apple's does not.**
Apple's AAC encoder (AudioToolbox) is handed a channel *count* and no layout — by WebKit, and by
Chrome on macOS too — so on an Apple system (Safari, every iOS browser, Chrome on a Mac:
`appleAudioToolbox()`) the planes must already be in AAC order — centre first, LFE last
(`APPLE_AAC_ORDER`) — and nothing above six channels is sent (a 7.1 is folded to 5.1; AAC has no
true back-surround 7.1). Both halves were learned by ear: "Titanic" on an iPhone (07/09) and
Braveheart's TrueHD 7.1 on an iPhone (21/09) had the voices on the right; a Chrome viewer (19/09)
had them on one side once the permutation was applied everywhere. The 19/09 fix measured our
*decoder* and concluded about the encoders — do not settle this again without an ear on each
browser. Firefox's Opus encoder converts too (measured 21/09 with tagged tones decoded by ffmpeg);
the Vorbis permutation it was given put the centre on the right. DOC-TECH "Channel order" has the
table, what is still unmeasured, and the method. L R C LFE
Ls Rs Lrs Rrs, whatever the destination codec orders its own bitstream by. Permuting into AAC's
order (centre first, LFE last) before `AudioEncoder` applies the mapping twice and sends the whole
dialogue into one ear; it was written from the format's specification, held for nine days, and was
caught only by a viewer on Chrome — everyone else here is on Safari, where E-AC3 is carried
untouched and none of this code runs. **And the channel count does not name the layout**: five
channels is a 5.0 in one file and a 4.1 in another, seven is a 6.1 whose fifth rank is a back
centre. The decoder gives the count and nothing else (our decoders hand back planes, not a layout), so anything
outside 1/2/3/6/8 keeps its first three planes — L, R, C, the only ranks every layout agrees on —
and the rest is dropped rather than guessed.

The way both were settled is the point: decode the real file in Node with the same decoder the
browser uses, and compare its per-channel RMS against `ffmpeg -filter:a astats` on the same
seconds. They matched to two decimals, which said the decoder was never the problem. Reasoning
about someone else's channel order has now failed twice here; measuring took ten minutes.

## Files and buffers

- **A Matroska block is not always a picture.** *Dirty Dancing* (2026-09-21) slips, before three
  of its CRA keyframes, a block holding VPS/SPS/PPS and a Dolby Vision RPU and **no slice** —
  timed as a picture, at the instant of a real one — and the picture just before it is the only
  one with no RPU: the muxer cut the access unit in the wrong place. Handed to Safari as a
  sample, it closed the MediaSource at each of those keyframes; a rebuild *starting* on the
  keyframe never saw the block, so each one played until the next. `strayUnits` puts the units
  back (RPU and other suffix units onto the picture before, parameter sets onto the one after),
  in the remuxer. Three fixes shipped before it chased what the block
  *caused* — duplicate instants, a "wrong" header, a mid-stream init segment — and were reverted
  once the cause was found; Safari reads HEVC parameter sets in-band perfectly well (the film
  played its first 2.5 s on a header that disagreed with its pictures). When a fix does not hold,
  the diagnosis was incomplete: list the NAL units of every block around the failure, and check
  each picture has exactly one of everything it should.
- **A restart on a CRA keyframe drops the RASL pictures behind it** (`isRaslPicture`, remuxer).
  They reference pictures from before the keyframe, which a buffer restarted there does not hold,
  and Safari answers "Media failed to decode" instead of skipping them as the HEVC spec asks a
  decoder to. *Ted Lasso* S02E01 (2026-09-24, Mac): a full buffer, a recovery from the CRA at
  1025 s, and two rebuilds on the next CRAs all died within milliseconds, then the server player
  took over; the CRAs where a seek had just worked had no RASL behind them. Continuous playback
  keeps them — their references are there.
- **WebKit caps each SourceBuffer in bytes: 105 MiB on iPhone and iPad, 304 MiB on a Mac**, and an
  audio-only buffer gets 5 % of it (`SettingsBaseCocoa.mm`; the 304 MiB quoted everywhere is the
  non-Apple value). 4K at 27 Mb/s fits ~31 s on an iPad, ahead and behind together, so the fill
  target there is a byte budget measured from what is actually sent (`bufferBudget.ts`), and what
  lies behind the playhead is trimmed by the player rather than left to WebKit's own eviction,
  which runs mid-append and, when behind is not enough, removes ahead of the playhead too.
  Chromium: 150 MiB / 12 MiB per track on desktop, four tiers on Android read from
  `navigator.deviceMemory` (`demuxer_memory_limit_*.cc`). Gecko: 150 MiB / 20 MiB everywhere
  (100 MiB of video before Firefox 130). An unknown engine keeps the old 30 s.

- **A pathological file is the normal case here.** The library holds six-audio-track files mixing
  FLAC / AC-3 / DTS / TrueHD at 1, 6 and 8 channels, 24-bit FLAC, mono defaults, Dolby Vision 4K.
  Test player changes against `The Exorcist (1973)` before believing them.

## Do not change without a reason

- **The WebKit reload in `changeAudio`** (`PlayerHost.tsx`). WebKit cannot open a second HLS session
  in one page; every other angle was tested and ruled out, and a full reload is the only thing that
  works. Its guard, on the other hand, was wrong for years — see `isWebKitEngine`.
- **Every audio track change rebuilds the player** (`RemuxPlayback.requestAudioTrack`,
  `ExperimentalPlayerHost`). No live buffer ever changes track: every attempt at surviving a codec
  change in one turned out to be a guess about someone else's decoder (Safari took a buffer swap
  and played no sound), and the same-format change "in the buffer" — removed on 2026-09-22 — was
  slower than a rebuild on every engine and left a lasting A/V offset on WebKit. The only refusal
  is a file with no index past its first second (`noIndexAudio`). Delivery stays behind `perTrack`:
  each track in its best form (default), or `perTrack: false` for per-file unification — an
  option passed to `Remuxer.open` (`RemuxOptions`, with the HDR light cap), never a module
  setting, so two live pipelines cannot read each other's. See DOC-TECH "Audio delivery".
