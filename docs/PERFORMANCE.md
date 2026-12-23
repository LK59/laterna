# Playback speed: Laterna and the Jellyfin web client

How long a viewer waits between a press and the picture, in Laterna and in the web client that ships with
Jellyfin: same films, same browser, same Jellyfin server.

## Results

Measured on 23 December 2026: Laterna 10.71.4, Jellyfin 12.4.0, Chromium 153 on Linux. Each film is a 1080p
H.264 MKV; what changes from one to the next is the sound. The faster player is in bold.

<!-- results -->
| Default sound | Open: Laterna | Open: Jellyfin | Far skip: Laterna | Far skip: Jellyfin | Language: Laterna | Language: Jellyfin |
|---|---|---|---|---|---|---|
| AC-3 | **0.42 s** | 3.25 s | **0.66 s** | 3.30 s | **0.92 s** | 7.58 s |
| AAC | **0.25 s** | 0.56 s | 0.29 s | **0.15 s** | — | — |

Medians of 10 opens, 15 far skips and 6 to 7 language switches per film and per player.
<!-- /results -->

**The sound makes the difference.** This Chromium cannot decode AC-3, E-AC-3 or DTS. Jellyfin then converts the
sound on the server, and starts that work again at each far skip and each language switch. Laterna reads the file
as it is and converts the sound in the tab. When the browser already plays the sound, both players read the file
directly and both are quick.

## Where Laterna is not ahead

- **Skips in a film with AAC sound**: the Jellyfin web client answers faster, by about a tenth of a second.
- **Server work**: over three minutes of playback, the processor time spent by the server was about the same with
  both players (22 to 25 s for Laterna, 17 to 27 s for the Jellyfin web client, idle deducted, one run per case).
  Laterna avoids the transcode but reads about twice as far ahead, and the browser itself works more. These films
  needed only their sound converted; a film whose picture has to be re-encoded was not measured.

## Method

[`tools/bench-comparatif/`](../tools/bench-comparatif/) (its README is in French) drives a real browser with
Playwright and presses each player's own buttons.

- **Open**: from the press on Play to the first picture (`requestVideoFrameCallback`), from the start of the film,
  in a fresh browser context. A first, uncounted run warms each player up, and the order of the two alternates.
- **Far skip**: from the click on the progress bar to the first picture at the new position. Targets are drawn
  from a fixed seed and are the same for both.
- **Language switch**: from the choice in the menu to playback running again. It is not the first audible sound:
  neither browser gives a comparable way to hear it.
- The bench waits until nothing else is playing on the server, and drops a run if a playback starts.
- The Jellyfin web client is measured as shipped, without the Lumen plugin, which would replace its player.

## Limits

- The browser runs on the server machine. A real network adds its own delay to both players.
- Chromium on Linux is not every browser. One that decodes AC-3 or E-AC-3 itself would narrow the gap, and the
  native Jellyfin apps play more formats directly than the web client does.
- In WebKit for Linux, which is not Safari, the AC-3 film gave the same trend: open 1.87 s against 3.41 s, far
  skip 1.03 s against 3.20 s, language switch 2.61 s against 7.90 s (two of five Jellyfin switches had not resumed
  after 60 s).
- 4K, HDR and HEVC films are not covered: Chromium on Linux does not decode HEVC.
