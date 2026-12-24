// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, waitFor } from "@testing-library/react";

// Le lecteur serveur, chasse aux défauts du 24/12/2026 : chaque test échouait avant son correctif.
// Harnais de PlayerHost-correctifs-23-10, où la négociation et l'état de lecture répondent à la demande.

vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string) => key,
  useLocale: () => ({ locale: "fr", setLocale: () => {} }),
}));
vi.mock("@/lib/useViewportResizing", () => ({ useViewportResizing: () => false }));
vi.mock("@/lib/useWakeLock", () => ({ useWakeLock: () => {} }));
vi.mock("@/lib/playerBench/bridge", () => ({ publishHandedOver: () => {} }));
vi.mock("@/components/MiniPlayer", () => ({
  MiniPlayerChrome: () => <div data-testid="mini" />,
  useMiniPlayerDrag: () => ({ pos: { x: 0, y: 0 }, size: { width: 1, height: 1 }, isDragging: false, handlers: {} }),
}));
vi.mock("@/components/PlaybackInfoPanel", () => ({ PlaybackInfoPanel: () => null }));
vi.mock("@/components/ExperimentalPlayerHost", () => ({ ExperimentalPlayerHost: () => <div data-testid="natif" /> }));
type ControlsProps = { currentSubtitleId?: number | null; currentAudioId?: number | null; onChangeAudio: (id: number) => void; onChangeSubtitle: (id: number | null) => void };
const controls = vi.hoisted(() => ({ props: null as unknown }));
const shown = () => controls.props as ControlsProps;
vi.mock("@/components/PlayerControls", () => ({
  VOLUME_STORAGE_KEY: "volume",
  PlayerControls: (props: ControlsProps) => {
    controls.props = props;
    return null;
  },
}));
const playback = {
  session: null as null | Record<string, unknown>,
  mode: "full" as "full" | "mini" | "closed",
  close: vi.fn(),
  advance: vi.fn(),
  minimize: vi.fn(),
  expand: vi.fn(),
};
vi.mock("@/components/PlaybackProvider", () => ({ usePlayback: () => playback, PLAYER_RELOAD_INTENT_KEY: "reload-intent" }));
vi.mock("@/lib/useAccountPreferences", () => ({ useAccountPreferencesLoader: () => {} }));
vi.mock("@/lib/usePlayerEnabled", () => ({ usePlayerServerFallback: () => true }));
const SERVEUR = vi.hoisted(() => ["film", "ep-1", "ep-2"]);
let takeover: Record<string, unknown> | null = null;
vi.mock("@/lib/useStableFallback", async (original) => ({
  ...(await original<typeof import("@/lib/useStableFallback")>()),
  useStableFallback: () => ({ handedOver: SERVEUR, negotiating: false, reason: null, takeover, stepAside: vi.fn(), stepBack: vi.fn(), returning: null }),
}));
const reportPlayback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportPlayback", () => ({ reportPlayback: (...a: unknown[]) => reportPlayback(...a) }));
vi.mock("@/lib/swr", () => ({ refreshAfterPlayback: async () => {} }));
vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({}) }));
const engine = vi.hoisted(() => ({ nativeHls: false }));
vi.mock("@/lib/webkitEngine", () => ({ playsHlsNatively: () => engine.nativeHls }));
/** La position demandée au serveur quand la séance ne la dit pas — ou son refus (Jellyfin muet). */
const resume = vi.hoisted(() => ({ answer: null as null | (() => Promise<number>) }));
vi.mock("@/lib/resumePosition", () => ({
  resolveResumeAt: async (_id: string, at: number | undefined) => (resume.answer ? resume.answer() : (at ?? 0)),
}));
vi.mock("@/lib/castRoute", () => ({ castRouteActive: () => false }));
vi.mock("@/lib/usePlaybackSession", () => ({
  usePlaybackSession: () => ({ stop: async () => {}, reportNow: () => {}, resume: () => {} }),
  stopOrphanSession: async () => {},
}));
vi.mock("hls.js", () => {
  class Hls {
    static isSupported = () => true;
    static Events = { FRAG_BUFFERED: "hlsFragBuffered", ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed", LEVEL_LOADED: "hlsLevelLoaded", MEDIA_DETACHING: "hlsMediaDetaching" };
    static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError", OTHER_ERROR: "otherError" };
    bandwidthEstimate = 0;
    audioTracks = [];
    on() {}
    off() {}
    loadSource() {}
    attachMedia() {}
    startLoad() {}
    stopLoad() {}
    detachMedia() {}
    recoverMediaError() {}
    destroy() {}
  }
  return { default: Hls };
});

import { PlayerHost } from "@/components/PlayerHost";
import { parseReloadIntent } from "@/lib/serverReload";

const PISTES = [
  { index: 1, language: "fre", title: null, codec: "ac3", channels: 6, profile: null, isDefault: true },
  { index: 2, language: "eng", title: null, codec: "ac3", channels: 6, profile: null, isDefault: false },
];
const base = {
  playSessionId: "seance-jf",
  mediaSourceId: "source",
  isDirectPlay: false,
  manifestUrl: "/api/jellyfin/stream/film/master.m3u8",
  audioTracks: PISTES,
  subtitleTracks: [
    { index: 5, language: "fre", title: null, isDefault: false, isForced: false, url: "/st-5" },
    { index: 6, language: "eng", title: null, isDefault: false, isForced: false, url: "/st-6" },
  ],
  title: "Film",
};
/** La réponse de la prochaine négociation ; par défaut, un flux. */
let answer: () => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
const stream = (over: Record<string, unknown> = {}) => async () => ({ ok: true, status: 200, json: async () => ({ ...base, ...over }) });
const refused = async () => ({ ok: false, status: 502, json: async () => ({ code: "upstream_unreachable" }) });
let negociations: Record<string, unknown>[] = [];
const video = () => document.querySelector("video")!;
const fire = (name: string) => act(() => void video().dispatchEvent(new Event(name)));

async function nextNegotiation(count: number) {
  await waitFor(() => expect(negociations.length).toBe(count), { timeout: 6000 });
  await act(async () => {});
}
/** L'élément à cette position, avec son image. */
function element(position: number) {
  const el = video();
  const state = { at: position, ready: 4, seeking: false };
  Object.defineProperty(el, "readyState", { configurable: true, get: () => state.ready });
  Object.defineProperty(el, "seeking", { configurable: true, get: () => state.seeking });
  Object.defineProperty(el, "currentTime", { configurable: true, get: () => state.at, set: (v: number) => void (state.at = v) });
  return state;
}
async function playingAt(position: number) {
  fire("loadeddata");
  fire("seeking");
  fire("seeked");
  fire("playing");
  const el = element(position);
  fire("timeupdate");
  return el;
}
const retry = async () => {
  const button = await waitFor(() => {
    const found = [...document.querySelectorAll("button")].find((b) => /retry/i.test(b.textContent ?? ""));
    expect(found).toBeTruthy();
    return found!;
  });
  await act(async () => void button.click());
};
const seconds = (body: Record<string, unknown>) => (typeof body.startTicks === "number" ? body.startTicks / 10_000_000 : undefined);
const errors = () => reportPlayback.mock.calls.filter(([kind]) => kind === "error").map(([, fields]) => fields as Record<string, unknown>);

const reload = vi.fn();
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.stubGlobal("MediaError", { MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 });
  negociations = [];
  answer = stream();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body?: string }) => {
      if (url === "/api/jellyfin/playback/start") {
        negociations.push(JSON.parse(init?.body ?? "{}"));
        return answer();
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    })
  );
  playback.session = { itemId: "film", openId: 1, resumeAt: 120, title: "Film" };
  takeover = null;
  resume.answer = null;
  engine.nativeHls = false;
  controls.props = null;
  reportPlayback.mockClear();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("le réseau tombe pendant la négociation (C40)", () => {
  it("la demande échoue : un écran avec « Réessayer », pas une roue sans fin", { timeout: 20_000 }, async () => {
    answer = async () => {
      throw new TypeError("Failed to fetch");
    };
    render(<PlayerHost />);
    await nextNegotiation(1);
    await waitFor(() => expect(document.body.textContent).toContain("player.playbackInterruptedCheckConnection"));
    expect(errors()).toEqual([expect.objectContaining({ reason: "négociation : réseau injoignable" })]);
    answer = stream();
    await retry();
    await nextNegotiation(2);
    expect(seconds(negociations[1])).toBe(120);
  });

  it("la réponse coupée en plein corps : le même écran", { timeout: 20_000 }, async () => {
    answer = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new TypeError("network error");
      },
    });
    render(<PlayerHost />);
    await nextNegotiation(1);
    await waitFor(() => expect(document.body.textContent).toContain("player.playbackInterruptedCheckConnection"));
  });
});

