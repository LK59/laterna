// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import type { OfflineDownload } from "@/lib/offline/downloads";

/**
 * L'hôte du lecteur hors ligne quand son moteur est perdu, quand la reprise n'est pas encore préparée, et
 * sous la minuterie de veille (chasse aux défauts du 24/12/2026). Harnais de offline-player-episodes.
 */
const saved = vi.fn<(id: string, seconds: number) => void>();
const savePaused = vi.fn();
const reportPlayback = vi.fn();
let getPosition: () => number = () => -1;
let list: OfflineDownload[] = [];

const { NotReady, VersionChanged } = vi.hoisted(() => ({ NotReady: class extends Error {}, VersionChanged: class extends Error {} }));
interface Made {
  startAt: number;
  closed: boolean;
  lost: boolean;
  events: { onLost: (why: "closed" | "version") => void; onError: (m: string) => void };
}
let made: Made[] = [];
let refusal: Error | null = null;

vi.mock("@/components/PlaybackProvider", () => ({ usePlayback: () => ({ mode: "full", play: vi.fn(), close: vi.fn(), minimize: vi.fn(), expand: vi.fn() }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string, v?: { error?: string }) => (v?.error ? `${k}: ${v.error}` : k), useLocale: () => ({ locale: "fr" }) }));
vi.mock("@/components/PlayerControls", () => ({ PlayerControls: () => null }));
vi.mock("@/components/MiniPlayer", () => ({ MiniPlayerChrome: () => null, useMiniPlayerDrag: () => ({ pos: { x: 0, y: 0 }, size: { width: 0, height: 0 }, isDragging: false, handlers: {} }) }));
vi.mock("@/components/PlaybackInfoPanel", () => ({ PlaybackInfoPanel: () => null }));
vi.mock("@/lib/playerHistory", () => ({ usePlayerBackClose: () => {} }));
vi.mock("@/lib/usePlayerFocus", () => ({ usePlayerFocus: () => {} }));
vi.mock("@/lib/reportClientError", () => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/reportPlayback", () => ({ reportPlayback: (...args: unknown[]) => reportPlayback(...args) }));
vi.mock("@/lib/usePlaybackSession", () => ({
  usePlaybackSession: (position: () => number) => {
    getPosition = position;
    return { stop: async () => {}, savePaused };
  },
}));
vi.mock("@/lib/offline/deviceStore", () => ({ deviceStore: { readVideo: async (_a: string, _i: string, _o: number, n: number) => new Uint8Array(n) }, deviceStoreSupported: () => true }));
vi.mock("@/lib/offline/offlineEngine", () => ({
  OFFLINE_OPEN_GUARD_MS: 40_000,
  OfflineNotReady: NotReady,
  OfflineVersionChanged: VersionChanged,
  OfflineEngine: class {
    stage = refusal ? "index des fragments" : "premier fragment";
    private readonly own: Made;
    constructor(_v: unknown, _s: unknown, _d: unknown, events: Made["events"]) {
      this.own = { startAt: -1, closed: false, lost: false, events };
      made.push(this.own);
    }
    get lost() {
      return this.own.lost && !this.own.closed;
    }
    open(at: number) {
      this.own.startAt = at;
      return refusal ? Promise.reject(refusal) : Promise.resolve();
    }
    close() {
      this.own.closed = true;
    }
    describe() {
      return { mime: null, fragments: 0, lastFragmentAt: null };
    }
  },
}));
vi.mock("@/lib/offline/downloads", () => ({
  useOfflineDownloads: () => list,
  offlineDownloadById: (id: string) => list.find((d) => d.id === id) ?? null,
  offlineAccount: () => "acc",
  saveOfflinePosition: (id: string, seconds: number) => saved(id, seconds),
  markOfflineWatched: vi.fn(async () => {}),
  holdOfflinePlayback: () => () => {},
}));

import { OfflinePlayerHost, offlineSourceFor } from "@/components/offline/OfflinePlayerHost";
import { sleepTimerStore } from "@/lib/sleepTimer";
import { reportClientError } from "@/lib/reportClientError";

const film = (change: Partial<OfflineDownload> = {}): OfflineDownload =>
  ({ id: "f1", itemId: "item", radarrId: 1, title: "Un film", year: null, runtimeSeconds: 6000, quality: "standard", codec: "h264", audioIndex: 1, audioLabel: "Français", audioTracks: [], generation: 1, expectedBytes: 1000, serverBytes: 1000, serverDone: false, bytes: 100, state: "downloading", error: null, createdAt: 1, positionSeconds: 0, hasPoster: false, ...change }) as OfflineDownload;

let visibility: "visible" | "hidden" = "visible";
const show = (state: "visible" | "hidden") => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
};

async function mount(resumeAt = 0) {
  const view = render(<OfflinePlayerHost session={{ itemId: "item", title: "Un film", resumeAt, offline: { id: "f1" }, openId: 1 }} mode="full" />);
  await act(async () => {});
  const video = document.querySelector("video")!;
  let now = 0;
  Object.defineProperty(video, "currentTime", { get: () => now, set: (v: number) => (now = v), configurable: true });
  const at = (seconds: number) => {
    now = seconds;
    video.dispatchEvent(new Event("timeupdate"));
  };
  return { view, at, video };
}

