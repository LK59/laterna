// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LossProbe } from "@/lib/playerBench/lossProbe";
import { runLossTrial, simulateLoss, type LossTrial } from "@/lib/playerBench/lossScenarios";
import { markRunning, nextArm, REST_AFTER_LOSS_MS, restLeft, takeInterrupted } from "@/lib/playerBench/lossMemory";
import { runBench, type BenchDeps } from "@/lib/playerBench/runner";
import type { BenchBridge } from "@/lib/playerBench/bridge";

class FakeBuffer extends EventTarget {
  updating = false;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  appendBuffer(_data: BufferSource) {}
}
class FakeSource extends EventTarget {
  readyState = "open";
  sourceBuffers: FakeBuffer[] = [new FakeBuffer(), new FakeBuffer()];
  endOfStream = vi.fn();
  removeSourceBuffer(b: FakeBuffer) {
    this.sourceBuffers = this.sourceBuffers.filter((x) => x !== b);
  }
}

/** Un élément dont l'état se pose à la main : jsdom n'a ni MediaSource ni lecture. */
class FakeMedia extends EventTarget {
  readyState = 4;
  networkState = 2;
  error: { code: number } | null = null;
  currentTime = 1000;
  paused = false;
  seeking = false;
  held: FakeSource | null = new FakeSource();
  get srcObject() {
    return this.held;
  }
  set srcObject(v: FakeSource | null) {
    this.held = v;
  }
  load() {
    this.reload();
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  /** Ce que WebKit fait de lui-même, dans son ordre : fermer, vider, rouvrir sans tampons. */
  reload() {
    const s = this.held!;
    s.readyState = "closed";
    s.sourceBuffers = [];
    this.readyState = 0;
    this.networkState = 3;
    this.currentTime = 0;
    s.dispatchEvent(new Event("sourceclose"));
    this.dispatchEvent(new Event("emptied"));
    this.networkState = 2;
    s.readyState = "open";
    this.dispatchEvent(new Event("loadstart"));
    s.dispatchEvent(new Event("sourceopen"));
  }
}

function rig(options: { onTick?: (now: number, media: FakeMedia) => void; recovers?: boolean } = {}) {
  let now = 0;
  let open = false;
  let handed = false;
  const media = new FakeMedia();
  const seeks: number[] = [];
  const bridge = {
    itemId: "film", media: () => media as unknown as HTMLVideoElement, path: () => "remux", ready: () => media.readyState >= 2,
    error: () => null, duration: () => 6000,
    seek: (s: number) => { seeks.push(s); media.currentTime = s; },
  } as unknown as BenchBridge;
  let lostAt: number | null = null;
  let last = 1000;
  const closes: number[] = [];
  const deps: BenchDeps = {
    open: () => { open = true; },
    close: () => { open = false; closes.push(now); },
    bridge: () => (open && !handed ? bridge : null),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      options.onTick?.(now, media);
      if (media.readyState === 0) {
        lostAt ??= now;
        if (now - lostAt > 1500) {
          if (options.recovers) { media.readyState = 4; media.currentTime = seeks.at(-1) ?? last; }
          else handed = true;
        }
      } else if (!media.paused && open) { media.currentTime += ms / 1000; last = media.currentTime; }
    },
    ask: async () => "yes", progress: () => {}, cancelled: () => false, report: () => {}, handedOver: () => handed,
  };
  return { deps, media, seeks, closes, at: () => now };
}
const run = (trial: LossTrial, deps: BenchDeps) => runLossTrial({ itemId: "film", title: "Film", resumeAt: 1000 }, trial, deps);
const factsOf = (r: { facts: Record<string, unknown> }) => r.facts as unknown as { outcome: string; losses: { origin: string; errorCode: number | null; lastTime: number }[]; reopened: boolean; events: string[]; scenario: string };

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("lossProbe — qui a rechargé l'élément", () => {
  it("un rechargement que la page n'a pas demandé est du navigateur, réouverture comprise", () => {
    const media = new FakeMedia();
    let now = 0;
    const probe = new LossProbe(() => now);
    probe.follow(media as unknown as HTMLVideoElement);
    probe.sample();
    now = 1000;
    media.reload();
    const report = probe.stop();
    expect(report.losses).toHaveLength(1);
    expect(report.losses[0]).toMatchObject({ origin: "navigateur", errorCode: null, lastTime: 1000, at: 1000 });
    expect(report.reopened).toBe(true);
    const names = report.events.map((e) => e.split(" ")[1]);
    expect(names).toEqual(["relevé", "sourceclose", "emptied", "loadstart", "sourceopen"]);
    expect(report.events[1]).toContain("src=closed tampons=0 rs=0 rés=3 err=-");
  });
  it("le même après un load() de la page est de la page, et une erreur porte son code", () => {
    const media = new FakeMedia();
    const probe = new LossProbe(() => 0);
    probe.follow(media as unknown as HTMLVideoElement);
    media.load();
    expect(probe.lossCount).toBe(1);
    expect(probe.firstLoss()).toBeNull();
    const other = new FakeMedia();
    const failed = new LossProbe(() => 0);
    failed.follow(other as unknown as HTMLVideoElement);
    other.error = { code: 3 };
    other.dispatchEvent(new Event("error"));
    expect(failed.firstLoss()).toMatchObject({ origin: "code", errorCode: 3 });
  });
  it("compte les octets sans changer l'envoi, et rend l'élément tel quel", () => {
    const media = new FakeMedia();
    const buffer = media.held!.sourceBuffers[0];
    const sent = vi.spyOn(FakeBuffer.prototype, "appendBuffer");
    const probe = new LossProbe(() => 0);
    probe.follow(media as unknown as HTMLVideoElement);
    const data = new Uint8Array(500);
    buffer.appendBuffer(data);
    expect(sent).toHaveBeenCalledWith(data);
    expect(probe.stop().appendedBytes).toBe(500);
    for (const name of ["load", "src", "srcObject"]) expect(Object.hasOwn(media, name)).toBe(false);
    expect(Object.hasOwn(buffer, "appendBuffer")).toBe(false);
  });
  it("borne le relevé", () => {
    const media = new FakeMedia();
    const probe = new LossProbe(() => 0);
    probe.follow(media as unknown as HTMLVideoElement);
    for (let i = 0; i < 1000; i++) { media.dispatchEvent(new Event("waiting")); probe.sample(); }
    const report = probe.stop();
    expect(JSON.stringify(report).length).toBeLessThan(60_000);
    expect(report.dropped).toBeGreaterThan(0);
  });
});