describe("changer de langue pendant une lecture directe, et la négociation échoue (C40)", () => {
  const lost = async () => {
    throw new TypeError("Failed to fetch");
  };
  const reauth = async () => ({ ok: false, status: 401, json: async () => ({ code: "jellyfin_reauth_required" }) });
  it.each([
    ["réseau tombé", lost],
    ["refus du serveur", refused],
    ["reconnexion demandée", reauth],
  ])("%s : le film s'arrête derrière l'écran d'erreur", { timeout: 20_000 }, async (_label, failure) => {
    answer = stream({ isDirectPlay: true, manifestUrl: "/api/jellyfin/stream/film/stream.mp4" });
    render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(900);
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    pause.mockClear();
    answer = failure;
    act(() => shown().onChangeAudio(2));
    await nextNegotiation(2);
    await waitFor(() => expect(pause).toHaveBeenCalled());
  });
});

describe("l'épisode suivant refusé, puis « Réessayer » (C41)", () => {
  it("repart du début du nouvel épisode, pas de la minute où l'ancien s'est arrêté", { timeout: 20_000 }, async () => {
    playback.session = { itemId: "ep-1", openId: 1, resumeAt: 0, title: "Épisode 1" };
    const { rerender } = render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(2500);
    answer = refused;
    playback.session = { itemId: "ep-2", openId: 1, resumeAt: 0, title: "Épisode 2" };
    rerender(<PlayerHost />);
    await nextNegotiation(2);
    answer = stream();
    await retry();
    await nextNegotiation(3);
    expect(negociations[2].itemId).toBe("ep-2");
    expect(seconds(negociations[2]) ?? 0).toBe(0);
  });

  it("une lecture directe est arrêtée pendant la négociation du suivant", { timeout: 20_000 }, async () => {
    answer = stream({ isDirectPlay: true, manifestUrl: "/api/jellyfin/stream/ep-1/stream.mp4" });
    playback.session = { itemId: "ep-1", openId: 1, resumeAt: 0, title: "Épisode 1" };
    const { rerender } = render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(2500);
    expect(video().getAttribute("src")).toContain("ep-1");
    answer = () => new Promise(() => {});
    playback.session = { itemId: "ep-2", openId: 1, resumeAt: 0, title: "Épisode 2" };
    rerender(<PlayerHost />);
    await nextNegotiation(2);
    expect(video().hasAttribute("src")).toBe(false);
  });
});

