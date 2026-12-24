// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import { useRef } from "react";

// Chasse aux défauts du 24/12/2026, commandes du lecteur : clic droit sur la barre, refus de l'épisode suivant à la
// fin, bouton du son à zéro, saut en attente d'une rafale, vitesse perdue à la reconstruction.

vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));

import { PlayerControls } from "@/components/PlayerControls";
import { clearSessionSpeed } from "@/lib/sessionSpeed";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => null }));
  clearSessionSpeed();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const noop = () => {};

function Harness(props: Partial<React.ComponentProps<typeof PlayerControls>>) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={containerRef}>
      <video ref={videoRef} />
      <PlayerControls
        videoRef={videoRef}
        containerRef={containerRef}
        itemId="item-1"
        title="Un titre"
        onClose={noop}
        onMinimize={noop}
        onTogglePlaybackInfo={noop}
        audioTracks={[]}
        currentAudioId={null}
        onChangeAudio={noop}
        subtitleTracks={[]}
        currentSubtitleId={null}
        onChangeSubtitle={noop}
        hidden={false}
        loading={false}
        introSkip={null}
        creditsStart={null}
        nextEpisode={null}
        onAdvance={noop}
        {...props}
      />
    </div>
  );
}

/** Un film de 2 000 s sur une barre de 200 px, en lecture : un pixel vaut dix secondes. */
async function open(props: Partial<React.ComponentProps<typeof PlayerControls>> = {}, at = 100) {
  const view = render(<Harness {...props} />);
  const video = view.container.querySelector("video")!;
  const writes: number[] = [];
  let position = at;
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => position,
    set: (v: number) => {
      position = v;
      writes.push(v);
    },
  });
  Object.defineProperty(video, "duration", { value: 2000, configurable: true });
  Object.defineProperty(video, "paused", { value: false, configurable: true });
  const input = view.container.querySelector(".player-seek") as HTMLInputElement;
  const bar = input.parentElement!;
  bar.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 20, right: 200, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
  await act(async () => {
    video.dispatchEvent(new Event("durationchange"));
    video.dispatchEvent(new Event("play"));
    video.dispatchEvent(new Event("timeupdate"));
  });
  const tick = (to: number) =>
    act(async () => {
      position = to;
      video.dispatchEvent(new Event("timeupdate"));
    });
  return { ...view, video, input, bar, writes, tick };
}

describe("clic droit sur la barre de progression", () => {
  it("ne commence aucun glissement et ne fait sauter le film nulle part", async () => {
    const { input, bar, writes, tick } = await open();
    await act(async () => void fireEvent.mouseDown(input, { clientX: 75, button: 2 }));
    await act(async () => void fireEvent.contextMenu(input, { button: 2 }));
    // Le menu a avalé le `mouseup` : la barre ne suit pas le survol, et le film la mène toujours.
    await act(async () => void fireEvent.mouseMove(bar, { clientX: 120 }));
    expect(Number(input.value)).toBe(100);
    await tick(130);
    expect(Number(input.value)).toBe(130);
    // Et s'il arrive (Windows), il ne valide rien.
    await act(async () => void fireEvent.mouseUp(input, { clientX: 75, button: 2 }));
    expect(writes).toEqual([]);
  });

  it("Ctrl+clic sur Mac : le menu qui s'ouvre abandonne le glissement", async () => {
    const { input, writes, tick } = await open();
    await act(async () => void fireEvent.mouseDown(input, { clientX: 75, button: 0, ctrlKey: true }));
    expect(Number(input.value)).toBe(750);
    await act(async () => void fireEvent.contextMenu(input, { button: 0, ctrlKey: true }));
    expect(Number(input.value)).toBe(100);
    await tick(130);
    expect(Number(input.value)).toBe(130);
    await act(async () => void fireEvent.mouseUp(input, { clientX: 75 }));
    expect(writes).toEqual([]);
  });

  it("le clic ordinaire saute toujours où est le curseur", async () => {
    const { input, writes } = await open();
    await act(async () => void fireEvent.mouseDown(input, { clientX: 75 }));
    await act(async () => void fireEvent.mouseUp(input, { clientX: 75 }));
    expect(writes).toEqual([750]);
  });
});

