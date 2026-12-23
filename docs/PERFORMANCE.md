# Playback speed: Laterna and the Jellyfin web client

How long a viewer waits between a press and the picture, in Laterna and in the web client that ships with
Jellyfin: same films, same browser, same Jellyfin server.

## Results

Measured on 23 December 2026: Laterna 10.71.4, Jellyfin 12.4.0, Chromium 153 on Linux. Each film is a 1080p
H.264 MKV; what changes from one to the next is the sound. Two films were picked by hand, the five others drawn at
random, one per sound format (FLAC had a single candidate). The faster player is in bold; a dash means the film has a single language.

<!-- results -->
| Default sound | Open: Laterna | Open: Jellyfin | Far skip: Laterna | Far skip: Jellyfin | Language: Laterna | Language: Jellyfin |
|---|---|---|---|---|---|---|
| AC-3 | **0.42 s** | 3.25 s | **0.66 s** | 3.30 s | **0.92 s** | 7.58 s |
| AC-3 5.1 | **0.29 s** | 2.85 s | **0.37 s** | 2.46 s | **0.86 s** | 5.16 s |
| E-AC-3 5.1 | **0.45 s** | 2.05 s | **0.49 s** | 1.75 s | **0.76 s** | 4.34 s |
| DTS 5.1 | **0.55 s** | 3.60 s | **0.76 s** | 3.59 s | **1.34 s** | 5.38 s |
| FLAC | **0.26 s** | 1.32 s | 1.33 s | **0.90 s** | — | — |
| AAC | **0.25 s** | 0.56 s | 0.29 s | **0.15 s** | — | — |
| AAC | **0.34 s** | 0.59 s | 0.31 s | **0.27 s** | — | — |

Medians of 8 to 10 opens, 6 to 15 far skips and 3 to 8 language switches per film and per player.
<!-- /results -->

**The sound makes the difference.** This Chromium cannot decode AC-3, E-AC-3 or DTS. Jellyfin then converts the
sound on the server, and starts that work again at each far skip and each language switch. Laterna reads the file
as it is and converts the sound in the tab. Over those four films, the median is 0.44 s against 3.05 s to open,
0.57 s against 2.88 s for a far skip, 0.89 s against 5.27 s to switch language. When the browser already plays the
sound (AAC, FLAC), both players read the file directly and the gap narrows.

## Where Laterna is not ahead

- **Far skips in a film with AAC or FLAC sound**: the Jellyfin web client answers faster, by 0.04 to 0.14 s with
  AAC and 0.4 s with FLAC.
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
- Skips that show no picture within 60 s are left out of the medians. There were none for Laterna and four for the
  Jellyfin web client: three of 16 on the E-AC-3 film, one of 30 on the first AC-3 film. Their cause was not
  looked into.
- The bench waits until nothing else is playing on the server, and drops a run if a playback starts.
- The Jellyfin web client is measured as shipped, without the Lumen plugin, which would replace its player.

## Limits

- The browser runs on the server machine. A real network adds its own delay to both players.
- Chromium on Linux is not every browser. One that decodes AC-3 or E-AC-3 itself would narrow the gap, and the
  native Jellyfin apps play more formats directly than the web client does.
- In WebKit for Linux, which is not Safari, the first AC-3 film gave the same trend: open 1.87 s against 3.41 s, far
  skip 1.03 s against 3.20 s, language switch 2.61 s against 7.90 s (two of five Jellyfin switches had not resumed
  after 60 s).
- 4K, HDR and HEVC films are not covered: Chromium on Linux does not decode HEVC.
