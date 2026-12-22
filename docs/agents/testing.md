# Tests, toolchain and benches

Part of the working guide for this repository; the short version, with the rules that always apply, is
[`CLAUDE.md`](../../CLAUDE.md). Moved here on 22/12/2026, word for word, so that each session loads only what it needs.

Read before changing a dependency, the test setup, or running a bench.

## The build and the toolchain

The dependency install is cached across deploys because the `manifest` stage feeds `npm ci` (since 22/12/2026)
with `package.json` / `package-lock.json` whose `version` is reset to 0.0.0. Copied as-is, the
version bump that precedes every deploy invalidated the whole layer: ~2 GB of build cache per
deploy, 138 GB after two weeks (cleared 08/10/2026).

The image and the gate run Node 26 (since 28/10/2026). `allowScripts` in `package.json` lists the
dependencies whose install scripts may run, each at its exact version: npm 12 blocks every other one
by default, and npm 11 only warns. Upgrading `better-sqlite3` or `unrs-resolver` means approving the
new version too (`npm install-scripts approve <pkg>`), or the next npm installs it without its script.

**Two TypeScripts, on purpose** (since 28/10/2026): `tsc` — `npm run typecheck`, the gate, CI — is
TypeScript 7 (`@typescript/native`, ~3 s against 28 s), while the package named `typescript` is the
TypeScript 6 compatibility package (`@typescript/typescript6`), whose API typescript-eslint and
`next build`'s own type check import. TypeScript 7.1 (since 17/12/2026 here) does ship an API, but a new one,
under `typescript/sync`, `/async` and `/ast`: its main entry only gives the version, and typescript-eslint 8.76
still requires `typescript` `<6.1.0` (it accepts `@typescript/native` ≥ 7.1 only as an optional, experimental
backend, which we do not enable). The code passes both; `npx tsc6 --noEmit` runs the other one. Once
typescript-eslint and Next accept 7.x as `typescript`, the alias goes.

The suite writes into a throwaway `DATA_DIR` (`vitest.config.ts`): the gate mounts the whole
repository, `data/` included, and tests calling `logError` used to append Vitest mock errors to
the production `server.log`. A test fails if that isolation disappears. That directory is shared by
every file of the run: a file that empties or rewrites whole tables gives itself its own `DATA_DIR`
(`await vi.hoisted(...)` before importing `@/lib/db`, as `news-page-105.test.ts` does) — sharing it made
the image build fail on « database is locked » under load.

**The lint keeps a cache** (`node_modules/.cache/eslint/`, content-hashed, since 13/11/2026): 61 s cold, 3 s when
little changed — 80 % of it is the React Compiler rule, which judges each file alone, so a cached verdict holds.
ESLint invalidates it on a config change but not on a plugin upgrade: after upgrading an ESLint plugin, delete
that folder. CI lints without it.

**ESLint 10 runs plugins that still declare `^9`** (since 02/12/2026, Next 16.5.0): `eslint-plugin-react`,
`eslint-plugin-import` and `eslint-plugin-jsx-a11y`, pulled in by `eslint-config-next`, have no release accepting
ESLint 10, so `npm ls` reports `eslint` as « invalid ». They were checked by linting one trapped file under 9 and
10 (an `<img>`, a hook under a condition, a list without `key`, an image without `alt`, an anonymous default
export): the same rules fired on both. When they publish ESLint 10 support, that warning goes; until then the risk
is a rule of theirs that silently stops reporting — repeat that check after upgrading one of them (last repeated
17/12/2026, ESLint 10.17 and typescript-eslint 8.76: identical reports).

**Where the suite's time goes** (measured 13/11/2026): it is bound by the processor (~1 100 s of CPU for ~118 s,
9.4 of 12 cores busy), 41 % of it mounting jsdom in each file's fresh thread. Real-time waits barely count —
the slowest files were moved to fake clocks (`PlayerHost-echelle` 54 s → 1 s and five others) without moving the
total. `pool: "vmThreads"` was measured: 48 s and 420 s of CPU, but 10 files depend on a real realm
(`instanceof Error` from native modules, `window.location`, `performance.getEntriesByName`), `process.env` is
shared by the files a worker runs in turn (a per-file reset fixes that), and the full suite still failed about one
run in three on tests that pass alone (`AppSignature`, `cinemaRoute`, `response-framing`) — not adopted until that
is understood.