describe("refuser l'épisode suivant quand l'épisode est à sa fin", () => {
  const next = { nextEpisode: { itemId: "e2", title: "Série — S01E02 · Suite" } };
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it("sans repère de générique, « Regarder le générique » retire la carte et rien ne s'enchaîne", async () => {
    vi.useFakeTimers();
    const onAdvance = vi.fn();
    const { container, tick } = await open({ ...next, onAdvance });
    await tick(1999.5);
    const credits = container.querySelector<HTMLButtonElement>("[data-player-next-up-credits]")!;
    await act(async () => void credits.click());
    expect(container.querySelector("[data-player-next-up-credits]")).toBeNull();
    await wait(15_000);
    expect(onAdvance).not.toHaveBeenCalled();
    // La suite reste à portée d'un appui.
    await act(async () => void container.querySelector<HTMLButtonElement>("[data-player-credits-next]")!.click());
    expect(onAdvance).toHaveBeenCalledTimes(1);
  });

  it("un refus fait pendant le générique ne vaut toujours pas pour la fin (26/10/2026)", async () => {
    vi.useFakeTimers();
    const onAdvance = vi.fn();
    const { container, tick } = await open({ ...next, onAdvance, creditsStart: 1900 });
    await tick(1905);
    await act(async () => void container.querySelector<HTMLButtonElement>("[data-player-next-up-credits]")!.click());
    expect(container.querySelector("[data-player-next-up-credits]")).toBeNull();
    await tick(1999.5);
    expect(container.querySelector("[data-player-next-up-credits]")).not.toBeNull();
    // Refusée là aussi, elle s'en va ; revenu en arrière, la carte se représente à la fin.
    await act(async () => void container.querySelector<HTMLButtonElement>("[data-player-next-up-credits]")!.click());
    await wait(15_000);
    expect(onAdvance).not.toHaveBeenCalled();
    await tick(500);
    // Commandes masquées, la position n'est reprise qu'une fois par seconde.
    await wait(1100);
    await tick(1999.5);
    expect(container.querySelector("[data-player-next-up-credits]")).not.toBeNull();
  });
});

describe("le bouton du son après un volume mis à zéro", () => {
  const slider = (c: HTMLElement) => c.querySelector<HTMLInputElement>('[data-player-nav="volume"]')!;
  const mute = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-player-nav="mute"]')!;

  it("rend le volume d'avant le geste, pas le dernier cran avant zéro", async () => {
    const { container, video } = await open();
    video.volume = 0.8;
    for (const value of ["0.5", "0.05", "0"]) await act(async () => void fireEvent.change(slider(container), { target: { value } }));
    expect(video.volume).toBe(0);
    expect(video.muted).toBe(true);
    await act(async () => void fireEvent.click(mute(container)));
    expect(video.volume).toBe(0.8);
    expect(video.muted).toBe(false);
  });

  it("film ouvert avec un volume retenu à zéro : le bouton rend du son ; sinon il ne touche que le muet", async () => {
    const { container, video } = await open();
    video.volume = 0;
    video.muted = false;
    await act(async () => void fireEvent.click(mute(container)));
    expect(video.volume).toBe(0.5);
    expect(video.muted).toBe(false);
    await act(async () => void fireEvent.click(mute(container)));
    expect([video.volume, video.muted]).toEqual([0.5, true]);
  });
});

describe("un saut choisi juste après une rafale de ±10 s", () => {
  it("n'est pas écrasé par la cible de la rafale restée en attente", async () => {
    vi.useFakeTimers();
    const { input, writes } = await open();
    for (let i = 0; i < 3; i++) await act(async () => void fireEvent.keyDown(window, { key: "ArrowRight" }));
    await act(async () => void fireEvent.mouseDown(input, { clientX: 120 }));
    await act(async () => void fireEvent.mouseUp(input, { clientX: 120 }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(writes).toEqual([110, 1200]);
  });

  it("la rafale seule arrive toujours à sa cible", async () => {
    vi.useFakeTimers();
    const { writes } = await open();
    for (let i = 0; i < 3; i++) await act(async () => void fireEvent.keyDown(window, { key: "ArrowRight" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(writes).toEqual([110, 130]);
  });
});

describe("la vitesse choisie tient toute la séance", () => {
  const choose = async (container: HTMLElement, label: string) => {
    await act(async () => void fireEvent.click(container.querySelector('[data-player-nav="more"]')!));
    await act(async () => void fireEvent.click(container.querySelector('[data-player-nav="speed"]')!));
    await act(async () => void fireEvent.click(screen.getByText(label)));
  };

  it("survit au rechargement de l'élément, passe à l'élément suivant, et s'oublie avec la séance", async () => {
    const first = await open();
    await choose(first.container, "1.5x");
    // `defaultPlaybackRate` : ce que la norme remet dans `playbackRate` à chaque nouvelle source.
    expect([first.video.playbackRate, first.video.defaultPlaybackRate]).toEqual([1.5, 1.5]);
    first.unmount();
    const second = await open();
    expect([second.video.playbackRate, second.video.defaultPlaybackRate]).toEqual([1.5, 1.5]);
    second.unmount();
    clearSessionSpeed();
    const other = await open();
    expect(other.video.playbackRate).toBe(1);
  });
});
