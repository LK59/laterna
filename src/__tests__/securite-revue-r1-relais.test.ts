import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Revue adverse R1 du 11/12/2026 — ce que le lot L1 laissait passer sur le relais de flux, rejoué sur la
 * vraie route avec les doubles de `securite-l1-relais-flux.test.ts` : §1 (une séance blanche rouvrait
 * F29), §2 (un ffmpeg par conteneur progressif sous une seule place, F112), §3 (le film servi en
 * `text/vtt` par `stream?Container=vtt`, lu en mémoire, F13), §5 (une lecture coupée par le
 * coupe-circuit sur un titre à plusieurs versions). Chaque bloc porte aussi ce qui doit continuer de
 * passer.
 */

vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: async () => null }));
const mockVerifySessionFull = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...args: unknown[]) => mockVerifySessionFull(...args) }));
vi.mock("@/lib/config", () => ({
  config: {
    player: { enabled: true },
    jellyfin: { url: "http://jf.test", apiKey: "key" },
    app: { sessionSecret: "secret-de-test-assez-long-pour-signer" },
  },
}));
const mockLogError = vi.fn();
vi.mock("@/lib/logger", () => ({ logError: (...args: unknown[]) => mockLogError(...args) }));

const ITEM = "b".repeat(32);
const OTHER = "c".repeat(32);
const ACCOUNT = "e".repeat(32);

/** Les réponses de Jellyfin, par adresse : les médias d'un côté, la politique et les sources de l'autre. */
let policy: Record<string, boolean> = {};
let sources: string[] = [ITEM];
let media: () => Response = () => new Response("", { status: 200, headers: { "Content-Type": "video/mp4" } });
const mockFetch = vi.fn(async (input: string, _init?: RequestInit) => {
  if (input.startsWith(`http://jf.test/Users/`)) return Response.json({ Policy: policy });
  if (input.startsWith(`http://jf.test/Items?Ids=`)) return Response.json({ Items: [{ Id: ITEM, MediaSources: sources.map((Id) => ({ Id })) }] });
  return media();
});
const mediaCalls = () => mockFetch.mock.calls.filter(([url]) => String(url).startsWith("http://jf.test/videos/"));

function req(path: string, cookie = true): NextRequest {
  const parsed = new URL(`http://app/api/jellyfin/stream/${ITEM}/${path}`);
  return {
    method: "GET",
    cookies: { get: (name: string) => (cookie && name === "cine_session" ? { value: "t" } : undefined) },
    headers: { get: () => null },
    nextUrl: parsed,
    signal: new AbortController().signal,
  } as unknown as NextRequest;
}

async function get(pathAndQuery: string) {
  const { GET } = await import("@/app/api/jellyfin/stream/[itemId]/[...path]/route");
  const path = pathAndQuery.split("?")[0].split("/");
  return GET(req(pathAndQuery), { params: Promise.resolve({ itemId: ITEM, path }) });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  policy = {};
  sources = [ITEM];
  media = () => new Response("", { status: 200, headers: { "Content-Type": "video/mp4" } });
  mockVerifySessionFull.mockResolvedValue({ jfId: ACCOUNT, role: "user", u: "compte-b", jti: "j-b" });
  (await import("@/lib/transcodeBudget")).resetTranscodeBudget();
  (await import("@/lib/transcodePolicy")).forgetTranscodePolicy();
  (await import("@/lib/streamMediaSource")).forgetStreamMediaSources();
  (await import("@/lib/streamQuery")).resetRefusedStreamPathLog();
  (await import("@/lib/jellyfinBreaker")).resetJellyfinBreaker();
});

describe("R1 §1 — une séance blanche n'est pas une séance (F29 rouvert)", () => {
  const segment = (session: string) =>
    `hls1/main/-1.mp4?PlaySessionId=${session}&DeviceId=cine-offline&MediaSourceId=${ITEM}&runtimeTicks=0&actualSegmentLengthTicks=0`;

  it("blanche, tabulation, `+`, vide : 400, rien ne part chez Jellyfin", async () => {
    for (const session of ["%20", "%20%20", "%09", "+", "", "%0A"]) {
      const res = await get(segment(session));
      expect(res.status, JSON.stringify(session)).toBe(400);
      expect(await res.json()).toMatchObject({ code: "play-session-required" });
    }
    expect(mediaCalls()).toHaveLength(0);
  });

  it("une séance entourée d'espaces est refusée : elle partirait telle quelle, un autre ffmpeg sous la même place", async () => {
    for (const session of ["p1%20", "%20p1", "p%201", "p1%00"]) expect((await get(segment(session))).status, session).toBe(400);
    expect(mediaCalls()).toHaveLength(0);
  });

  it("une vraie séance (32 hexadécimaux, comme Jellyfin l'écrit) passe, octet pour octet", async () => {
    const session = "0123456789abcdef0123456789abcdef";
    expect((await get(segment(session))).status).toBe(200);
    expect(String(mediaCalls()[0][0])).toContain(`PlaySessionId=${session}&DeviceId=cine-offline`);
  });
});

