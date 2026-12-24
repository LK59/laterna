// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, waitFor, fireEvent, screen } from "@testing-library/react";
import { createFakeCast, type FakeCast } from "./helpers/fakeCast";

// DECISIONS.md §64 — la télécommande du Chromecast, sur un kit simulé : aucun récepteur réel n'est là.

vi.mock("@/components/TranslationProvider", () => {
  const t = (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key);
  const locale = { locale: "fr", setLocale: () => {} };
  return { useT: () => t, useLocale: () => locale };
});
const playback = { close: vi.fn(), advance: vi.fn(), minimize: vi.fn(), expand: vi.fn() };
vi.mock("@/components/PlaybackProvider", () => ({ usePlayback: () => playback }));
const reportPlayback = vi.fn();
vi.mock("@/lib/reportPlayback", () => ({ reportPlayback: (...args: unknown[]) => reportPlayback(...args) }));
vi.mock("@/lib/swr", () => ({ refreshAfterPlayback: vi.fn(async () => {}) }));
vi.mock("@/lib/resumeRewind", () => ({ noteWatching: vi.fn() }));
const sessionInfo: unknown[] = [];
/** La position que le battement enverrait à Jellyfin maintenant. */
let positionNow: () => number = () => -1;
const savePaused = vi.fn();
const noteSeriesLanguage = vi.fn();
vi.mock("@/lib/noteSeriesLanguage", () => ({ noteSeriesLanguage: (...args: unknown[]) => noteSeriesLanguage(...args) }));
const stopNow = vi.fn(async () => {});
vi.mock("@/lib/usePlaybackSession", () => ({
  usePlaybackSession: (pos: () => number, info: unknown) => {
    positionNow = pos;
    sessionInfo.push(info);
    return { stop: stopNow, reportNow: () => {}, resume: vi.fn(), savePaused };
  },
  stopOrphanSession: vi.fn(async () => {}),
}));

import { ChromecastPlayer, CHROMECAST_MAX_BITRATE } from "@/components/player/ChromecastPlayer";
import { resetChromecastForTests, startChromecastSender } from "@/lib/chromecast/framework";
import { sleepTimerStore } from "@/lib/sleepTimer";

const ITEM = "a".repeat(32);
const negotiations: Record<string, unknown>[] = [];

function negotiation(overrides: Record<string, unknown> = {}) {
  return {
    playSessionId: `play-${negotiations.length}`,
    mediaSourceId: "src-1",
    castUrl: `https://cine.example/api/jellyfin/stream/${ITEM}/master.m3u8?castToken=t`,
    isDirectPlay: false,
    title: "Le Film",
    audioTracks: [
      { index: 1, language: "fre", title: null, codec: "eac3", channels: 6, profile: null, isDefault: true },
      { index: 2, language: "eng", title: null, codec: "aac", channels: 2, profile: null, isDefault: false },
    ],
    subtitleTracks: [
      { index: 3, url: `/api/jellyfin/stream/subtitle/${ITEM}?mediaSourceId=src-1&index=3&castToken=t`, language: "fre", title: null, isDefault: false, isText: true },
      { index: 4, url: `/api/jellyfin/stream/subtitle/${ITEM}?mediaSourceId=src-1&index=4&castToken=t`, language: "eng", title: null, isDefault: false, isText: false },
    ],
    playbackInfo: { playMethod: "Transcode" },
    ...overrides,
  };
}

let fake: FakeCast;
const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
  if (url === "/api/player/cast") return { ok: true, json: async () => ({ allowed: true, receiverAppId: "CC1AD845" }) };
  negotiations.push(JSON.parse(init?.body ?? "{}"));
  return { ok: true, status: 200, json: async () => negotiation() };
});

const linesOf = (kind: string) => reportPlayback.mock.calls.filter((c) => c[0] === kind).map((c) => c[1] as Record<string, unknown>);

async function mount(opts: { next?: { itemId: string; title: string } | null; resumeAt?: number; mode?: "full" | "mini" } = {}) {
  const onCastEnded = vi.fn();
  const session = { itemId: ITEM, title: "Le Film", openId: 1, getNextEpisode: () => opts.next ?? null };
  const view = render(
    <ChromecastPlayer
      session={session}
      mode={opts.mode ?? "full"}
      takeover={{ resumeAt: opts.resumeAt ?? 1200, audioStreamIndex: 1, cast: true, castTarget: "chromecast", owner: session }}
      continuesSession="seance-1"
      onCastEnded={onCastEnded}
    />
  );
  // Le chargement fini (la ligne `cast` part après lui) : le récepteur est alors cru sur sa position.
  await waitFor(() => expect(linesOf("cast")).toHaveLength(1));
  return { onCastEnded, view };
}