describe("Jellyfin muet à l'ouverture, puis « Réessayer » (C42)", () => {
  it("la position est redemandée, et la piste de la séance gardée", { timeout: 20_000 }, async () => {
    playback.session = { itemId: "film", openId: 1, title: "Film", initialAudioStreamIndex: 2 };
    resume.answer = async () => {
      throw new Error("upstream_unreachable");
    };
    render(<PlayerHost />);
    await waitFor(() => expect(document.body.textContent).toContain("player.libraryUnreachable"));
    expect(negociations).toHaveLength(0);
    resume.answer = async () => 3000;
    await retry();
    await nextNegotiation(1);
    // Le recul de reprise d'une ouverture (§28) s'applique, comme si l'écran n'avait pas eu lieu.
    expect(seconds(negociations[0])).toBeGreaterThan(2900);
    expect(negociations[0].audioStreamIndex).toBe(2);
  });

  it("encore muet : l'écran revient, et rien n'est ouvert au début", { timeout: 20_000 }, async () => {
    playback.session = { itemId: "film", openId: 1, title: "Film" };
    const ask = vi.fn(async () => {
      throw new Error("upstream_unreachable");
    });
    resume.answer = ask;
    render(<PlayerHost />);
    await waitFor(() => expect(document.body.textContent).toContain("player.libraryUnreachable"));
    await retry();
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.body.textContent).toContain("player.libraryUnreachable"));
    expect(negociations).toHaveLength(0);
  });
});