describe("essais — chercher la vraie perte", () => {
  it("va au bout sans perte, sans prendre ses propres fermetures pour des pertes", async () => {
    const { deps, closes } = rig();
    const result = await run({ scenario: "ouvertures" }, deps);
    expect(result.verdict).toBe("ok");
    expect(closes).toHaveLength(3);
    expect(factsOf(result).losses).toHaveLength(0);
    expect(restLeft()).toBe(0);
    expect(result.elapsedMs).toBeLessThan(120_000);
  });
  it("s'arrête à la première perte, et impose le repos", async () => {
    let done = false;
    const r = rig({ onTick: (now, media) => { if (now > 9000 && !done) { done = true; media.reload(); } } });
    const result = await run({ scenario: "ouvertures" }, r.deps);
    expect(result.verdict).toBe("fail");
    expect(factsOf(result)).toMatchObject({ outcome: "source perdue", reopened: true });
    expect(factsOf(result).losses[0]).toMatchObject({ origin: "navigateur" });
    expect(r.at()).toBeLessThan(10_000);
    expect(restLeft()).toBeGreaterThan(REST_AFTER_LOSS_MS - 2000);
  });
  it("cinq sauts d'un côté, un seul de l'autre, à la même arrivée", async () => {
    const burst = rig();
    await run({ scenario: "rafale" }, burst.deps);
    const single = rig();
    await run({ scenario: "saut-unique" }, single.deps);
    expect(burst.seeks).toHaveLength(5);
    expect(single.seeks).toHaveLength(1);
    expect(burst.seeks[4]).toBeCloseTo(single.seeks[0], 0);
  });
  it("une page cachée arrête l'essai sans en tirer de verdict", async () => {
    const { deps } = rig();
    const result = await run({ scenario: "ouvertures" }, { ...deps, hidden: () => deps.now() > 5000 });
    expect(result.verdict).toBe("skip");
  });
});

describe("essais — provoquer la perte", () => {
  it("dit que le lecteur est revenu au bon endroit", async () => {
    const result = await run({ scenario: "reprise", simulated: "rechargement" }, rig({ recovers: true }).deps);
    expect(result.checks).toEqual([expect.objectContaining({ id: "reprise", verdict: "ok" })]);
    expect(restLeft()).toBe(0);
  });
  it("après des sauts, attend le lecteur à la dernière cible", async () => {
    const r = rig({ recovers: true });
    const result = await run({ scenario: "reprise", simulated: "rechargement-apres-saut" }, r.deps);
    expect(r.seeks).toHaveLength(3);
    expect(result.checks[0].detail).toContain(`attendu ${r.seeks[2].toFixed(1)} s`);
    expect(result.verdict).toBe("ok");
  });
  it("dit que le lecteur est passé au serveur", async () => {
    const result = await run({ scenario: "reprise", simulated: "rechargement" }, rig().deps);
    expect(result.verdict).toBe("fail");
    expect(factsOf(result).outcome).toBe("passé au lecteur serveur");
  });
  it("retire les tampons, ou finit le flux en erreur ; sans source joignable, ne prétend rien", async () => {
    const media = new FakeMedia();
    const video = media as unknown as HTMLVideoElement;
    const sleep = async () => {};
    const source = media.held!;
    expect(await simulateLoss(video, "tampons-retires", sleep)).toBe(true);
    expect(source.sourceBuffers).toHaveLength(0);
    expect(await simulateLoss(video, "erreur-decodage", sleep)).toBe(true);
    expect(source.endOfStream).toHaveBeenCalledWith("decode");
    media.held = null;
    expect(await simulateLoss(video, "tampons-retires", sleep)).toBe(false);
  });
});

describe("mémoire des essais", () => {
  it("tire les bras par paires, donc en nombre égal", () => {
    const drawn = Array.from({ length: 20 }, () => nextArm("sauts", ["a", "b"]));
    for (let i = 0; i < 20; i += 2) expect(new Set(drawn.slice(i, i + 2)).size).toBe(2);
  });
  it("rend une fois l'essai qu'une page fermée a laissé, et rien après un essai fini", async () => {
    const trial = { runId: "perte-1", itemId: "film", title: "Film", scenario: "ouvertures", startedAt: Date.now() };
    markRunning(trial);
    expect(takeInterrupted()).toEqual(trial);
    expect(takeInterrupted()).toBeNull();
    markRunning(trial);
    const { deps } = rig();
    await runBench({ runId: "perte-1", items: [{ itemId: "film", title: "Film" }], depth: "quick", interactive: false, loss: { scenario: "saut-unique" } }, deps);
    expect(takeInterrupted()).toBeNull();
  });
});
