import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * Revue adverse R1 du 11/12/2026, §4 — F8 rouvert par une séance blanche, et une place rendue avant un
 * `DELETE /Videos/ActiveEncodings` qui pouvait échouer. Doubles de `securite-l1-arret-partage.test.ts`.
 */

vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
let session: Record<string, unknown> = { u: "compte-foyer", jfId: "jf-1", jfToken: "tok", jti: "j-1", role: "user" };
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => session }));
const stopTranscode = vi.fn(async (..._args: unknown[]) => {});
const reportPlaybackStopped = vi.fn(async () => {});
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { reportPlaybackStopped, stopTranscode: (...a: unknown[]) => stopTranscode(...a) } }));
vi.mock("@/lib/db", () => ({ sessionDb: { jfDevice: () => null, exists: () => true }, maintenanceDb: { get: () => null } }));
vi.mock("@/lib/config", () => ({
  config: {
    get player() {
      return { enabled: true };
    },
    app: { sessionSecret: "secret-de-test-assez-long-pour-signer" },
    jellyfin: { url: "http://jf.test", apiKey: "key" },
  },
}));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: async () => null }));
vi.mock("@/lib/castProgress", () => ({ castProgressRelay: () => ({ notePageReport: vi.fn(), noteCastSegment: vi.fn() }) }));
vi.mock("@/lib/playbackReport", () => ({ reportPlayback: async (_s: unknown, _k: unknown, _i: unknown, _p: unknown, send: () => Promise<void>) => (await send(), NextResponse.json({ ok: true })) }));
vi.mock("@/lib/playbackDevice", () => ({ playbackDevice: () => ({ id: "d", name: "n" }) }));
vi.mock("@/lib/lostStopPosition", () => ({ recoverLostPosition: async () => "avancée" }));

// La limite d'un lien : le lien lui-même et les battements de lecture, choisis par chaque test.
let share: { id: string; maxStreams: number; active: boolean } | null = { id: "lien-1", maxStreams: 3, active: true };
const beating = new Set<string>();
vi.mock("@/lib/share/store", () => ({
  sharesDb: { get: (id: string) => (share && id === share.id ? share : null) },
  shareIsActive: (s: { active: boolean } | null) => !!s?.active,
}));
vi.mock("@/lib/share/scope", () => ({ itemInShare: async () => true }));
vi.mock("@/lib/activity/presence", () => ({ playingSessionsOf: () => [...beating] }));

import { activeTranscodes, admitTranscode, resetTranscodeBudget } from "@/lib/transcodeBudget";

const ITEM = "0123456789abcdef0123456789abcdef";
const req = (body: Record<string, unknown>) =>
  ({ cookies: { get: () => ({ value: "t" }) }, json: async () => body, headers: new Headers() }) as unknown as NextRequest;
const job = (playSessionId: string, deviceId = "dev") => ({ itemId: ITEM, mediaSourceId: ITEM, deviceId, playSessionId });

beforeEach(async () => {
  vi.clearAllMocks();
  resetTranscodeBudget();
  session = { u: "compte-foyer", jfId: "jf-1", jfToken: "tok", jti: "j-1", role: "user" };
  share = { id: "lien-1", maxStreams: 3, active: true };
  beating.clear();
  (await import("@/lib/share/streamLeases")).resetShareStreams();
  (await import("@/lib/prewarmSessions")).forgetPrewarmSessions();
});