describe("le sous-titre choisi survit à toute renégociation du même titre (C43)", () => {
  /** Une marche de l'échelle qui échoue, puis « Réessayer » : ni l'une ni l'autre ne passe par `changeAudio`. */
  async function failThenRetry() {
    answer = refused;
    Object.defineProperty(video(), "error", { configurable: true, value: { code: 3, message: "" } });
    fire("error");
    await nextNegotiation(2);
    answer = stream();
    await retry();
    await nextNegotiation(3);
  }

  it("une marche de l'échelle et « Réessayer » le rallument", { timeout: 20_000 }, async () => {
    render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(600);
    act(() => shown().onChangeSubtitle(5));
    await failThenRetry();
    await waitFor(() => expect(shown().currentSubtitleId).toBe(5));
  });

  it("« Aucun » reste aucun", { timeout: 20_000 }, async () => {
    render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(600);
    act(() => shown().onChangeSubtitle(5));
    act(() => shown().onChangeSubtitle(null));
    await failThenRetry();
    expect(shown().currentSubtitleId ?? null).toBeNull();
  });

  it("l'épisode suivant n'hérite pas d'un index qui ne vaut que pour l'autre fichier", { timeout: 20_000 }, async () => {
    playback.session = { itemId: "ep-1", openId: 1, resumeAt: 0, title: "Épisode 1" };
    const { rerender } = render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(600);
    act(() => shown().onChangeSubtitle(5));
    playback.session = { itemId: "ep-2", openId: 1, resumeAt: 0, title: "Épisode 2" };
    rerender(<PlayerHost />);
    await nextNegotiation(2);
    expect(shown().currentSubtitleId ?? null).toBeNull();
  });
});

describe("changer de langue pendant qu'un saut charge (C102)", () => {
  it("le film repart à la cible du saut, pas d'avant", { timeout: 20_000 }, async () => {
    render(<PlayerHost />);
    await nextNegotiation(1);
    const el = await playingAt(600);
    el.ready = 1;
    el.seeking = true;
    el.at = 3600;
    fire("seeking");
    act(() => shown().onChangeAudio(2));
    await nextNegotiation(2);
    expect(seconds(negociations[1])).toBe(3600);
  });
});

describe("la piste servie, cochée dans le menu (C14)", () => {
  it("sans piste demandée, celle que Jellyfin sert, pas la première par défaut", { timeout: 20_000 }, async () => {
    answer = stream({ audioStreamIndex: 2 });
    render(<PlayerHost />);
    await nextNegotiation(1);
    await waitFor(() => expect(shown().currentAudioId).toBe(2));
  });
});