## Writing and running tests

`set -e` and no pipes: `npm test | grep` swallows the exit code, and a red test has been pushed
that way before. Read the gate's exit status before committing.

Never `git stash` in a worktree: `refs/stash` is shared by every worktree of the repository, and two sessions popped
each other's work on 11/12/2026. To compare with the previous state, copy the file (`git show HEAD:f > f`) and restore it.

Tests default to the `node` environment; a component test opts into jsdom with a
`// @vitest-environment jsdom` docblock on its first line. Files run in worker threads (`pool: "threads"`, isolated as
before) under the household's time zone, set once in `vitest.config.ts` (`process.env.TZ`): a
thread cannot change the time zone for itself, so a test must not set `TZ`. `isolate: false` was
measured and rejected — `vi.mock` doubles leaked between files and 30 to 60 tests failed by order.
**jsdom 31 re-serializes a style it is given**, as a browser does (`0` → `0px`, `+ -60px` → `- 60px`): a test comparing
a style read back with what a function builds passes the expected value through `cssSerialized`
(`src/__tests__/helpers/`) — a `not.toBe` against the raw string would always be true. It also has `matchMedia`, answering
like a computer with no preference; the player fingerprints' recorder removes it, as when they were recorded.
The DOM matchers load only under jsdom (`vitest.setup.ts`). `clearMocks` is pinned to `false` in
`vitest.config.ts` — that is Vitest 4's default, kept deliberately when moving to 5 so that no
test quietly changed meaning; flipping it is a decision to take by reading the tests it affects.

## The player's two nets, and test copies

**Two nets guard the player against regressions, and a refactor of it needs both.** The behaviour
fingerprints (`src/__tests__/empreinte/`, part of `npm test`; README there) record, under fake
timers, every log line, request, storage write and element order of 53 scenarios for the native
host, the server player and `MseSource` — a pure move must leave every file identical, and a missing
fingerprint fails. The real-browser bench (`tools/regress-lecteur/`, README there) builds a commit
into a throwaway instance and plays nine hard titles in Chromium, Firefox, WebKit and an emulated
iPhone, then compares the normalised `player.log` lines with a baseline. Three levels
(`REGRESS_MODE`): `rapide`, 6 minutes (interface only, or a dependency its own bench already proved);
`moyen`, ~18 (a targeted player change); `complet`, ~32 (a split, merge or redesign of the player).
A validated run is kept as the reference and only the candidate is played. Run it on an otherwise quiet machine
— under load from a parallel test suite it reported 6 false differences out of 34 — and pass it a
commit, not a branch. Launched from a worktree, point `REGRESS_ENV`/`REGRESS_DB` at the main
checkout's `.env` and `data/cine.db`.

**A second copy of the app acts on the real services unless told not to** (DECISIONS §145, 11/11/2026).
The bench instance (`regress.sh start`) and any trial instance run with production's addresses and keys, so
every background task started in `src/instrumentation.ts` would act on the real Jellyfin, Jellyseerr or paid
APIs, from a copied database that lacks part of the state — on 10/11/2026 a bench instance left up for seven
hours kept undoing the request masking of 92 titles. `CINE_BACKGROUND_JOBS=off` (`src/lib/backgroundJobs.ts`)
starts the server with none of them, only the read-only catalogue warm-ups; `regress.sh` sets it. Each
`start…()` in `instrumentation.ts` sits behind `if (jobs)`, and `background-jobs.test.ts` fails if a new one
does not — adding a task means deciding whether a test copy may run it. Even so, read a test instance's
`docker logs` two minutes after it starts, and do not leave one up for hours.

## Benches

