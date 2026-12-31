// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

/**
 * Les commandes du film servent aussi la bande-annonce (DECISIONS.md §218) : les mêmes boutons, moins ce
 * qui n'a de sens que pour un film — et sans rien demander au serveur sur le film qu'elle annonce.
 */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
const { PlayerControls } = await import("@/components/PlayerControls");
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Popup({ trailer }: { trailer?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const noop = () => {};
  return (
    <div ref={containerRef}>
      <video ref={videoRef} />
      <PlayerControls trailer={trailer} videoRef={videoRef} containerRef={containerRef} itemId="film" title="Inception — Bande-annonce" onClose={noop} onMinimize={noop}
        onTogglePlaybackInfo={noop} audioTracks={[]} currentAudioId={null} onChangeAudio={noop} subtitleTracks={[]} currentSubtitleId={null}
        onChangeSubtitle={noop} hidden={false} loading={false} introSkip={null} creditsStart={null} nextEpisode={null} onAdvance={noop} />
    </div>
  );
}
const buttons = () => [...document.querySelectorAll("[data-player-nav]")].map((b) => b.getAttribute("data-player-nav"));

it("garde lecture, sauts, barre, son et fermeture, sans les menus du film", async () => {
  const fetched = vi.fn(async () => ({ ok: false, json: async () => null }));
  vi.stubGlobal("fetch", fetched);
  render(<Popup trailer />);
  await act(async () => {});
  expect(buttons()).toEqual(expect.arrayContaining(["close", "mute", "skip-back", "playpause", "skip-fwd", "seek"]));
  const own = buttons();
  expect(fetched).not.toHaveBeenCalled();
  cleanup();
  render(<Popup />);
  await act(async () => {});
  const film = buttons();
  expect(own.filter((b) => !film.includes(b))).toEqual([]);
  expect(film.length).toBeGreaterThan(own.length);
});