beforeEach(() => {
  made = [];
  refusal = null;
  list = [film()];
  visibility = "visible";
  saved.mockClear();
  savePaused.mockClear();
  reportPlayback.mockClear();
  vi.mocked(reportClientError).mockClear();
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  sleepTimerStore.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("une reprise pas encore préparée (C4)", () => {
  it("le dit, et n'écrit aucune position", async () => {
    refusal = new NotReady("passage pas encore préparé");
    const { view } = await mount(3600);
    expect(document.body.textContent).toContain("player.downloads.notReadyYet");
    expect(document.body.textContent).not.toContain("player.downloads.playFailed");
    view.unmount();
    expect(saved).not.toHaveBeenCalled();
  });

  it("et le message reste : la garde d'ouverture ne le remplace pas par une panne", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      refusal = new NotReady("passage pas encore préparé");
      await mount(3600);
      act(() => void vi.advanceTimersByTime(41_000));
      expect(document.body.textContent).toContain("player.downloads.notReadyYet");
      expect(document.body.textContent).not.toContain("player.downloads.playFailed");
      expect(reportClientError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("la source reprise par iOS en arrière-plan (P3)", () => {
  it("au retour, un moteur neuf à la même position ; le zéro de l'élément vidé ne part nulle part", async () => {
    const { at } = await mount();
    at(1200);
    show("hidden");
    made[0].lost = true;
    await act(async () => made[0].events.onLost("closed"));
    expect(made).toHaveLength(1); // cachée : la source neuve serait reprise aussi
    saved.mockClear();
    act(() => {
      show("visible");
      // Débranché, l'élément annonce zéro.
      at(0);
    });
    expect(made).toHaveLength(2);
    expect(made[0].closed).toBe(true);
    expect(made[1].startAt).toBe(1200);
    expect(getPosition()).toBe(1200);
    expect(saved.mock.calls).toEqual([["f1", 1200]]);
    await act(async () => {});
    at(1201);
    expect(getPosition()).toBe(1201);
    expect(document.body.textContent).not.toContain("player.downloads.playFailed");
  });

  it("un zéro annoncé page encore cachée ne compte pas davantage", async () => {
    const { at, video } = await mount();
    at(1200);
    show("hidden");
    saved.mockClear();
    await act(async () => made[0].events.onLost("closed"));
    at(0);
    act(() => void video.dispatchEvent(new Event("pause")));
    expect(getPosition()).toBe(1200);
    await act(async () => show("visible"));
    expect(made).toHaveLength(2);
    expect(made[1].startAt).toBe(1200);
    expect(saved.mock.calls.every(([, seconds]) => seconds === 1200)).toBe(true);
    at(1201);
    expect(getPosition()).toBe(1201);
  });

  it("un seul essai par passage : perdue encore page visible, l'erreur se dit", async () => {
    const { at } = await mount();
    at(1200);
    await act(async () => made[0].events.onLost("closed"));
    expect(made).toHaveLength(2);
    await act(async () => made[1].events.onLost("closed"));
    expect(made).toHaveLength(2);
    expect(document.body.textContent).toContain("player.downloads.playFailed");
  });

  it("une erreur de décodage sans passage derrière reste une erreur", async () => {
    const { video } = await mount();
    Object.defineProperty(video, "error", { value: { code: 3, message: "" }, configurable: true });
    await act(async () => void video.dispatchEvent(new Event("error")));
    expect(made).toHaveLength(1);
    expect(document.body.textContent).toContain("player.downloads.playFailed");
  });
});

describe("la source d'une seule préparation (C84, C261)", () => {
  const counts = () => ({ device: 0, server: 0 });
  const answer = (headers: Record<string, string>) => ({ status: 206, headers: new Headers(headers), arrayBuffer: async () => new ArrayBuffer(50) });

  it("des octets d'une autre préparation sont refusés, du serveur comme de l'appareil", async () => {
    vi.stubGlobal("fetch", async () => answer({ "X-Offline-Generation": "1" }));
    const source = offlineSourceFor("acc", "f1", counts());
    expect((await source.read(500, 50)).byteLength).toBe(50);
    vi.stubGlobal("fetch", async () => answer({ "X-Offline-Generation": "2" }));
    await expect(source.read(500, 50)).rejects.toBeInstanceOf(VersionChanged);

    const other = offlineSourceFor("acc", "f1", counts());
    list = [film({ generation: 2, bytes: 90 })];
    await expect(other.read(0, 50)).rejects.toBeInstanceOf(VersionChanged);
    await expect(other.scan(0)).rejects.toBeInstanceOf(VersionChanged);
  });

  it("l'index dit quand il est celui du film entier", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ fragments: [], next: 1000, generation: 1, done: true }) }));
    expect(await offlineSourceFor("acc", "f1", counts()).scan(0)).toEqual({ fragments: [], next: 1000, done: true });
  });
});

describe("la minuterie de veille (C88, §43)", () => {
  it("arrête le film, garde la position et l'écrit au journal", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    try {
      const { at, video } = await mount();
      Object.defineProperty(video, "paused", { value: false, configurable: true });
      at(900);
      act(() => sleepTimerStore.choose("15"));
      act(() => void vi.advanceTimersByTime(14 * 60_000));
      expect(sleepTimerStore.get().mode).toBe("15");
      expect(savePaused).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(61_000));
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
      expect(savePaused).toHaveBeenCalledTimes(1);
      expect(reportPlayback).toHaveBeenCalledWith("pause", expect.objectContaining({ player: "hors-ligne", why: "veille", sleepTimer: "15", at: 900 }));
    } finally {
      vi.useRealTimers();
    }
  });
});