beforeEach(async () => {
  vi.clearAllMocks();
  negotiations.length = 0;
  sessionInfo.length = 0;
  resetChromecastForTests();
  // Le souvenir des téléviseurs qui veulent l'AAC (`aacMemory.ts`) ne passe pas d'un test à l'autre.
  localStorage.clear();
  sleepTimerStore.clear();
  vi.stubGlobal("fetch", fetchMock);
  fake = createFakeCast();
  fake.install();
  await startChromecastSender();
  fake.connect("Salon");
});

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  // L'arrêt au démontage part un tour plus tard (voir le composant) : qu'il tombe dans ce test-ci.
  await new Promise((resolve) => setTimeout(resolve, 5));
  vi.unstubAllGlobals();
});

describe("l'ouverture", () => {
  it("négocie pour le Chromecast à la position du relais, puis charge l'adresse signée sur le récepteur", async () => {
    await mount();
    expect(negotiations[0]).toMatchObject({ itemId: ITEM, castTarget: "chromecast", maxBitrate: CHROMECAST_MAX_BITRATE, audioStreamIndex: 1, startTicks: 12_000_000_000 });
    const load = fake.loads[0] as { currentTime: number; media: { contentId: string; contentType: string } };
    expect(load.media.contentId).toBe(`https://cine.example/api/jellyfin/stream/${ITEM}/master.m3u8?castToken=t`);
    expect(load.media.contentType).toBe("application/x-mpegurl");
    expect(load.currentTime).toBe(1200);
  });

  it("sans piste demandée, le menu nomme celle que Jellyfin sert, pas la première par défaut (24/12/2026)", async () => {
    fetchMock.mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
      negotiations.push(JSON.parse(init?.body ?? "{}"));
      return { ok: true, status: 200, json: async () => negotiation({ audioStreamIndex: 2 }) };
    });
    render(<ChromecastPlayer session={{ itemId: ITEM, title: "Le Film", openId: 1 }} mode="full" takeover={{ resumeAt: 0, cast: true, castTarget: "chromecast" }} onCastEnded={vi.fn()} />);
    await waitFor(() => expect(fake.loads.length).toBeGreaterThan(0));
    await waitFor(() => expect([...document.querySelectorAll("select")].map((s) => s.value)).toContain("2"));
  });

  it("allume dès le chargement le sous-titre que le lecteur montrait ; absent de ce flux, aucun (24/12/2026)", async () => {
    const opened = async (index: number) => {
      const before = fake.loads.length;
      render(
        <ChromecastPlayer
          session={{ itemId: ITEM, title: "Le Film", openId: 1 }}
          mode="full"
          takeover={{ resumeAt: 0, cast: true, castTarget: "chromecast", castSubtitle: { index, language: "fra", forced: false } }}
          onCastEnded={vi.fn()}
        />
      );
      await waitFor(() => expect(fake.loads).toHaveLength(before + 1));
      cleanup();
      return (fake.loads[before] as { activeTrackIds: number[] }).activeTrackIds;
    };
    expect(await opened(3)).toEqual([4]);
    expect(await opened(9)).toEqual([]);
    expect(negotiations[0]).not.toHaveProperty("subtitleStreamIndex");
  });

  it("écrit start puis cast, marqués Chromecast, dans la séance du lecteur natif", async () => {
    await mount();
    await waitFor(() => expect(linesOf("cast")).toHaveLength(1));
    expect(linesOf("start")[0]).toMatchObject({ itemId: ITEM, player: "serveur", cast: true, target: "chromecast", session: "seance-1", why: "handover", hls: "récepteur", device: "Salon" });
    expect(linesOf("cast")[0]).toMatchObject({ target: "chromecast", reason: "diffusion établie", device: "Salon", session: "seance-1" });
  });

  it("dit sur quel téléviseur, et rapporte la reprise à Jellyfin depuis la page", async () => {
    await mount();
    await waitFor(() => expect(screen.getByText(/player.chromecast.playingOn/)).toBeTruthy());
    expect(screen.getByText(/Salon/)).toBeTruthy();
    expect(sessionInfo.at(-1)).toMatchObject({ itemId: ITEM, playSessionId: "play-1", mediaSourceId: "src-1", client: "Laterna" });
  });

  it("un chargement refusé par le récepteur : l'erreur dite, et la ligne au journal avec son code", async () => {
    const session = fake.globals.framework.CastContext.getInstance().getCurrentSession() as { loadMedia: unknown };
    session.loadMedia = () => Promise.reject("load_media_failed");
    render(
      <ChromecastPlayer
        session={{ itemId: ITEM, title: "Le Film", openId: 1 }}
        mode="full"
        takeover={{ resumeAt: 0, cast: true, castTarget: "chromecast" }}
        onCastEnded={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByText("player.chromecast.failed")).toBeTruthy());
    expect(linesOf("error")[0]).toMatchObject({ target: "chromecast", code: "load_media_failed", reason: "chromecast : le récepteur n'a pas pu charger le flux" });
    expect(screen.getByText("player.chromecast.retry")).toBeTruthy();
  });
});