describe("R1 §2 — plus de flux progressif : une place, un ffmpeg (F112)", () => {
  it("`stream.<conteneur>` sans `static=true` est refusé, quel que soit le conteneur, sans rien demander", async () => {
    for (const c of ["mp4", "mkv", "webm", "ts", "avi", "mov", "flv", "mpegts", "m4v", "ogv"]) {
      expect((await get(`stream.${c}?PlaySessionId=p1&DeviceId=d1&MediaSourceId=${ITEM}&VideoCodec=h264`)).status, c).toBe(400);
      expect((await get(`stream.${c}?static=false&PlaySessionId=p1&MediaSourceId=${ITEM}`)).status, c).toBe(400);
    }
    expect(mediaCalls()).toHaveLength(0);
    const { activeTranscodes } = await import("@/lib/transcodeBudget");
    expect(activeTranscodes(ACCOUNT)).toBe(0);
    // Nommé une fois dans `server.log`, distinct de la forme servie.
    expect(mockLogError.mock.calls.some((c) => c[0] === "stream.path-refused" && String(c[1]).includes("(progressif)"))).toBe(true);
  });

  it("`stream` sans extension n'est plus une forme servie, `static` ou non", async () => {
    for (const path of [`stream?PlaySessionId=p1&Container=a1`, `stream?static=true&MediaSourceId=${ITEM}`, "STREAM?static=true"]) {
      expect((await get(path)).status, path).toBe(400);
    }
    expect(mediaCalls()).toHaveLength(0);
  });

  it("la lecture directe telle que l'application l'émet passe toujours : `stream.<conteneur>?static=true`", async () => {
    for (const c of ["mkv", "mp4", "mov", "avi", "ts", "webm"]) {
      expect((await get(`stream.${c}?static=true&mediaSourceId=${ITEM}`)).status, c).toBe(200);
    }
    // `Static=True` : la casse que Jellyfin accepte aussi.
    expect((await get(`stream.mkv?Static=True&mediaSourceId=${ITEM}`)).status).toBe(200);
    expect(mediaCalls()).toHaveLength(7);
  });
});

describe("R1 §3 — le film servi sous un type textuel n'est plus lu (F13)", () => {
  it("`Container` n'est plus relayé : il ne choisit plus le type d'un fichier", async () => {
    await get(`stream.mkv?static=true&Container=vtt&MediaSourceId=${ITEM}`);
    expect(String(mediaCalls()[0][0])).toBe(`http://jf.test/videos/${ITEM}/stream.mkv?static=true&MediaSourceId=${ITEM}`);
  });

  it("un fichier que Jellyfin rendrait en texte : 502, abandonné sans rien lire", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x41);
    let pulled = 0;
    let cancelled = false;
    media = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1;
            controller.enqueue(chunk);
          },
          cancel: () => void (cancelled = true),
        }),
        { status: 200, headers: { "Content-Type": "text/vtt" } }
      );
    const res = await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`);
    expect(res.status).toBe(502);
    expect(cancelled).toBe(true);
    // Le flux d'un `Response` peut tirer un bloc d'avance ; jamais les 16 Mio d'avant.
    expect(pulled).toBeLessThanOrEqual(2);
  });

  it("les types des médias, eux, passent sans être lus", async () => {
    for (const type of ["video/x-matroska", "video/mp4", "video/mp2t", "audio/mp4", "application/octet-stream"]) {
      media = () => new Response("octets", { status: 200, headers: { "Content-Type": type } });
      const res = await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`);
      expect(res.status, type).toBe(200);
      expect(res.headers.get("Content-Type")).toBe(type);
    }
  });
});

describe("R1 §5 — la source d'un titre à plusieurs versions, Jellyfin muet", () => {
  it("la dernière liste connue sert, même périmée ; jamais connue : refusée", async () => {
    const { mediaSourceBelongs } = await import("@/lib/streamMediaSource");
    sources = [ITEM, OTHER];
    const t0 = 1_000_000;
    expect(await mediaSourceBelongs(ITEM, OTHER, t0)).toBe(true);
    mockFetch.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    // Onze minutes plus tard (au-delà des dix du cache), Jellyfin ne répond plus.
    expect(await mediaSourceBelongs(ITEM, OTHER, t0 + 11 * 60_000)).toBe(true);
    // Une source étrangère au titre reste refusée, périmée ou non.
    expect(await mediaSourceBelongs(ITEM, "d".repeat(32), t0 + 11 * 60_000)).toBe(false);
    // Un titre jamais lu : rien à servir de périmé.
    expect(await mediaSourceBelongs("f".repeat(32), OTHER, t0 + 11 * 60_000)).toBe(false);
  });
});