**Benches live in `benches/`, beside the suite, all skipped unless given their input — a file list, a library root, a build; each header names its variable.** `npx vitest run <name>` finds them there by name.
`reprise.spec.ts` proves, on a real file, that the bytes the resume cache keeps reopen it at a
position and produce the first segment with nothing else.
`truehd-bench.spec.ts`
decodes a real TrueHD track through the player's whole chain and prints each channel's level, to
compare with `ffmpeg astats` — the only proof of that decoder, since no synthetic TrueHD can be
made. `bench.spec.ts` checks
what the remuxer *produces* (bytes, to be decoded by ffmpeg and compared against ffprobe);
`cout.spec.ts` measures what it *costs* — reads, bytes and milliseconds for the header, the open,
the first segment and a seek. The second answers "why is it slow" without guessing: it established
that launching is bound by bytes, not by CPU, and its header carries the numbers measured on this
library. The other three survey rather than prove: `audit.spec.ts` asks every file in a
library the player's questions, `subs.spec.ts` lists its subtitle codecs, and `raps.spec.ts`
measures what a seek costs in one file. `activite-bench.spec.ts` times the Activity overview's
work on the real logs, mounted read-only (DECISIONS §82). `library-check-bench.spec.ts` runs the library check (DECISIONS §90)
on a real installation — the production's addresses and keys, a throwaway `DATA_DIR`, the media
mounted read-only — and writes nothing but its own result. Four guard the AAC decisions (DECISIONS §62):
`aac-regress-bench.spec.ts` writes, per track, the decision and the hash of the audio init and first
segments — run it on the code before and after an audio change, with `AAC_UA` set to a WebKit and a
Chromium user agent, and only the tracks meant to change may differ; `aac-census-bench.spec.ts`
classes every AAC track of a library by `aacPlan`'s decision; `aac-pce-bench.spec.ts` checks the
lossless PCE rewrite and writes the browser probe's files; `aac-wasm-bench.spec.ts` prints each
channel's level through the WebAssembly AAC decoder, to compare with `ffmpeg astats`.
`audio-ref-bench.spec.ts` is the reference for the decoded sound since mediabunny was removed (19/11/2026,
DECISIONS §197): per audio track, the hash of the packets our reader returns and of 30 s of decoded Float32 planes
through `SoftwareAudioTrack.samples()`, from 0 s, three seek points and the last minute. Run it before and after a
change to the packet reader, a decoder module or libFLAC, on the same list; every line except `ms` must be identical.
Its first reference was taken on the chain proved identical to the sample to mediabunny on 100 library tracks.
`ffmpeg-wasm-regress-bench.spec.ts` guards the TrueHD and AAC WebAssembly modules across an FFmpeg version change:
per TrueHD/AAC track listed in `FFW_LIST`, the SHA-256 of the delivered floats and each channel's
level, from 0 s, after two seeks and on a fresh decoder mid-film — run it with the old and the new
module on the same list and compare line by line. The third FFmpeg module, AC-3/E-AC3/DTS, is not in
it: `audio-ref-bench.spec.ts` is what guards that one.
`remux-hash-bench.spec.ts` writes the SHA-256 of the init and media segments the remuxer produces from
0 s and after two seeks — before and after any change to the muxer or remuxer, every byte must match.
`audio-gap-bench.spec.ts` writes, per audio track at 0 s and inside a late-sound gap, the delivery
decision, `audioLeadGap`'s answer and the hash of the first audio segments (DECISIONS §148);
`queue-sans-son-bench.spec.ts` measures how many bytes of picture separate the end of a short audio track
from the end of the file, against the buffers' caps. `zone-bench.spec.ts` damages four copies of an
extract (never a library file) and reads each like the native player, and `zone-regress-bench.spec.ts`
proves on healthy files that the unreadable-zone detection changes no byte (DECISIONS §93);
`integrity-bench.spec.ts` times the integrity check's re-read against the disk's raw throughput.
`fuzz.spec.ts` (`FUZZ=1`) plays thousands of random sequences of seeks, pauses, network cuts and
closed sources on `MseSource` against a faithful fake browser, and checks invariants; `sweep.spec.ts`
remuxes a few seconds of every listed file at 15, 50 and 85 % for an outside decoder to check.
`repliques-bench.spec.ts` measures where dialogue lines come from and the index's size, and
`repliques-search-bench.spec.ts` times `searchDialogue` on a *copy* of `repliques.db` (DECISIONS §88);
`stats-scan-bench.spec.ts` measures how long the Statistics storage scan holds the event loop, read-only;
`compression-reelle.spec.ts` is what `tools/compression-reelle/run.sh` runs against a real build.