describe("pendant la diffusion", () => {
  it("suit la position du récepteur, et la commande lecture/pause et le saut vont au récepteur", async () => {
    await mount();
    act(() => fake.play(1500));
    expect(screen.getByText("25:00")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("player.pause"));
    expect(fake.controllerCalls).toContain("playOrPause");
    const bar = screen.getByLabelText("player.chromecast.position");
    fireEvent.input(bar, { target: { value: "1800" } });
    fireEvent.change(bar);
    await waitFor(() => expect(fake.controllerCalls).toContain("seek:1800"));
  });

  it("glisser la barre : le curseur suit le doigt, un seul saut part, au relâchement", async () => {
    await mount();
    act(() => fake.play(100));
    const bar = screen.getByLabelText("player.chromecast.position") as HTMLInputElement;
    for (let at = 200; at <= 3000; at += 100) fireEvent.input(bar, { target: { value: String(at) } });
    // Le récepteur continue de dire sa position pendant le geste : le curseur ne revient pas dessus.
    act(() => fake.play(101));
    expect(bar.value).toBe("3000");
    expect(fake.controllerCalls.filter((c) => c.startsWith("seek"))).toEqual([]);
    fireEvent.change(bar);
    await waitFor(() => expect(fake.controllerCalls.filter((c) => c.startsWith("seek"))).toEqual(["seek:3000"]));
    expect(bar.value).toBe("3000");
    // Le geste fini, la barre suit de nouveau le récepteur.
    act(() => fake.play(3005));
    expect(bar.value).toBe("3005");
  });

  it("un geste repris par le navigateur, ou un appui qui ne déplace rien : aucun saut", async () => {
    await mount();
    act(() => fake.play(100));
    const bar = screen.getByLabelText("player.chromecast.position") as HTMLInputElement;
    fireEvent.change(bar);
    fireEvent.input(bar, { target: { value: "900" } });
    fireEvent.pointerCancel(bar);
    expect(bar.value).toBe("100");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(fake.controllerCalls.filter((c) => c.startsWith("seek"))).toEqual([]);
  });

  it("une piste son choisie à la main compte pour la langue de la série ; « Réessayer » ne redit rien", async () => {
    await mount();
    act(() => fake.play(1500));
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "2" } });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect(noteSeriesLanguage.mock.calls).toEqual([[ITEM, "eng"]]);
    await waitFor(() => expect(screen.getByText(/player.chromecast.playingOn/)).toBeTruthy());
    act(() => fake.idle("ERROR"));
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(3));
    expect(noteSeriesLanguage).toHaveBeenCalledTimes(1);
  });

  it("« Réessayer » garde le sous-titre en cours, texte ou en images", async () => {
    await mount();
    act(() => fake.play(1500));
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "3" } });
    act(() => fake.idle("ERROR"));
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect((fake.loads[1] as { activeTrackIds: number[] }).activeTrackIds).toEqual([4]);
    expect(negotiations[1].subtitleStreamIndex).toBeUndefined();
    await waitFor(() => expect(screen.getByText(/player.chromecast.playingOn/)).toBeTruthy());
    act(() => fake.play(1510));
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "4" } });
    await waitFor(() => expect(fake.loads).toHaveLength(3));
    await waitFor(() => expect(screen.getByText(/player.chromecast.playingOn/)).toBeTruthy());
    act(() => fake.idle("ERROR"));
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(4));
    expect(negotiations[3]).toMatchObject({ subtitleStreamIndex: 4 });
  });

  it("première négociation refusée : « Réessayer » garde le sous-titre et la piste son du relais", async () => {
    fetchMock.mockImplementationOnce(async (_url: string, init?: { body?: string }) => {
      negotiations.push(JSON.parse(init?.body ?? "{}"));
      return { ok: false, status: 502, json: async () => ({ error: "Jellyfin ne répond pas" }) } as never;
    });
    render(
      <ChromecastPlayer
        session={{ itemId: ITEM, title: "Le Film", openId: 1 }}
        mode="full"
        takeover={{ resumeAt: 600, audioStreamIndex: 2, cast: true, castTarget: "chromecast", castSubtitle: { index: 3, language: "fra", forced: false } }}
        onCastEnded={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(1));
    expect(negotiations[1]).toMatchObject({ audioStreamIndex: 2, startTicks: 6_000_000_000 });
    expect(fake.loads[0]).toMatchObject({ currentTime: 600, activeTrackIds: [4] });
    // Repris une fois, puis oublié : « Aucun » choisi ensuite reste « Aucun » à la relance.
    await waitFor(() => expect(screen.getByText(/player.chromecast.playingOn/)).toBeTruthy());
    act(() => fake.play(610));
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "" } });
    act(() => fake.idle("ERROR"));
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect((fake.loads[1] as { activeTrackIds: number[] }).activeTrackIds).toEqual([]);
  });

  it("un sous-titre texte choisi pendant le chargement s'allume une fois le média là", async () => {
    // Comme un vrai récepteur : aucun média à qui parler avant la fin du chargement.
    const cast = fake.globals.framework.CastContext.getInstance().getCurrentSession() as unknown as { loadMedia: (r: unknown) => Promise<unknown>; getMediaSession: () => unknown };
    const { loadMedia, getMediaSession } = cast;
    let finish = () => {};
    cast.getMediaSession = () => null;
    cast.loadMedia = async (request) => {
      await loadMedia(request);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      cast.getMediaSession = getMediaSession;
      return undefined;
    };
    render(<ChromecastPlayer session={{ itemId: ITEM, title: "Le Film", openId: 1 }} mode="full" takeover={null} onCastEnded={vi.fn()} />);
    await waitFor(() => expect(fake.loads).toHaveLength(1));
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "3" } });
    expect(fake.editedTracks).toEqual([]);
    await act(async () => finish());
    await waitFor(() => expect(fake.editedTracks).toEqual([[4]]));
  });

  it("une piste son relance le flux à la même position, sur la nouvelle piste", async () => {
    await mount();
    act(() => fake.play(1500));
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "2" } });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect(negotiations[1]).toMatchObject({ audioStreamIndex: 2, startTicks: 15_000_000_000, castTarget: "chromecast" });
    expect((fake.loads[1] as { currentTime: number }).currentTime).toBe(1500);
    expect(linesOf("start")[1]).toMatchObject({ why: "audio" });
  });

  it("un sous-titre texte s'allume sur le récepteur sans relancer le flux ; un sous-titre en images relance, incrusté", async () => {
    await mount();
    act(() => fake.play(1500));
    const select = screen.getAllByRole("combobox")[1];
    fireEvent.change(select, { target: { value: "3" } });
    expect(fake.editedTracks).toEqual([[4]]);
    expect(negotiations).toHaveLength(1);
    fireEvent.change(select, { target: { value: "4" } });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect(negotiations[1]).toMatchObject({ subtitleStreamIndex: 4, audioStreamIndex: 1 });
    expect((fake.loads[1] as { activeTrackIds: number[] }).activeTrackIds).toEqual([]);
  });
});

