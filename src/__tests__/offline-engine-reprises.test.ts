import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Le moteur hors ligne quand la suite manque, quand le navigateur reprend ce qu'il avait, et à la fin
 * du film (chasse aux défauts du 24/12/2026). Le film est fait de fragments de dix secondes et de cent
 * octets ; la fausse MediaSource suit la norme sur ce qui compte ici : un `remove` rouvre une source
 * déclarée finie, et le tampon a de vraies plages.
 */
vi.mock("@/lib/offline/fmp4", async (original) => ({
  ...(await original<typeof import("@/lib/offline/fmp4")>()),
  parseInit: () => ({ mime: "video/mp4", bytes: new Uint8Array([255]), end: 100, tracks: [{ kind: "video", id: 1 }] }),
  scanFragments: async (_read: unknown, from: number, available: number) => {
    const fragments = [];
    let at = from;
    for (; at + 100 <= available; at += 100) fragments.push(fragmentAt(at));
    return { fragments, next: at };
  },
  Fmp4Reader: class {
    constructor(private readonly read: (o: number, l: number) => Promise<Uint8Array>) {}
    async fragment(f: { offset: number; size: number; time: number }) {
      const bytes = await this.read(f.offset, f.size);
      return bytes.length < f.size ? null : { bytes: new Uint8Array([f.time / 10]), entry: true };
    }
  },
}));

import { OfflineEngine, OfflineNotReady, OfflineVersionChanged, type OfflineEngineEvents, type OfflineSource } from "@/lib/offline/offlineEngine";

/** L'en-tête fait cent octets, le fragment `n` les cent suivants. */
const fragmentAt = (offset: number) => ({ offset, size: 100, time: (offset / 100 - 1) * 10 });
const bytesFor = (seconds: number) => 100 + (seconds / 10) * 100;

type Range = [number, number];
let ranges: Range[] = [];
let media: FakeMediaSource;
let appended: number[] = [];

function cut(from: number, to: number) {
  ranges = ranges.flatMap(([a, b]): Range[] => {
    const kept: Range[] = [];
    if (a < Math.min(b, from)) kept.push([a, Math.min(b, from)]);
    if (Math.max(a, to) < b) kept.push([Math.max(a, to), b]);
    return kept;
  });
}
function add(from: number, to: number) {
  cut(from, to);
  ranges = [...ranges, [from, to] as Range].sort((x, y) => x[0] - y[0]);
  ranges = ranges.reduce<Range[]>((out, r) => {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
    return out;
  }, []);
}

class FakeBuffer extends EventTarget {
  updating = false;
  constructor(private readonly owner: FakeMediaSource) {
    super();
  }
  private run(work: () => void) {
    if (this.updating || this.owner.readyState === "closed") throw new DOMException("tampon indisponible", "InvalidStateError");
    this.updating = true;
    if (this.owner.readyState === "ended") this.owner.readyState = "open";
    setTimeout(() => {
      work();
      this.updating = false;
      this.dispatchEvent(new Event("updateend"));
    }, 1);
  }
  appendBuffer(bytes: Uint8Array) {
    this.run(() => {
      if (bytes[0] === 255) return;
      appended.push(bytes[0] * 10);
      add(bytes[0] * 10, bytes[0] * 10 + 10);
    });
  }
  remove(from: number, to: number) {
    this.run(() => cut(from, to));
  }
  evict(from: number, to: number) {
    cut(from, to);
    this.dispatchEvent(Object.assign(new Event("bufferedchange"), { removedRanges: { length: 1, start: () => from, end: () => to } }));
  }
}
class FakeMediaSource extends EventTarget {
  readyState = "open";
  duration = NaN;
  ends = 0;
  buffer!: FakeBuffer;
  static isTypeSupported = () => true;
  constructor() {
    super();
    media = this;
    setTimeout(() => this.dispatchEvent(new Event("sourceopen")), 0);
  }
  addSourceBuffer() {
    this.buffer = new FakeBuffer(this);
    return this.buffer;
  }
  endOfStream() {
    this.ends += 1;
    this.readyState = "ended";
  }
}

function fakeVideo() {
  const video = new EventTarget() as EventTarget & Record<string, unknown>;
  let now = 0;
  Object.assign(video, { seeking: false, srcObject: null, disableRemotePlayback: false, removeAttribute: () => {}, load: () => {} });
  Object.defineProperty(video, "currentTime", {
    get: () => now,
    // Comme un vrai élément : écrire la tête est un saut.
    set: (t: number) => {
      now = t;
      setTimeout(() => video.dispatchEvent(new Event("seeking")), 0);
    },
  });
  Object.defineProperty(video, "buffered", { get: () => ({ length: ranges.length, start: (i: number) => ranges[i][0], end: (i: number) => ranges[i][1] }) });
  return {
    video: video as unknown as HTMLVideoElement,
    /** La lecture avance : la tête bouge et le dit, sans saut. */
    play: (t: number) => {
      now = t;
      video.dispatchEvent(new Event("timeupdate"));
    },
  };
}

