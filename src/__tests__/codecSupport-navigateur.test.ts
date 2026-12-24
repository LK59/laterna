// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Le sondage des codecs dans un navigateur à MediaSource : une absence de réponse n'est pas un « non »
// (24/12/2026). Gardée comme telle, elle faisait réencoder le HEVC jusqu'à la mise à jour du navigateur.

/** Les types dont `sourceopen` ne vient pas ; les autres répondent oui. */
let silent = false;
let asked = 0;
class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  constructor() {
    super();
    asked += 1;
    if (!silent) queueMicrotask(() => this.dispatchEvent(new Event("sourceopen")));
  }
  addSourceBuffer = vi.fn();
}

async function detect() {
  const done = (await import("@/lib/codecSupport")).detectCodecSupport();
  await vi.advanceTimersByTimeAsync(10_000);
  return done;
}
const kept = () => Object.keys(localStorage).filter((key) => key.startsWith("cine:codec-support"));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  silent = false;
  asked = 0;
  vi.stubGlobal("MediaSource", FakeMediaSource);
  URL.createObjectURL = () => "blob:x";
  URL.revokeObjectURL = () => {};
  HTMLMediaElement.prototype.load = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("detectCodecSupport, sondage réel", () => {
  it("une réponse complète est gardée", async () => {
    expect((await detect()).video["mp4/hevc10"]).toBe(true);
    expect(kept()).toHaveLength(1);
  });

  it("sans réponse à temps : non pour cette lecture, mais rien d'écrit — la page suivante redemande", async () => {
    silent = true;
    expect((await detect()).video["mp4/hevc10"]).toBe(false);
    expect(kept()).toHaveLength(0);
    // Dans la même page, pas de nouvelle attente à chaque ouverture.
    const before = asked;
    await detect();
    expect(asked).toBe(before);
    vi.resetModules();
    silent = false;
    expect((await detect()).video["mp4/hevc10"]).toBe(true);
    expect(kept()).toHaveLength(1);
  });

  it("faussée par l'arrière-plan : redemandée dès l'ouverture suivante", async () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    silent = true;
    await detect();
    silent = false;
    expect((await detect()).video["mp4/hevc10"]).toBe(true);
  });
});