describe("la fin de la diffusion", () => {
  it("le téléviseur s'éteint : la main revient au lecteur natif, en pause, à la dernière position", async () => {
    const { onCastEnded } = await mount();
    act(() => fake.play(2000));
    act(() => fake.disconnect());
    expect(onCastEnded).toHaveBeenCalledWith(2000, true);
    expect(linesOf("fallback")[0]).toMatchObject({ target: "chromecast", cast: true, reason: "fin de diffusion (téléviseur)", at: 2000 });
  });

  it("« Reprendre sur cet appareil » : le téléviseur s'arrête et le film continue ici", async () => {
    const { onCastEnded } = await mount();
    act(() => fake.play(2100));
    fireEvent.click(screen.getByText("player.chromecast.resumeHere"));
    expect(onCastEnded).toHaveBeenCalledWith(2100, false);
    expect(onCastEnded).toHaveBeenCalledTimes(1);
    expect(fake.ended).toContain(true);
    expect(linesOf("fallback")[0]).toMatchObject({ reason: "fin de diffusion (retour demandé sur l'appareil)" });
  });

  it("la croix : bilan, arrêt chez Jellyfin, téléviseur arrêté, lecteur fermé", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { onCastEnded } = await mount();
    act(() => fake.play(2200));
    fireEvent.click(screen.getByLabelText("common.close"));
    expect(linesOf("stop")[0]).toMatchObject({ why: "close", target: "chromecast", at: 2200 });
    expect(stopNow).toHaveBeenCalled();
    expect(fake.ended).toContain(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(playback.close).toHaveBeenCalledWith(1);
    expect(onCastEnded).not.toHaveBeenCalled();
  });

  // Retour ferme la télécommande comme sa croix (LECTEUR-11, 15/10/2026).
  it("Retour : la croix — bilan, téléviseur arrêté, lecteur fermé", async () => {
    const { holdPlayerEntry, installPlayerHistory, __resetPlayerHistoryForTests } = await import("@/lib/playerHistory");
    __resetPlayerHistoryForTests();
    const uninstall = installPlayerHistory(vi.fn(), false);
    try {
      const { onCastEnded } = await mount();
      act(() => fake.play(2200));
      holdPlayerEntry(1);
      await act(async () => {
        window.history.back();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(linesOf("stop")[0]).toMatchObject({ why: "close", target: "chromecast", at: 2200 });
      expect(fake.ended).toContain(true);
      await waitFor(() => expect(playback.close).toHaveBeenCalledWith(1));
      expect(onCastEnded).not.toHaveBeenCalled();
    } finally {
      uninstall();
      __resetPlayerHistoryForTests();
    }
  });

  it("la fin du film avec un épisode suivant : il s'enchaîne", async () => {
    await mount({ next: { itemId: "b".repeat(32), title: "Épisode 2" } });
    act(() => fake.play(3590, 3600));
    act(() => fake.idle("FINISHED"));
    expect(linesOf("stop")[0]).toMatchObject({ why: "next", ended: true });
    expect(playback.advance).toHaveBeenCalledWith({ itemId: "b".repeat(32), title: "Épisode 2" });
  });

  // 24/12/2026 : l'épisode 2 gardait la position de fin de l'épisode 1 jusqu'à sa première image.
  it("l'épisode enchaîné part de sa propre position : battement, « Réessayer », retour sur l'appareil", async () => {
    const next = { itemId: "b".repeat(32), title: "Épisode 2" };
    const { view, onCastEnded } = await mount({ next });
    act(() => fake.play(3590, 3600));
    act(() => fake.idle("FINISHED"));
    const cast = fake.globals.framework.CastContext.getInstance().getCurrentSession() as { loadMedia: unknown };
    let refuse = (_: unknown) => {};
    cast.loadMedia = () => new Promise((_resolve, reject) => (refuse = reject));
    view.rerender(
      <ChromecastPlayer session={{ ...next, openId: 1, resumeAt: 0 }} mode="full" takeover={null} onCastEnded={onCastEnded} />
    );
    await waitFor(() => expect(sessionInfo.at(-1)).toMatchObject({ itemId: next.itemId }));
    expect(positionNow()).toBe(0);
    // Le kit décrit encore l'ancien média, la page l'entend : ce n'est pas la position de l'épisode 2.
    act(() => fake.play(3599, 3600));
    expect(positionNow()).toBe(0);
    await act(async () => refuse("load_media_failed"));
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(negotiations).toHaveLength(3));
    expect(negotiations[2]).toMatchObject({ itemId: next.itemId });
    expect(negotiations[2].startTicks).toBeUndefined();
    fireEvent.click(screen.getByText("player.chromecast.resumeHere"));
    expect(onCastEnded).toHaveBeenCalledWith(0, false);
  });

  it("« Fin de l'épisode » : rien ne s'enchaîne, le téléviseur s'arrête et la mise en veille est écrite", async () => {
    await mount({ next: { itemId: "b".repeat(32), title: "Épisode 2" } });
    act(() => sleepTimerStore.choose("episode"));
    act(() => fake.play(3590, 3600));
    act(() => fake.idle("FINISHED"));
    expect(playback.advance).not.toHaveBeenCalled();
    expect(linesOf("pause")[0]).toMatchObject({ why: "veille", sleepTimer: "episode", target: "chromecast" });
    expect(linesOf("stop")[0]).toMatchObject({ why: "close", ended: true, sleepTimer: "episode" });
    // Pas de battement « en pause » à côté de l'arrêt : arrivé après lui, il rouvrirait la séance.
    expect(stopNow).toHaveBeenCalledTimes(1);
    expect(savePaused).not.toHaveBeenCalled();
    expect(fake.ended).toContain(true);
  });

  it("une durée de veille met le téléviseur en pause, et ne compte pas pendant une pause", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount();
    act(() => fake.play(100));
    act(() => sleepTimerStore.choose("15"));
    fake.player.isPaused = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(sleepTimerStore.get().mode).toBe("15");
    expect(fake.controllerCalls).toEqual([]);
    fake.player.isPaused = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000);
    });
    // Une seule bascule, et le volume du téléviseur intact.
    expect(fake.controllerCalls).toEqual(["playOrPause"]);
    expect(linesOf("pause")[0]).toMatchObject({ why: "veille", sleepTimer: "15" });
    expect(savePaused).toHaveBeenCalled();
    expect(sleepTimerStore.get().mode).toBe("off");
  });

  it("la fin du film sans épisode suivant : fermé, téléviseur arrêté", async () => {
    await mount();
    act(() => fake.play(3590, 3600));
    act(() => fake.idle("FINISHED"));
    expect(linesOf("stop")[0]).toMatchObject({ why: "close", ended: true });
    expect(fake.ended).toContain(true);
  });

  it("arrêté depuis le téléviseur (télécommande) : retour au lecteur natif, en pause", async () => {
    const { onCastEnded } = await mount();
    act(() => fake.play(2300));
    act(() => fake.idle("CANCELLED"));
    expect(onCastEnded).toHaveBeenCalledWith(2300, true);
  });

  it("une erreur du récepteur en cours de lecture : dite, et écrite", async () => {
    await mount();
    act(() => fake.play(2300));
    act(() => fake.idle("ERROR"));
    expect(screen.getByText("player.chromecast.failed")).toBeTruthy();
    expect(linesOf("error")[0]).toMatchObject({ target: "chromecast" });
  });
});