/** Une source dont on règle ce qui est indexé, ce qui est lisible, et si elle est entière. */
function setup(state: { indexed: number; readable: number; complete: boolean }, over: Partial<OfflineSource> = {}) {
  const calls = { scans: 0, reads: 0 };
  const source: OfflineSource = {
    available: () => state.indexed,
    complete: () => state.complete,
    scan: async (from) => {
      calls.scans += 1;
      const fragments = [];
      for (let at = from; at + 100 <= state.indexed; at += 100) fragments.push(fragmentAt(at));
      return { fragments, next: from + fragments.length * 100 };
    },
    read: async (offset, length) => {
      calls.reads += 1;
      return new Uint8Array(Math.max(0, Math.min(length, state.readable - offset)));
    },
    ...over,
  };
  const events = { onError: vi.fn<(m: string) => void>(), onBeyond: vi.fn<(t: number) => void>(), onLost: vi.fn<(why: "closed" | "version") => void>() } satisfies OfflineEngineEvents;
  const { video, play } = fakeVideo();
  return { engine: new OfflineEngine(video, source, null, events), events, video, play, calls };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function open(engine: OfflineEngine, at = 0) {
  const opened = engine.open(at);
  await wait(100);
  await opened;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("MediaSource", FakeMediaSource);
  ranges = [];
  appended = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ouvrir au-delà de ce qui est préparé (C4)", () => {
  it("refusé tout de suite, sans toucher à la position ni boucler", async () => {
    const { engine, events, video, calls } = setup({ indexed: bytesFor(120), readable: bytesFor(120), complete: false });
    const refused = engine.open(3600).catch((e: unknown) => e);
    await wait(5_000);
    expect(await refused).toBeInstanceOf(OfflineNotReady);
    expect(video.currentTime).toBe(0);
    expect(events.onBeyond).not.toHaveBeenCalled();
    expect(calls.scans).toBe(1);
  });

  it("un fichier entier s'ouvre où on le demande, comme avant", async () => {
    const { engine } = setup({ indexed: bytesFor(120), readable: bytesFor(120), complete: true });
    await open(engine, 100);
    expect(ranges).toEqual([[100, 120]]);
    engine.close();
  });

  it("un saut au-delà, lui, dit et revient à la position d'avant — une fois", async () => {
    const { engine, events, video, play } = setup({ indexed: bytesFor(120), readable: bytesFor(120), complete: false });
    await open(engine);
    play(20);
    video.currentTime = 3600;
    await wait(1_000);
    expect(events.onBeyond).toHaveBeenCalledTimes(1);
    expect(video.currentTime).toBe(20);
    engine.close();
  });
});

describe("la suite manque un moment (C57, C92)", () => {
  it("le réseau revenu, la lecture repart d'elle-même, sans `timeupdate`", async () => {
    const state = { indexed: bytesFor(600), readable: bytesFor(100), complete: false };
    const { engine, play } = setup(state);
    await open(engine);
    play(50);
    await wait(100);
    play(100); // tout le tampon est lu : l'élément attend, et se tait
    await wait(6_000);
    expect(ranges[ranges.length - 1][1]).toBe(100);
    state.readable = bytesFor(600);
    await wait(2_100);
    expect(ranges[ranges.length - 1][1]).toBe(160);
    engine.close();
  });

  it("un fichier dit entier dont des octets manquent : une erreur, pas une attente sans fin", async () => {
    const { engine, events } = setup({ indexed: bytesFor(600), readable: bytesFor(30), complete: true });
    await open(engine);
    expect(events.onError).toHaveBeenCalledTimes(1);
    engine.close();
  });
});

describe("une seule relance à la fois (C260)", () => {
  it("rattrapé la préparation : l'index se redemande toutes les deux secondes, pas à chaque battement", async () => {
    const { engine, play, calls } = setup({ indexed: bytesFor(40), readable: bytesFor(40), complete: false });
    await open(engine);
    calls.scans = 0;
    for (let i = 0; i < 80; i++) {
      play(i / 4);
      await wait(250);
    }
    expect(calls.scans).toBeGreaterThan(5);
    expect(calls.scans).toBeLessThanOrEqual(12);
    // Et plus rien une fois fermé.
    engine.close();
    calls.scans = 0;
    await wait(10_000);
    expect(calls.scans).toBe(0);
  });
});

