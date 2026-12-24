import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// L'exécution commune de la connexion lente (DECISIONS.md §79) : ce qu'elle fait d'un préchauffage quand
// le spectateur saute ailleurs pendant qu'un saut attend son image.

const started: { startSeconds: number; state: string }[] = [];
vi.mock("@/lib/lighterPrewarm", async (original) => {
  const real = await original<typeof import("@/lib/lighterPrewarm")>();
  return {
    ...real,
    startPrewarm: (options: { itemId: string; step: { targetBps: number; tier: number }; startSeconds: number }) => {
      const prewarm = { ...options, state: "ready", startedAt: 0, readyAt: 1, data: null, segment: null, variant: null, ready: Promise.resolve(true), abort: new AbortController() };
      started.push(prewarm);
      return prewarm;
    },
    cancelPrewarm: (prewarm: { state: string }) => {
      prewarm.state = "cancelled";
    },
  };
});

import { SlowLinkRunner, type SlowLinkHost } from "@/lib/slowLinkRunner";
import { SlowLog } from "@/lib/slowLinkPolicy";

/** Un hôte à 0,3 Mbit/s pour 4 demandés : très lent, prouvé — la bascule dès 10 s. */
function host(position: { at: number }) {
  const switches: { resumeAt: number; held: unknown }[] = [];
  const log = new SlowLog();
  const value: SlowLinkHost = {
    itemId: "film",
    log: () => log,
    audioStreamIndex: () => 1,
    over: () => false,
    switchTo: (_step, resumeAt, _cause, held) => void switches.push({ resumeAt, held }),
    screen: () => {},
    giveUp: () => {},
    playbackDecision: () => {},
    seekBlocked: () => false,
    paused: () => false,
    seekMeasure: (elapsedMs) => ({ bytes: Math.round((300_000 / 8) * (elapsedMs / 1000)), receivingMs: elapsedMs }),
    needBps: () => 4_000_000,
    unstable: () => false,
    auto: () => true,
    currentStep: () => null,
    position: () => position.at,
    seekSignal: () => {},
  };
  return { value, switches };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  started.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("un saut resté sans image, puis un autre saut ailleurs", () => {
  it("la bascule part de la position demandée en dernier, jamais de celle d'un préchauffage précédent", async () => {
    // Saut à 1000 s, 10 s sans image : préchauffage à 1000 s. Le spectateur, impatient, saute à 3000 s.
    // Dix secondes plus tard, la bascule reprenait le préchauffage prêt — et le renvoyait à 1000 s,
    // trente-trois minutes en arrière de ce qu'il venait de demander (13/10/2026).
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started.map((p) => p.startSeconds)).toEqual([1000]);
    expect(switches).toHaveLength(0);
    position.at = 3000;
    // Natif : chaque `seeking` relance le compte ; serveur : compté depuis le premier de la série.
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(switches).toHaveLength(1);
    expect(switches[0].resumeAt).toBe(3000);
    // Le préchauffage de 1000 s est refermé ; celui qui sert est à 3000 s.
    expect(started[0].state).toBe("cancelled");
    expect(started.at(-1)?.startSeconds).toBe(3000);
    runner.dispose();
  });

  it("le serveur (compte non relancé) : un second saut juste avant la bascule ne la fait pas partir de l'ancien", async () => {
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started).toHaveLength(1);
    position.at = 3000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches.every((s) => s.resumeAt === 3000)).toBe(true);
    expect(switches).toHaveLength(1);
    runner.dispose();
  });

  it("le même saut, sans autre geste : le préchauffage est repris tel quel, à sa position", async () => {
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(started).toHaveLength(1);
    expect(switches).toHaveLength(1);
    expect(switches[0]).toMatchObject({ resumeAt: 1000, held: started[0] });
    runner.dispose();
  });
});

/** Un hôte de saccades : la règle vient de jouer, la décision est celle des deux vrais lecteurs. */
async function stuttering(options: { recvBps: number; needBps: number }) {
  const { decidePlayback } = await import("@/lib/slowLinkPolicy");
  const live = { ...options, paused: false, auto: true };
  const switches: { targetBps: number; resumeAt: number }[] = [];
  const runner = new SlowLinkRunner();
  const log = new SlowLog();
  const base = host({ at: 600 }).value;
  const decide = (triggered = false, early = false) => {
    const reading = { recvBps: live.recvBps, needBps: live.needBps };
    runner.execute(
      decidePlayback({ triggered: runner.armPlayback(triggered), early, auto: live.auto, prewarm: runner.status("lecture"), currentStep: null, ...reading }),
      "lecture",
      600,
      reading
    );
  };
  runner.attach({
    ...base,
    log: () => log,
    paused: () => live.paused,
    auto: () => live.auto,
    playbackDecision: () => decide(),
    switchTo: (step, resumeAt) => void switches.push({ targetBps: step.targetBps, resumeAt }),
  });
  return { runner, live, switches, decide, log };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("la bascule de saccades pendant une pause (24/12/2026)", () => {
  it("attend la reprise : un film arrêté par le spectateur ne repart pas tout seul en version allégée", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(started).toHaveLength(1);
    expect(s.switches).toHaveLength(0);
    expect(started[0].state).toBe("ready");
    s.live.paused = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.switches).toHaveLength(1);
    s.runner.dispose();
  });

  it("la pause dure : le transcodage préchauffé est refermé, et rien ne bascule à la reprise", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(started[0].state).toBe("cancelled");
    s.live.paused = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.switches).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    s.runner.dispose();
  });

  it("en lecture, la bascule suit le préchauffage aussitôt, comme avant", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.decide(true);
    await settle();
    expect(s.switches).toHaveLength(1);
  });
});

describe("le palier de la bascule (24/12/2026)", () => {
  it("un débit qui a un peu bougé garde le palier préchauffé, sinon tout serait renégocié", async () => {
    const s = await stuttering({ recvBps: 6_000_000, needBps: 16_000_000 });
    s.decide(false, true);
    await settle();
    expect(started[0]).toMatchObject({ step: { targetBps: 3_000_000 } });
    s.live.recvBps = 6_400_000;
    s.decide(true);
    expect(s.switches).toEqual([{ targetBps: 3_000_000, resumeAt: 600 }]);
  });

  it("un débit nettement tombé prend le palier recalculé, plus bas", async () => {
    const s = await stuttering({ recvBps: 9_000_000, needBps: 16_000_000 });
    s.decide(false, true);
    await settle();
    s.live.recvBps = 4_000_000;
    s.decide(true);
    expect(s.switches).toEqual([{ targetBps: 2_000_000, resumeAt: 600 }]);
  });
});

describe("la règle armée ne survit ni à un refus ni à un changement de titre (24/12/2026)", () => {
  it("armée en « Originale », puis « Automatique » : le 2e blocage préchauffe sans basculer", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.auto = false;
    s.decide(true);
    s.live.auto = true;
    s.decide(false, true);
    await settle();
    expect(started).toHaveLength(1);
    expect(s.switches).toHaveLength(0);
    s.runner.dispose();
  });

  it("titre suivant : le préchauffage de l'ancien est refermé et ne bascule pas le nouveau", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    s.runner.titleChanged();
    s.live.paused = false;
    s.decide();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(started[0].state).toBe("cancelled");
    expect(s.switches).toHaveLength(0);
    expect(s.log.fields().slowLink).toContain("préchauffage annulé (titre suivant)");
  });
});