describe("réduit", () => {
  it("une pastille : titre, lecture/pause, agrandir", async () => {
    await mount({ mode: "mini" });
    fireEvent.click(screen.getByLabelText("player.chromecast.expand"));
    expect(playback.expand).toHaveBeenCalled();
  });
});

/**
 * Un récepteur qui accepte le chargement et ne lit jamais (27/10/2026) : un Freebox Player POP a pris
 * un épisode en E-AC3 copié, lu le premier segment, puis plus rien — la page tournait sans fin.
 */
describe("un téléviseur qui accepte sans lire", () => {
  it("relance une fois avec le son en AAC, puis dit l'échec au lieu de tourner sans fin", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount();
    expect(negotiations[0].forceAudioTranscode).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    expect(negotiations[1]).toMatchObject({ castTarget: "chromecast", forceAudioTranscode: true, audioStreamIndex: 1, startTicks: 12_000_000_000 });
    expect(linesOf("start")[1]).toMatchObject({ why: "ladder", rung: 1, trigger: "aucune image en 25 s → son en AAC" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await waitFor(() => expect(linesOf("error")).toHaveLength(1));
    expect(linesOf("error")[0]).toMatchObject({ target: "chromecast", reason: "chromecast : le téléviseur n'a pas démarré la lecture" });
    expect(fake.loads).toHaveLength(2);
  });

  it("une image à temps : rien ne bouge", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount();
    act(() => fake.play(1200));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fake.loads).toHaveLength(1);
    expect(linesOf("error")).toHaveLength(0);
  });

  it("le son AAC reste acquis pour les relances suivantes de ce téléviseur", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    act(() => fake.play(1210));
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "2" } });
    await waitFor(() => expect(fake.loads).toHaveLength(3));
    expect(negotiations[2]).toMatchObject({ audioStreamIndex: 2, forceAudioTranscode: true });
  });
});