describe("R1 §4 — une place rendue seulement contre un arrêt réussi (F8)", () => {
  it("une séance blanche à l'arrêt : 400, rien n'est arrêté ni rendu", async () => {
    expect(admitTranscode("jf-1", job("p1"))).toBe(true);
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    for (const playSessionId of [" ", "\t", "  \n", 42]) {
      const res = await POST(req({ itemId: ITEM, mediaSourceId: ITEM, playSessionId, positionTicks: 1 }));
      expect(res.status, JSON.stringify(playSessionId)).toBe(400);
    }
    expect(reportPlaybackStopped).not.toHaveBeenCalled();
    expect(stopTranscode).not.toHaveBeenCalled();
    expect(activeTranscodes("jf-1")).toBe(1);
  });

  it("le `DELETE` échoue (Jellyfin saturé) : la place reste comptée", async () => {
    for (let i = 0; i < 5; i++) expect(admitTranscode("jf-1", job(`p${i}`))).toBe(true);
    stopTranscode.mockRejectedValueOnce(new Error("ActiveEncodings délai dépassé"));
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    const res = await POST(req({ itemId: ITEM, mediaSourceId: ITEM, playSessionId: "p3", positionTicks: 1 }));
    // Le rapport d'arrêt, lui, est passé : la réponse ne change pas pour la page.
    expect(res.status).toBe(200);
    expect(stopTranscode).toHaveBeenCalledWith("dev", "p3");
    expect(activeTranscodes("jf-1")).toBe(5);
    expect(admitTranscode("jf-1", job("p5"))).toBe(false);
  });

  it("le `DELETE` réussit : la place se libère, et la lecture suivante passe", async () => {
    for (let i = 0; i < 5; i++) expect(admitTranscode("jf-1", job(`p${i}`))).toBe(true);
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    const res = await POST(req({ itemId: ITEM, mediaSourceId: ITEM, playSessionId: "p3", positionTicks: 1 }));
    expect(res.status).toBe(200);
    expect(activeTranscodes("jf-1")).toBe(4);
    expect(admitTranscode("jf-1", job("p5"))).toBe(true);
  });

  it("deux appareils sous une séance : seul celui dont l'arrêt a réussi est rendu", async () => {
    expect(admitTranscode("jf-1", job("p1", "dev-a"))).toBe(true);
    expect(admitTranscode("jf-1", job("p1", "dev-b"))).toBe(true);
    stopTranscode.mockImplementation(async (deviceId: unknown) => {
      if (deviceId === "dev-b") throw new Error("ActiveEncodings 500");
    });
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    await POST(req({ itemId: ITEM, mediaSourceId: ITEM, playSessionId: "p1", positionTicks: 1 }));
    stopTranscode.mockImplementation(async () => {});
    expect(activeTranscodes("jf-1")).toBe(1);
    const { sessionTranscodes } = await import("@/lib/transcodeBudget");
    expect(sessionTranscodes("jf-1", "p1")).toEqual([{ deviceId: "dev-b", playSessionId: "p1" }]);
  });

  it("une séance entourée d'espaces est lue sans eux : l'arrêt ordinaire reste celui de la page", async () => {
    expect(admitTranscode("jf-1", job("p1"))).toBe(true);
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    expect((await POST(req({ itemId: ITEM, mediaSourceId: ITEM, playSessionId: " p1 ", positionTicks: 1 }))).status).toBe(200);
    expect(reportPlaybackStopped).toHaveBeenCalledWith("jf-1", ITEM, "tok", "p1", ITEM, 1, expect.anything(), expect.anything());
    expect(activeTranscodes("jf-1")).toBe(0);
  });
});

describe("R1 §4 — le compte des places ne connaît pas de séance blanche", () => {
  it("`forgetTranscode` et `sessionTranscodes` n'acceptent qu'une séance de forme stricte", async () => {
    const { forgetTranscode, sessionTranscodes } = await import("@/lib/transcodeBudget");
    expect(admitTranscode("jf-1", job("p1"))).toBe(true);
    for (const blank of [" ", "", "\t", null, undefined, 3]) {
      expect(forgetTranscode("jf-1", blank)).toEqual([]);
      expect(sessionTranscodes("jf-1", blank)).toEqual([]);
    }
    expect(activeTranscodes("jf-1")).toBe(1);
    expect(forgetTranscode("jf-1", "p1", "autre-appareil")).toEqual([]);
    expect(forgetTranscode("jf-1", "p1", "dev")).toEqual([{ deviceId: "dev", playSessionId: "p1" }]);
    expect(activeTranscodes("jf-1")).toBe(0);
  });

  it("`playSessionIdOf` : la règle, ses bords", async () => {
    const { playSessionIdOf } = await import("@/lib/playSessionId");
    expect(playSessionIdOf("0123456789abcdef0123456789abcdef")).toBe("0123456789abcdef0123456789abcdef");
    expect(playSessionIdOf(`cine-engine-${ITEM}`)).toBe(`cine-engine-${ITEM}`);
    expect(playSessionIdOf("  p1 ")).toBe("p1");
    expect(playSessionIdOf("x".repeat(128))).toBe("x".repeat(128));
    for (const bad of ["", " ", " ", "x".repeat(129), "p 1", "p/1", "p%201", null, undefined, 7, {}]) {
      expect(playSessionIdOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
