// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrailerSettings } from "@/lib/trailers/useTrailerSettings";

const lab = vi.hoisted(() => ({
  settings: undefined as TrailerSettings | undefined,
  reduced: false,
  visible: true,
  asked: [] as { itemId: string; signal: AbortSignal }[],
  answer: (itemId: string): Promise<unknown> => Promise.resolve({ state: "ready", src: `/t/${itemId}`, start: 3, bars: 0.131 }),
}));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/lib/trailers/useTrailerSettings", () => ({ useTrailerSettings: () => lab.settings }));
vi.mock("@/lib/reducedMotion", () => ({ usePrefersReducedMotion: () => lab.reduced }));
vi.mock("@/lib/usePageVisible", () => ({ usePageVisible: () => lab.visible }));
vi.mock("@/lib/trailers/ready", () => ({
  requestTrailer: (itemId: string, signal: AbortSignal) => {
    lab.asked.push({ itemId, signal });
    return lab.answer(itemId);
  },
}));

const { HeroTrailer } = await import("@/components/cinema/HeroTrailer");
const { useHeroTrailer, useHeroTrailerTarget } = await import("@/lib/trailers/useHeroTrailer");

const { trailerSubtitlesWanted } = await import("@/lib/trailers/useTrailerSubtitles");

const play = vi.fn(async () => {});
const pause = vi.fn();
const target = (n: number, delayMs = 950) => ({ key: `f${n}`, itemId: `film${n}`, delayMs, subtitles: false });
const onShown = vi.fn();
const onSilenced = vi.fn();
const onEnded = vi.fn();
const videoRef = createRef<HTMLVideoElement>();
const banner = (title: ReturnType<typeof target> | null, muted = true) => (
  <HeroTrailer target={title} muted={muted} wide={false} videoRef={videoRef} onSilenced={onSilenced} onShown={onShown} onEnded={onEnded} />
);
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const states = () => [...document.querySelectorAll<HTMLElement>("[data-hero-trailer]")].map((e) => e.dataset.heroTrailer);

