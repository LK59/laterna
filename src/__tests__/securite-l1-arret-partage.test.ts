import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

/**
 * Revue de sécurité du 10/12/2026, lot L1 — la place d'un transcodage rendue sans arrêt (F8), et la
 * limite de lectures d'un lien de partage (F33, F57, F30) comptée d'après ce que le serveur sert.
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

describe("F8 — une place rendue seulement contre un arrêt réel", () => {
  // Une séance nommée seule (la forme d'avant le 10/12/2026, toujours acceptée) ou un ffmpeg complet.
  const fill = (full = false) => {
    for (let i = 0; i < 5; i++) expect(admitTranscode("jf-1", full ? job(`p${i}`) : `p${i}`)).toBe(true);
    expect(admitTranscode("jf-1", full ? job("p5") : "p5")).toBe(false);
  };

  it("un arrêt « late » ne rend pas la place (il n'arrête rien chez Jellyfin)", async () => {
    fill();
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    const res = await POST(req({ itemId: ITEM, playSessionId: "p3", positionTicks: 10_000_000, late: true, lateByMs: 1000 }));
    expect(res.status).toBe(200);
    expect(activeTranscodes("jf-1")).toBe(5);
    expect(admitTranscode("jf-1", "p5")).toBe(false);
  });

  it("des paramètres invalides, un préchauffage inconnu : la place reste comptée", async () => {
    fill();
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    expect((await POST(req({ itemId: ITEM, playSessionId: "p3" }))).status).toBe(400);
    expect((await POST(req({ itemId: ITEM, playSessionId: "p3", deviceId: "dev", prewarm: true }))).status).toBe(404);
    expect(activeTranscodes("jf-1")).toBe(5);
    expect(stopTranscode).not.toHaveBeenCalled();
  });

  it("un arrêt réel rend la place et arrête le ffmpeg chez Jellyfin, par sa séance", async () => {
    fill(true);
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    const res = await POST(req({ itemId: ITEM, playSessionId: "p3", mediaSourceId: ITEM, positionTicks: 10 }));
    expect(res.status).toBe(200);
    expect(reportPlaybackStopped).toHaveBeenCalled();
    expect(activeTranscodes("jf-1")).toBe(4);
    expect(stopTranscode).toHaveBeenCalledWith("dev", "p3");
  });

  it("une séance que le relais n'a pas ouverte pour ce compte n'arrête rien à la clé d'administration", async () => {
    admitTranscode("jf-2", job("autre"));
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    await POST(req({ itemId: ITEM, playSessionId: "autre", mediaSourceId: ITEM, positionTicks: 10 }));
    expect(stopTranscode).not.toHaveBeenCalled();
    expect(activeTranscodes("jf-2")).toBe(1);
  });

  it("un préchauffage abandonné et arrêté rend sa place", async () => {
    admitTranscode("jf-1", job("ps-1", "dev-1"));
    (await import("@/lib/prewarmSessions")).notePrewarmSession("jf-1", "ps-1", "dev-1");
    const { POST } = await import("@/app/api/jellyfin/playback/stop/route");
    expect((await POST(req({ itemId: ITEM, playSessionId: "ps-1", deviceId: "dev-1", prewarm: true }))).status).toBe(200);
    expect(activeTranscodes("jf-1")).toBe(0);
  });
});

describe("F33, F57 — les lectures d'un lien comptées d'après ce que le serveur sert", () => {
  const device = (jti: string) => ({ role: "share" as const, sh: "lien-1", jti, u: "partage-1" });

  it("un appareil qui ne bat jamais compte quand même, dès qu'il a reçu des octets", async () => {
    const { shareStreamAdmission } = await import("@/lib/share/guard");
    // Trois appareils muets (lecteur vidéo ordinaire, battements bloqués) : servis, ils comptent.
    for (const jti of ["a", "b", "c"]) expect(shareStreamAdmission(device(jti))).toBeNull();
    const refused = shareStreamAdmission(device("d"));
    expect(refused?.status).toBe(429);
    expect(await refused?.json()).toMatchObject({ code: "share-streams", max: 3 });
  });

  it("un appareil déjà servi n'est jamais coupé, même si la limite s'est remplie entre-temps", async () => {
    const { shareStreamAdmission } = await import("@/lib/share/guard");
    const now = 1_000_000;
    expect(shareStreamAdmission(device("a"), now)).toBeNull();
    // Trois autres lisent selon leurs battements.
    for (const jti of ["b", "c", "d"]) beating.add(jti);
    expect(shareStreamAdmission(device("a"), now + 5_000)).toBeNull();
    expect(shareStreamAdmission(device("e"), now + 5_000)?.status).toBe(429);
  });

  it("un appareil muet depuis une minute ne compte plus ; le battement reste compté comme avant", async () => {
    const { shareStreamAdmission, shareStreamRefusal } = await import("@/lib/share/guard");
    const now = 2_000_000;
    for (const jti of ["a", "b", "c"]) shareStreamAdmission(device(jti), now);
    expect(shareStreamRefusal(device("d"), now + 30_000)?.status).toBe(429);
    expect(shareStreamRefusal(device("d"), now + 61_000)).toBeNull();
    beating.add("x");
    beating.add("y");
    beating.add("z");
    expect(shareStreamRefusal(device("d"), now + 61_000)?.status).toBe(429);
  });

  it("un lien révoqué ou passé ne sert plus rien ; un compte du foyer n'est jamais compté", async () => {
    const { shareStreamAdmission } = await import("@/lib/share/guard");
    share = { id: "lien-1", maxStreams: 3, active: false };
    expect(shareStreamAdmission(device("a"))?.status).toBe(403);
    expect(shareStreamAdmission({ role: "user", jti: "z", u: "compte-foyer" })).toBeNull();
  });
});

describe("F30 — le laissez-passer d'un invité compte parmi les lectures de son lien", () => {
  it("le jeton porte le lien et la session ; un jeton qui porte un lien sans session est refusé", async () => {
    const { signCastToken, verifyCastPass } = await import("@/lib/castToken");
    const token = await signCastToken(ITEM, "partage-1", Date.now(), "j-share", "f".repeat(32), "lien-1");
    expect(await verifyCastPass(token, ITEM)).toEqual({ user: "partage-1", jfId: "f".repeat(32), session: "j-share", shareId: "lien-1" });
    const household = await signCastToken(ITEM, "compte-foyer", Date.now(), "j-1", "a".repeat(32));
    expect(await verifyCastPass(household, ITEM)).toMatchObject({ shareId: null, session: "j-1" });
    const orphan = await signCastToken(ITEM, "partage-1", Date.now(), undefined, undefined, "lien-1");
    expect(await verifyCastPass(orphan, ITEM)).toBeNull();
  });
});

describe("F30, F57 — le relais compte un invité sur toute requête d'octets, cookie ou laissez-passer", () => {
  const SHARE_JF = "f".repeat(32);
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        input.includes("/Users/") ? Response.json({ Policy: {} }) : new Response("", { status: 200, headers: { "Content-Type": "video/mp4" } })
      )
    );
  });

  async function stream(path: string[], query: string, cookie: boolean) {
    const { GET } = await import("@/app/api/jellyfin/stream/[itemId]/[...path]/route");
    const url = new URL(`http://app/api/jellyfin/stream/${ITEM}/${path.join("/")}?${query}`);
    return GET(
      { method: "GET", cookies: { get: () => (cookie ? { value: "t" } : undefined) }, headers: { get: () => null }, nextUrl: url, signal: new AbortController().signal } as unknown as NextRequest,
      { params: Promise.resolve({ itemId: ITEM, path }) }
    );
  }

  it("un maître HLS demandé à la main par un quatrième appareil est refusé", async () => {
    beating.add("a");
    beating.add("b");
    beating.add("c");
    session = { u: "partage-1", jfUser: "partage-1", jfId: SHARE_JF, jfToken: "tok", jti: "d", role: "share", sh: "lien-1" };
    const res = await stream(["master.m3u8"], `PlaySessionId=neuve&MediaSourceId=${ITEM}`, true);
    expect(res.status).toBe(429);
  });

  it("l'adresse signée tendue à d'autres compte au nom de la session qui l'a obtenue, et meurt avec le lien", async () => {
    const { signCastToken } = await import("@/lib/castToken");
    const token = encodeURIComponent(await signCastToken(ITEM, "partage-1", Date.now(), "j-guest", SHARE_JF, "lien-1"));
    const query = `static=true&MediaSourceId=${ITEM}&castToken=${token}`;
    expect((await stream(["stream.mkv"], query, false)).status).toBe(200);
    const { shareStreamDevices } = await import("@/lib/share/streamLeases");
    expect(shareStreamDevices("lien-1")).toEqual(["j-guest"]);
    share = { id: "lien-1", maxStreams: 3, active: false };
    expect((await stream(["stream.mkv"], query, false)).status).toBe(403);
  });
});
