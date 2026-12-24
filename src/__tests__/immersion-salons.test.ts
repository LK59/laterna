// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Le chalet à plusieurs, côté navigateur (DECISIONS.md §146) : les règles du suivi de la télévision commune, de la
 * reconnexion et de la musique, sans monde 3D ni service (24/12/2026). Les scénarios Playwright d'`immersion/tests`
 * jouent le parcours heureux ; ici, ce qui a cassé : un titre qui échoue, un titre qui suit un autre, un film fini
 * qu'on relance, une application qui redémarre.
 *
 * `immersion/` est un projet à part : ses modules sont chargés par leur chemin (rien n'entre dans le typecheck de
 * l'application), et ce qui demande ses propres dépendances (zustand, three) est doublé. L'image de l'application
 * retire le dossier avant ses tests : le fichier s'efface alors.
 */
const SRC = path.join(process.cwd(), "immersion/src");
const at = (file: string) => path.join(SRC, file);

type Dict = Record<string, unknown>;
type Playback = { status: string; itemId: string | null; title: string | null; wantPaused: boolean; seek: { to: number; n: number } | null; position: number; duration: number; muted: boolean };
type Tv = { itemId: string; title: string; phase: string; position: number; anchor: number; epoch: number; ready: string[] };
type State = { playback: Playback; net: { status: string; room: ({ code: string; tv: Tv | null } & Dict) | null } & Dict; music: boolean } & Dict;

const IDLE_PLAYBACK: Playback = { status: "idle", itemId: null, title: null, wantPaused: false, seek: null, position: 0, duration: 0, muted: false };

/** Le magasin du chalet, réduit à ce que ces modules lisent et écrivent. */
function fakeStore() {
  let state: State;
  const listeners = new Set<(s: State, p: State) => void>();
  const set = (patch: Dict) => {
    const previous = state;
    state = { ...state, ...patch } as State;
    for (const l of [...listeners]) l(state, previous);
  };
  state = {
    playback: IDLE_PLAYBACK,
    net: { status: "off", room: null, you: null, offset: 0, chat: [], publicRooms: [], error: null, look: null },
    lamps: { salon: true, sud: true, nuit: true },
    door: false,
    fire: true,
    music: false,
    settings: { hdrToSdr: false, volume: 1, spatial: true, reverb: 0 },
    setPlayback: (patch: Dict) => set({ playback: { ...state.playback, ...patch } }),
    setNet: (patch: Dict) => set({ net: { ...state.net, ...patch } }),
    setSharedSink: () => {},
    setPhase: () => {},
  } as unknown as State;
  return { getState: () => state, setState: set, subscribe: (l: (s: State, p: State) => void) => (listeners.add(l), () => listeners.delete(l)) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe.skipIf(!fs.existsSync(SRC))("le chalet à plusieurs", () => {
  let store: ReturnType<typeof fakeStore>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
    store = fakeStore();
    vi.doMock(at("state/store.ts"), () => ({ useStore: store, IDLE_PLAYBACK, EMPTY_PANEL: {} }));
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const file of ["state/store.ts", "net/salons.ts", "net/sync.ts", "media/playback.ts", "media/api.ts", "media/music.ts", "media/audio.ts", "media/subtitles.ts", "media/log.ts"]) vi.doUnmock(at(file));
  });

  describe("la télévision commune", () => {
    const open = vi.fn();
    const close = vi.fn();
    const sendTv = vi.fn();
    const resumePosition = vi.fn();
    let clock = { time: 0, ahead: 30, ready: true, ended: false };
    let dispatch: (command: Dict, origin?: "local" | "remote") => void;

    /** Ce que le service diffuse. */
    const show = (tv: Partial<Tv> | null, code = "ABCDEF") =>
      (store.getState() as unknown as { setNet(p: Dict): void }).setNet({
        status: "online",
        room: { code, tv: tv && { itemId: "a", title: "A", phase: "preparing", position: 0, anchor: Date.now(), epoch: 1, ready: [], ...tv } },
      });
    const playback = (patch: Partial<Playback>) => (store.getState() as unknown as { setPlayback(p: Dict): void }).setPlayback(patch);
    const readies = () => sendTv.mock.calls.filter(([m]) => (m as { t: string }).t === "tv.ready").length;

    beforeEach(async () => {
      for (const f of [open, close, sendTv, resumePosition]) f.mockReset();
      sendTv.mockReturnValue(true);
      clock = { time: 0, ahead: 30, ready: true, ended: false };
      // Le lecteur : ouvrir charge, puis le flux est prêt, en pause, à la position demandée.
      open.mockImplementation((item: { id: string; title: string }, from: number) => {
        clock = { time: from, ahead: 30, ready: true, ended: false };
        playback({ ...IDLE_PLAYBACK, status: "paused", itemId: item.id, title: item.title, wantPaused: true, duration: 5400, position: from });
      });
      close.mockImplementation(() => playback({ ...IDLE_PLAYBACK }));
      vi.doMock(at("media/playback.ts"), () => ({ open, close, switchAudio: vi.fn(), chooseSubtitle: vi.fn(), setPlaybackRate: vi.fn(), playbackClock: () => clock }));
      vi.doMock(at("media/api.ts"), () => ({ resumePosition }));
      vi.doMock(at("net/salons.ts"), () => ({ requestRoster: async () => "liste", sendTv, serverNow: () => Date.now() }));
      const tv = (await import(/* @vite-ignore */ at("net/tv.ts"))) as { installSharedTv(): void };
      ({ dispatch } = (await import(/* @vite-ignore */ at("media/commands.ts"))) as { dispatch: typeof dispatch });
      tv.installSharedTv();
    });

    it("un titre qui échoue est rouvert de plus en plus tard, jamais en rafale", () => {
      open.mockImplementation((item: { id: string }) => playback({ ...IDLE_PLAYBACK, status: "error", itemId: item.id }));
      show({ phase: "playing" });
      expect(open).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(4_000);
      expect(open).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      expect(open).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(3600_000);
      // 5 s, 15 s, 1 min, puis toutes les 5 min : une quinzaine sur une heure, et non quatre par seconde.
      expect(open.mock.calls.length).toBeGreaterThan(10);
      expect(open.mock.calls.length).toBeLessThan(18);
    });

    it("une nouvelle préparation réessaie tout de suite un titre en échec", () => {
      open.mockImplementation((item: { id: string }) => playback({ ...IDLE_PLAYBACK, status: "error", itemId: item.id }));
      show({ phase: "playing" });
      vi.advanceTimersByTime(1_000);
      expect(open).toHaveBeenCalledTimes(1);
      show({ epoch: 2 });
      expect(open).toHaveBeenCalledTimes(2);
    });

    it("« prêt » part aussi pour le titre suivant, dont la préparation repart à 1", () => {
      show({ itemId: "a" });
      vi.advanceTimersByTime(1_000);
      expect(readies()).toBe(1);
      show({ itemId: "b" });
      vi.advanceTimersByTime(1_000);
      expect(readies()).toBe(2);
      // Arrêté, puis le même titre relancé.
      show(null);
      show({ itemId: "b" });
      vi.advanceTimersByTime(1_000);
      expect(readies()).toBe(3);
    });

    it("un film fini ici est rouvert quand le salon le relance ou recule, pas à sa fin", () => {
      show({ phase: "playing", position: 5390 });
      vi.advanceTimersByTime(8_000);
      open.mockClear();
      playback({ status: "ended", position: 5400 });
      clock = { time: 0, ahead: 0, ready: false, ended: false };
      vi.advanceTimersByTime(30_000);
      expect(open).not.toHaveBeenCalled();
      // −10 s bien après la fin : dix secondes avant la fin, et non la fin.
      dispatch({ type: "seekBy", delta: -10 });
      expect(sendTv).toHaveBeenLastCalledWith({ t: "tv.seek", to: 5389 });
      show({ position: 5389, epoch: 2 });
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][1]).toBe(5389);
    });

    it("« Reprendre » part de la position du compte ; « du début » reste zéro", async () => {
      show(null);
      vi.stubGlobal("fetch", vi.fn(async () => json({ allowed: true, ticket: "droit" })));
      resumePosition.mockResolvedValue(1234);
      dispatch({ type: "open", item: { id: "a", title: "A" }, from: null });
      await vi.waitFor(() => expect(sendTv).toHaveBeenCalledWith({ t: "tv.open", ticket: "droit", title: "A", from: 1234 }));
      sendTv.mockClear();
      dispatch({ type: "open", item: { id: "a", title: "A" }, from: 0 });
      await vi.waitFor(() => expect(sendTv).toHaveBeenCalledWith({ t: "tv.open", ticket: "droit", title: "A", from: 0 }));
    });

    it("les ordres du salon ne comptent pas comme une présence ; un geste d'ici, si", async () => {
      const presence = (await import(/* @vite-ignore */ at("media/presence.ts"))) as { noteAutoAdvance(): void; autoAdvances(): number };
      presence.noteAutoAdvance();
      show({ itemId: "b" });
      vi.advanceTimersByTime(1_000);
      show({ itemId: "b", phase: "playing", anchor: Date.now() - 1000 });
      vi.advanceTimersByTime(1_000);
      expect(presence.autoAdvances()).toBe(1);
      dispatch({ type: "pause" });
      expect(presence.autoAdvances()).toBe(0);
    });
  });

  describe("la connexion au service", () => {
    class Socket {
      static OPEN = 1;
      static all: Socket[] = [];
      readyState = 1;
      sent: { t: string }[] = [];
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: ((e: { code: number }) => void) | null = null;
      constructor() {
        Socket.all.push(this);
      }
      send(raw: string) {
        this.sent.push(JSON.parse(raw) as { t: string });
      }
      close() {}
      receive(message: unknown) {
        this.onmessage?.({ data: JSON.stringify(message) });
      }
    }
    const ROOM = { code: "ABCDEF", name: "Salon", visibility: "private", members: [], state: {}, game: null, tv: null };
    const pass = () => json({ available: true, pass: "p", socket: "/api/salons/ws" });
    let answer: () => Response;
    let salons: { connect(): Promise<void>; disconnect(): void };

    beforeEach(async () => {
      Socket.all = [];
      vi.stubGlobal("WebSocket", Socket);
      vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/api/salons/pass" ? answer() : json({ look: null }))));
      vi.doMock(at("media/music.ts"), () => ({ cueMusic: vi.fn(), disposeMusic: vi.fn() }));
      answer = pass;
      salons = (await import(/* @vite-ignore */ at("net/salons.ts"))) as typeof salons;
      await salons.connect();
      Socket.all[0].receive({ t: "welcome", you: { id: "1", name: "Alice" }, resume: "jeton", room: ROOM, now: Date.now() });
      expect(store.getState().net.status).toBe("online");
    });

    it("une application qui redémarre garde le salon, et la page y revient", async () => {
      answer = () => new Response("Bad gateway", { status: 502 });
      Socket.all[0].onclose?.({ code: 1006 });
      await vi.advanceTimersByTimeAsync(4_000);
      expect(store.getState().net.status).toBe("reconnecting");
      expect(store.getState().net.room?.code).toBe("ABCDEF");
      answer = () => {
        throw new TypeError("réseau coupé");
      };
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.getState().net.status).toBe("reconnecting");
      answer = pass;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(Socket.all).toHaveLength(2);
    });

    it("un vrai refus (fonction coupée, session finie) rend le chalet solitaire", async () => {
      answer = () => json({ available: false });
      Socket.all[0].onclose?.({ code: 1006 });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(store.getState().net).toMatchObject({ status: "unavailable", room: null });
    });

    it("« Quitter » sort du salon avant d'arrêter : le film des autres continue", async () => {
      const source = fs.readFileSync(at("state/actions.ts"), "utf8");
      const quit = source.slice(source.indexOf("export function quit()"));
      expect(quit.indexOf("disconnect();")).toBeGreaterThan(-1);
      expect(quit.indexOf("disconnect();")).toBeLessThan(quit.indexOf('dispatch({ type: "stop" })'));
      salons.disconnect();
      expect(store.getState().net.room).toBeNull();
      expect(Socket.all[0].sent.map((m) => m.t)).toContain("leave");
      expect(Socket.all[0].sent.map((m) => m.t)).not.toContain("tv.stop");
    });
  });

  describe("la musique du salon", () => {
    it("n'est recalée que pour une nouvelle mise en marche, pas à chaque lampe", async () => {
      const cueMusic = vi.fn();
      vi.doMock(at("media/music.ts"), () => ({ cueMusic }));
      const { applyShared } = (await import(/* @vite-ignore */ at("net/sync.ts"))) as { applyShared(state: Dict, arriving?: boolean): void };
      const state = { musique: { v: 1, value: { on: true, track: 0, since: 1000 } } };
      applyShared(state, true);
      expect(cueMusic).toHaveBeenCalledTimes(1);
      applyShared({ ...state, "lampes.salon": { v: 2, value: false } });
      applyShared({ ...state, porte: { v: 3, value: true } });
      expect(cueMusic).toHaveBeenCalledTimes(1);
      applyShared({ musique: { v: 4, value: { on: true, track: 0, since: 9000 } } });
      expect(cueMusic).toHaveBeenCalledTimes(2);
      applyShared({ musique: { v: 4, value: { on: true, track: 0, since: 9000 } } }, true);
      expect(cueMusic).toHaveBeenCalledTimes(3);
    });

    it("revenir au premier morceau d'une chaîne allumée le fait jouer", async () => {
      const node = () => ({ gain: { value: 0, setTargetAtTime: () => {} }, connect: () => {} });
      const context = { state: "running", currentTime: 0, createMediaElementSource: () => ({ connect: () => {} }), createGain: node };
      const played: string[] = [];
      const listeners: Record<string, () => void> = {};
      const element = { src: "", readyState: 0, currentTime: 0, duration: 100, addEventListener: (n: string, f: () => void) => (listeners[n] = f), play: async () => void played.push(element.src), pause: () => {} };
      vi.stubGlobal("Audio", function () {
        return element;
      });
      // `three` n'est pas installé ici, et Vite refuse d'importer un module introuvable, même doublé : le fichier est
      // compilé et chargé à la main.
      const doubles: Record<string, unknown> = { three: { PositionalAudio: class {} }, "../lib/assets": { assetUrl: (name: string) => name }, "./audio": { audio: () => ({ context, listener: {}, convolver: {} }) } };
      const music = {} as { setMusic(on: boolean, quiet: boolean): void; cueMusic(track: number, seconds: number): void };
      const { outputText } = ts.transpileModule(fs.readFileSync(at("media/music.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
      new Function("require", "exports", outputText)((name: string) => doubles[name], music);
      music.setMusic(true, false);
      listeners.ended();
      expect(played).toEqual(["music/lobby-time.mp4", "music/bossa-antigua.mp4"]);
      music.cueMusic(0, 12);
      expect(played.at(-1)).toBe("music/lobby-time.mp4");
      expect(played).toHaveLength(3);
      // Pendant un film, la chaîne se tait : caler ne la réveille pas.
      music.setMusic(true, true);
      music.cueMusic(1, 0);
      expect(played).toHaveLength(3);
    });
  });

  describe("changer de piste audio", () => {
    async function player() {
      const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
        this.dispatchEvent(new Event("playing"));
      });
      vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
      vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
      const negotiate = vi.fn(async () => ({ playSessionId: "s", mediaSourceId: "m", manifestUrl: "/film.mp4", isDirectPlay: true, title: "A", playbackInfo: { playMethod: "DirectPlay" } }));
      vi.doMock(at("media/api.ts"), () => ({ negotiate, isHdrFile: async () => false, isHdrRange: () => false, PlaybackRefused: class extends Error {}, reportProgress: () => {}, reportStop: () => {}, resumePosition: async () => 0 }));
      vi.doMock(at("media/audio.ts"), () => ({ applyMix: () => {}, connectVideo: () => {} }));
      vi.doMock(at("media/subtitles.ts"), () => ({ loadSubtitles: async () => true }));
      vi.doMock(at("media/log.ts"), () => ({ logLine: () => {}, newLogSession: () => {} }));
      const playback = (await import(/* @vite-ignore */ at("media/playback.ts"))) as { open(item: Dict, from: number): Promise<void>; switchAudio(i: number): void; getVideo(): HTMLVideoElement };
      await playback.open({ id: "a", title: "A" }, 0);
      expect(store.getState().playback.status).toBe("playing");
      return { play, negotiate, playback };
    }

    it("en pause : le film reste en pause", async () => {
      const { play, negotiate, playback } = await player();
      (store.getState() as unknown as { setPlayback(p: Dict): void }).setPlayback({ status: "paused", wantPaused: true });
      play.mockClear();
      playback.switchAudio(2);
      await vi.waitFor(() => expect(negotiate).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(store.getState().playback.wantPaused).toBe(true));
      playback.getVideo().dispatchEvent(new Event("canplay"));
      expect(store.getState().playback.status).toBe("paused");
      expect(play).not.toHaveBeenCalled();
    });

    it("en lecture : le film continue", async () => {
      const { play, playback } = await player();
      play.mockClear();
      playback.switchAudio(2);
      await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
      expect(store.getState().playback).toMatchObject({ status: "playing", wantPaused: false });
    });
  });
});