describe("la fin du film (C96, C192, C259, C261)", () => {
  async function toTheEnd(play: (t: number) => void, seconds: number, from = 0) {
    for (let t = from; t <= seconds; t += 2) {
      play(t);
      await wait(2_000);
    }
  }

  it("déclarée une fois, et la source reste finie jusqu'à la dernière image", async () => {
    const { engine, play } = setup({ indexed: bytesFor(200), readable: bytesFor(200), complete: true });
    await open(engine);
    await toTheEnd(play, 200);
    expect(media.readyState).toBe("ended");
    expect(media.ends).toBe(1);
    engine.close();
  });

  it("un retour en arrière hors du tampon rouvre, puis la fin est redite", async () => {
    const { engine, play, video } = setup({ indexed: bytesFor(200), readable: bytesFor(200), complete: true });
    await open(engine);
    await toTheEnd(play, 198);
    video.currentTime = 10;
    await wait(200);
    expect(media.readyState).toBe("open");
    await toTheEnd(play, 200, 10);
    expect(media.readyState).toBe("ended");
    expect(media.ends).toBe(2);
    engine.close();
  });

  it("déclarée aussi quand seule la copie du serveur est entière", async () => {
    const state = { indexed: bytesFor(100), readable: bytesFor(100), complete: false };
    let done = false;
    const { engine, play } = setup(state, {
      scan: async (from) => ({ fragments: Array.from({ length: (state.indexed - from) / 100 }, (_, i) => fragmentAt(from + i * 100)), next: state.indexed, done }),
    });
    await open(engine);
    await toTheEnd(play, 60);
    expect(media.ends).toBe(0);
    done = true;
    await wait(2_100);
    expect(media.readyState).toBe("ended");
    engine.close();
  });
});

describe("ce que le navigateur retire devant la tête (P2)", () => {
  it("relu, dans l'ordre, sans verser tout le film", async () => {
    const { engine, play } = setup({ indexed: bytesFor(600), readable: bytesFor(600), complete: true });
    await open(engine);
    play(5);
    await wait(50);
    media.buffer.evict(20, 40);
    await wait(100);
    play(6);
    await wait(100);
    expect(ranges).toEqual([[0, 70]]);
    engine.close();
  });

  it("la mémoire manque encore : la relecture attend, sans remplir au-delà", async () => {
    const { engine, play } = setup({ indexed: bytesFor(600), readable: bytesFor(600), complete: true });
    await open(engine);
    play(5);
    await wait(50);
    media.buffer.evict(20, 40);
    await wait(100);
    const before = appended.length;
    media.buffer.evict(20, 40);
    await wait(5_000);
    expect(appended.length).toBe(before);
    await wait(8_000);
    expect(ranges[0][1]).toBeGreaterThanOrEqual(60);
    engine.close();
  });

  it("ce qu'il retire derrière la tête ne change rien", async () => {
    const { engine, play } = setup({ indexed: bytesFor(600), readable: bytesFor(600), complete: true });
    await open(engine);
    play(25);
    await wait(100);
    const before = appended.length;
    media.buffer.evict(0, 20);
    await wait(500);
    expect(appended.length).toBe(before);
    engine.close();
  });
});

describe("le moteur perdu (P3, C84)", () => {
  it("la source reprise par le navigateur se dit `closed`, une fermeture voulue ne dit rien", async () => {
    const { engine, events } = setup({ indexed: bytesFor(600), readable: bytesFor(600), complete: true });
    await open(engine);
    media.readyState = "closed";
    media.dispatchEvent(new Event("sourceclose"));
    expect(engine.lost).toBe(true);
    expect(events.onLost).toHaveBeenCalledWith("closed");
    expect(events.onError).not.toHaveBeenCalled();
    engine.close();
    events.onLost.mockClear();
    media.dispatchEvent(new Event("sourceclose"));
    expect(events.onLost).not.toHaveBeenCalled();
  });

  it("une version repréparée : le tampon se joue d'abord, puis le moteur se dit périmé", async () => {
    const state = { indexed: bytesFor(600), readable: bytesFor(600), complete: false };
    let changed = false;
    const { engine, events, play } = setup(state, {
      read: async (offset, length) => {
        if (changed) throw new OfflineVersionChanged();
        return new Uint8Array(Math.min(length, state.readable - offset));
      },
    });
    await open(engine);
    changed = true;
    play(30);
    await wait(4_000);
    expect(events.onLost).not.toHaveBeenCalled();
    play(57);
    await wait(2_100);
    expect(events.onLost).toHaveBeenCalledWith("version");
    expect(events.onError).not.toHaveBeenCalled();
    engine.close();
  });
});