beforeEach(() => {
  vi.useFakeTimers();
  lab.settings = { enabled: true, banner: true, fallback: true };
  lab.reduced = false;
  lab.visible = true;
  lab.asked = [];
  onShown.mockReset();
  onEnded.mockReset();
  onSilenced.mockReset();
  play.mockClear();
  pause.mockClear();
  Object.assign(HTMLMediaElement.prototype, { play, pause, load: vi.fn() });
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("la bande-annonce de la bannière", () => {
  it("se prépare d'avance, part après le délai demandé, et ne se montre qu'en mouvement", async () => {
    render(banner(target(1)));
    await wait(400);
    expect(lab.asked).toHaveLength(1);
    expect(play).not.toHaveBeenCalled();
    await wait(500);
    expect(play).not.toHaveBeenCalled();
    await wait(60);
    expect(play).toHaveBeenCalled();
    expect(states()).toEqual(["loading"]);
    fireEvent.playing(document.querySelector("video")!);
    expect(states()).toEqual(["shown"]);
    expect(onShown).toHaveBeenLastCalledWith("f1");
    expect(videoRef.current).toBe(document.querySelector("video"));
  });

  it("revenue d'une fiche, elle ne se dit à l'écran qu'une fois repartie", async () => {
    const { rerender } = render(banner(target(1)));
    await wait(1000);
    fireEvent.playing(document.querySelector("video")!);
    rerender(banner(null));
    await wait(1000);
    onShown.mockClear();
    rerender(banner(target(1)));
    await wait(100);
    expect(onShown).not.toHaveBeenCalled();
    await wait(1000);
    fireEvent.playing(document.querySelector("video")!);
    expect(onShown).toHaveBeenLastCalledWith("f1");
  });

  it("ne demande rien pour une affiche seulement traversée", async () => {
    const { rerender } = render(banner(target(1)));
    await wait(200);
    rerender(banner(target(2)));
    await wait(200);
    expect(lab.asked).toEqual([]);
  });

  it("abandonne la demande d'une affiche quittée", async () => {
    lab.answer = () => new Promise(() => {});
    const { rerender } = render(banner(target(1)));
    await wait(400);
    rerender(banner(null));
    expect(lab.asked[0].signal.aborted).toBe(true);
    lab.answer = (itemId) => Promise.resolve({ state: "ready", src: `/t/${itemId}`, start: 3, bars: 0.131 });
  });

  it("se fige, le temps que le visuel suivant soit là, puis disparaît", async () => {
    const { rerender } = render(banner(target(1)));
    await wait(1000);
    fireEvent.playing(document.querySelector("video")!);
    rerender(banner(target(2)));
    expect(states()).toEqual(["leaving"]);
    expect(pause).toHaveBeenCalled();
    expect(onShown).toHaveBeenLastCalledWith(null);
    await wait(500);
    expect(states()).not.toContain("leaving");
  });

  it("attend sous un écran d'accueil ou une annonce", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    render(banner(target(1)));
    await wait(3000);
    expect(play).not.toHaveBeenCalled();
    dialog.remove();
    await wait(600);
    expect(play).toHaveBeenCalled();
  });

  it("s'arrête quand la page est cachée, prévient à la fin, laisse le visuel si la vidéo casse", async () => {
    const { rerender } = render(banner(target(1)));
    await wait(1000);
    fireEvent.playing(document.querySelector("video")!);
    lab.visible = false;
    rerender(banner(target(1)));
    expect(pause).toHaveBeenCalled();
    fireEvent.ended(document.querySelector("video")!);
    expect(onEnded).toHaveBeenCalledWith("f1");
    fireEvent.error(document.querySelector("video")!);
    expect(states()).toEqual([]);
  });

  it("suit le bouton du son", async () => {
    const { rerender } = render(banner(target(1)));
    await wait(1000);
    rerender(banner(target(1), false));
    expect(document.querySelector("video")!.muted).toBe(false);
  });

  it("joue muet quand le navigateur refuse le son, et le dit", async () => {
    play.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    render(banner(target(1), false));
    await wait(1000);
    expect(onSilenced).toHaveBeenCalledTimes(1);
    expect(document.querySelector("video")!.muted).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
  });
});

describe("le son de la bannière", () => {
  beforeEach(() => localStorage.clear());

  it("est coupé au départ, et le choix survit à un rechargement", () => {
    const first = renderHook(() => useHeroTrailer());
    expect(first.result.current.muted).toBe(true);
    act(() => first.result.current.toggleMuted());
    first.unmount();
    const second = renderHook(() => useHeroTrailer());
    expect(second.result.current.muted).toBe(false);
    act(() => second.result.current.toggleMuted());
    second.unmount();
    expect(renderHook(() => useHeroTrailer()).result.current.muted).toBe(true);
  });

  it("refusé par le navigateur, il revient au premier geste sans que le choix soit perdu", () => {
    localStorage.setItem("cine:trailer-sound", "on");
    const { result } = renderHook(() => useHeroTrailer());
    act(() => result.current.onSilenced());
    expect(result.current.muted).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(result.current.muted).toBe(false);
    expect(localStorage.getItem("cine:trailer-sound")).toBe("on");
  });

  it("refusé par le navigateur, le bouton du son le remet en un clic", () => {
    localStorage.setItem("cine:trailer-sound", "on");
    const { result } = renderHook(() => useHeroTrailer());
    const button = document.body.appendChild(document.createElement("button"));
    button.dataset.trailerSound = "";
    act(() => result.current.onSilenced());
    fireEvent.pointerDown(button);
    act(() => result.current.toggleMuted());
    expect(result.current.muted).toBe(false);
  });
});

describe("quel titre joue", () => {
  const choose = (over: Partial<{ key: string | null; itemId: string | null; onScreen: boolean; chosen: boolean }> = {}) => {
    const { key, itemId, onScreen, chosen } = { key: "f1", itemId: "film1", onScreen: true, chosen: true, ...over };
    return renderHook(
      (props: { key: string | null; chosen: boolean }) => {
        const hero = useHeroTrailer();
        return { hero, target: useHeroTrailerTarget(props.key, itemId, onScreen, props.chosen, hero) };
      },
      { initialProps: { key, chosen } },
    );
  };

  it("celui d'une affiche choisie, jamais celui du carrousel, qui tourne seul (30/12/2026)", () => {
    expect(choose().result.current.target).toEqual({ key: "f1", itemId: "film1", delayMs: 2000, subtitles: false });
    expect(choose({ chosen: false }).result.current.target).toBeNull();
  });

  it("demande les sous-titres quand l'installation en prépare et que l'appareil ne les a pas coupés", () => {
    lab.settings = { enabled: true, banner: true, fallback: true, subtitles: true };
    expect(choose().result.current.target?.subtitles).toBe(true);
    act(() => trailerSubtitlesWanted.set(false));
    expect(choose().result.current.target?.subtitles).toBe(false);
    act(() => trailerSubtitlesWanted.set(true));
  });

  it("ne joue rien : option coupée, moins de mouvement, autre écran, titre sans fichier", () => {
    expect(choose({ onScreen: false }).result.current.target).toBeNull();
    expect(choose({ itemId: null }).result.current.target).toBeNull();
    lab.reduced = true;
    expect(choose().result.current.target).toBeNull();
    lab.reduced = false;
    lab.settings = { enabled: true, banner: false, fallback: true };
    expect(choose().result.current.target).toBeNull();
    lab.settings = undefined;
    expect(choose().result.current.target).toBeNull();
  });

  it("ne repart pas une fois finie ; un autre titre la libère", () => {
    const { result, rerender } = choose();
    act(() => result.current.hero.finish("f1"));
    expect(result.current.target).toBeNull();
    rerender({ key: "f2", chosen: true });
    rerender({ key: "f1", chosen: true });
    expect(result.current.target).not.toBeNull();
  });
});