describe("le relais d'un film en pause (C299)", () => {
  it("la première image reste à l'arrêt, une fois seulement", { timeout: 20_000 }, async () => {
    takeover = { resumeAt: 600, audioStreamIndex: 2, paused: true, owner: playback.session };
    render(<PlayerHost />);
    await nextNegotiation(1);
    const pause = HTMLMediaElement.prototype.pause as unknown as ReturnType<typeof vi.fn>;
    pause.mockClear();
    fire("loadeddata");
    expect(pause).toHaveBeenCalledTimes(1);
    act(() => shown().onChangeAudio(1));
    await nextNegotiation(2);
    pause.mockClear();
    fire("loadeddata");
    expect(pause).not.toHaveBeenCalled();
  });

  // §206 : la source reprise par WebKit jusqu'au bout du budget.
  it("un relais qui demande le H.264 l'ouvre d'emblée, à sa position", { timeout: 20_000 }, async () => {
    takeover = { resumeAt: 600, videoH264Only: true, owner: playback.session };
    render(<PlayerHost />);
    await nextNegotiation(1);
    expect(negociations[0]).toMatchObject({ videoH264Only: true, forceAudioTranscode: true, startTicks: 600 * 10_000_000 });
  });

  it("un relais en lecture lit, comme avant", { timeout: 20_000 }, async () => {
    takeover = { resumeAt: 600, owner: playback.session };
    render(<PlayerHost />);
    await nextNegotiation(1);
    fire("loadeddata");
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });
});

describe("la marche H.264 passe le rechargement d'un changement de langue sur WebKit (C301)", () => {
  it("la page rechargée la redemande d'emblée", { timeout: 20_000 }, async () => {
    engine.nativeHls = true;
    playback.session = { itemId: "film", openId: 1, resumeAt: 600, title: "Film", fromReload: true, reloadCarry: parseReloadIntent('{"itemId":"film","carry":{"videoH264Only":true}}')!.carry };
    render(<PlayerHost />);
    await nextNegotiation(1);
    expect(negociations[0]).toMatchObject({ videoH264Only: true, forceAudioTranscode: true });
    // Et la suivante l'emporte à son tour.
    await playingAt(700);
    vi.stubGlobal("location", { ...window.location, reload });
    act(() => shown().onChangeAudio(2));
    const intent = parseReloadIntent(sessionStorage.getItem("reload-intent") ?? "")!;
    expect(intent).toMatchObject({ audioStreamIndex: 2, carry: { videoH264Only: true } });
  });

  it("une séance ordinaire n'écrit rien de plus", { timeout: 20_000 }, async () => {
    engine.nativeHls = true;
    render(<PlayerHost />);
    await nextNegotiation(1);
    await playingAt(700);
    vi.stubGlobal("location", { ...window.location, reload });
    act(() => shown().onChangeAudio(2));
    expect(JSON.parse(sessionStorage.getItem("reload-intent") ?? "{}").carry).toEqual({});
  });
});

describe("une diffusion au sous-titre incrusté a le temps de l'extraire (C104)", () => {
  async function castFor(burnedSubtitle: number | undefined, ms: number) {
    vi.useFakeTimers();
    engine.nativeHls = true;
    takeover = { resumeAt: 0, cast: true, owner: playback.session, ...(burnedSubtitle ? { castSubtitle: { index: burnedSubtitle, language: "fre", forced: false } } : {}) };
    answer = stream(burnedSubtitle ? { burnedSubtitle } : {});
    render(<PlayerHost />);
    for (let i = 0; i < 50 && negociations.length === 0; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    return errors().map((e) => e.reason);
  }

  it("pas d'échec à 20 s, mais au bout de deux minutes", async () => {
    expect(await castFor(5, 100_000)).toEqual([]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(25_000)));
    expect(errors().map((e) => e.reason)).toEqual(["pas de première image en 120 s"]);
  });

  it("sans sous-titre incrusté, 20 s comme avant", async () => {
    expect(await castFor(undefined, 21_000)).toEqual(["pas de première image en 20 s"]);
  });
});