describe("une session qui refuse ses chargements (29/11/2026)", () => {
  it("« Réessayer » ferme la session et rouvre la liste, à la position de la prise de relais — pas à celle du média d'avant", async () => {
    // Le kit décrit encore l'épisode d'avant, fini à 7:00 ; la session reprise refuse tout chargement.
    act(() => fake.play(420, 420));
    const broken = fake.globals.framework.CastContext.getInstance().getCurrentSession() as { loadMedia: unknown };
    broken.loadMedia = () => Promise.reject(undefined);
    const onCastEnded = vi.fn();
    render(
      <ChromecastPlayer
        session={{ itemId: ITEM, title: "Le Film", openId: 1 }}
        mode="full"
        takeover={{ resumeAt: 1.5, audioStreamIndex: 1, cast: true, castTarget: "chromecast" }}
        onCastEnded={onCastEnded}
      />
    );
    await waitFor(() => expect(screen.getByText("player.chromecast.failed")).toBeTruthy());
    expect(linesOf("error")[0]).toMatchObject({ code: "unknown", detail: "undefined", device: "Salon" });

    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(1));
    // La session refusée est fermée (téléviseur arrêté), une neuve ouverte par la liste ; sa fin n'a
    // pas rendu la main au téléphone.
    expect(fake.ended).toContain(true);
    expect(onCastEnded).not.toHaveBeenCalled();
    expect(linesOf("start").at(-1)).toMatchObject({ why: "retry", at: 1.5 });
    expect(negotiations.at(-1)).toMatchObject({ startTicks: 15_000_000 });
  });

  it("liste fermée sans choix, plus de session : le film revient sur l'appareil, en pause", async () => {
    const broken = fake.globals.framework.CastContext.getInstance().getCurrentSession() as { loadMedia: unknown };
    broken.loadMedia = () => Promise.reject("load_media_failed");
    fake.requestSession.next = () => Promise.reject("cancel");
    const onCastEnded = vi.fn();
    render(
      <ChromecastPlayer
        session={{ itemId: ITEM, title: "Le Film", openId: 1 }}
        mode="full"
        takeover={{ resumeAt: 30, cast: true, castTarget: "chromecast" }}
        onCastEnded={onCastEnded}
      />
    );
    await waitFor(() => expect(screen.getByText("player.chromecast.failed")).toBeTruthy());
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(onCastEnded).toHaveBeenCalledWith(30, true));
    expect(fake.loads).toHaveLength(0);
  });

  it("une relance ordinaire (refus du téléviseur, pas de la session) reste sur la même session : rien de fermé", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50_000);
    });
    await waitFor(() => expect(screen.getByText("player.chromecast.failed")).toBeTruthy());
    fireEvent.click(screen.getByText("player.chromecast.retry"));
    await waitFor(() => expect(fake.loads).toHaveLength(3));
    expect(fake.ended).toHaveLength(0);
  });
});

describe("un téléviseur qui a déjà eu besoin de l'AAC", () => {
  it("est chargé en AAC d'emblée la fois suivante, sans les 25 s d'écran noir", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    act(() => fake.play(1210));
    first.view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    vi.useRealTimers();
    fake.connect("Salon");
    reportPlayback.mockClear();
    negotiations.length = 0;
    await mount();
    expect(negotiations[0]).toMatchObject({ forceAudioTranscode: true });
    expect(linesOf("start")[0]).toMatchObject({ why: "handover", castAac: "mémorisé" });
  });

  it("un autre téléviseur garde le son d'origine", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await waitFor(() => expect(fake.loads).toHaveLength(2));
    act(() => fake.play(1210));
    first.view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    vi.useRealTimers();
    fake.connect("Chambre");
    negotiations.length = 0;
    reportPlayback.mockClear();
    await mount();
    expect(negotiations[0].forceAudioTranscode).toBeUndefined();
  });
});
