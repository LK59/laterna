import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Revue de sécurité du 10/12/2026, lot L1 — le relais de flux (`/api/jellyfin/stream/…`) et celui des
 * sous-titres. Chaque bloc rejoue un constat de bout en bout sur la vraie route : F13 (un film lu en
 * mémoire sous un nom de sous-titres), F14 (un faux chemin de sous-titres hors du compte des
 * transcodages), F15 (les aperçus d'un autre titre par `MediaSourceId`), F21 (le type de Jellyfin
 * recopié, `text/html` compris), F24/F75 (la politique Jellyfin du compte ignorée sous la clé
 * d'administration), F29/F112 (`DeviceId` choisi par le client, place comptée par séance seule) et F79
 * (le coupe-circuit de toute la maison ouvert par deux sous-titres lents).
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

describe("F13 — un film entier lu en mémoire sous un nom de liste ou de sous-titres", () => {
  it("refuse `stream.vtt`, `stream.m3u8`, `stream.txt` en lecture du fichier, sans rien demander à Jellyfin", async () => {
    for (const name of ["stream.vtt", "stream.m3u8", "stream.txt", "STREAM.VTT"]) {
      const res = await get(`${name}?static=true&MediaSourceId=${ITEM}`);
      expect(res.status).toBe(400);
    }
    expect(mediaCalls()).toHaveLength(0);
    // Nommé une fois par forme dans `server.log`.
    expect(mockLogError.mock.calls.filter((c) => c[0] === "stream.path-refused").length).toBeGreaterThan(0);
  });

  it("une liste annoncée plus grosse que la borne n'est pas lue : 502", async () => {
    let cancelled = false;
    media = () =>
      new Response(new ReadableStream({ pull: () => {}, cancel: () => void (cancelled = true) }), {
        status: 200,
        headers: { "Content-Type": "application/vnd.apple.mpegurl", "Content-Length": String(17 * 1024 * 1024) },
      });
    const res = await get(`master.m3u8?PlaySessionId=p&MediaSourceId=${ITEM}`);
    expect(res.status).toBe(502);
    expect(cancelled).toBe(true);
  });

  it("une liste sans taille annoncée est coupée au premier octet de trop", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x41);
    let sent = 0;
    media = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            sent += 1;
            controller.enqueue(chunk);
          },
        }),
        { status: 200, headers: { "Content-Type": "application/vnd.apple.mpegurl" } }
      );
    const res = await get(`main.m3u8?PlaySessionId=p&MediaSourceId=${ITEM}`);
    expect(res.status).toBe(502);
    // Arrêté juste après 16 Mio, et non au bout d'un « fichier » sans fin.
    expect(sent).toBeLessThanOrEqual(20);
  });

  it("une vraie liste, elle, passe entière", async () => {
    media = () => new Response("#EXTM3U\nhls1/main/0.mp4?PlaySessionId=p\n", { status: 200, headers: { "Content-Type": "application/vnd.apple.mpegurl" } });
    const res = await get(`main.m3u8?PlaySessionId=p&MediaSourceId=${ITEM}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("#EXTM3U\nhls1/main/0.mp4?PlaySessionId=p\n");
  });
});

describe("F14 — un faux chemin de sous-titres échappait au compte des transcodages", () => {
  it("`hls1/subtitles/0.mp4` n'est pas une forme servie", async () => {
    const res = await get(`hls1/subtitles/0.mp4?PlaySessionId=neuve&MediaSourceId=${ITEM}&VideoCodec=h264`);
    expect(res.status).toBe(400);
    expect(mediaCalls()).toHaveLength(0);
  });

  it("au-delà de cinq transcodages, aucune forme ne fait passer une sixième séance", async () => {
    for (let i = 0; i < 5; i++) expect((await get(`master.m3u8?PlaySessionId=p${i}&MediaSourceId=${ITEM}`)).status).toBe(200);
    for (const path of ["hls1/subtitles/0.mp4", "hls1/main/0.mp4", "main.m3u8", "stream.mp4"]) {
      expect([400, 429]).toContain((await get(`${path}?PlaySessionId=p6&MediaSourceId=${ITEM}`)).status);
    }
    // Les vraies formes de sous-titres et d'aperçus, elles, ne comptent pas.
    expect((await get(`${ITEM}/Subtitles/3/subtitles.m3u8?PlaySessionId=p6`)).status).toBe(200);
    expect((await get(`${ITEM}/Subtitles/3/stream.vtt?PlaySessionId=p6`)).status).toBe(200);
    expect((await get(`Trickplay/320/0.jpg?MediaSourceId=${ITEM}`)).status).toBe(200);
  });
});

describe("F15 — les aperçus d'un autre titre par `MediaSourceId`", () => {
  it("refuse une source qui n'est pas une version du titre de l'adresse, sans rien relayer", async () => {
    const res = await get(`Trickplay/320/0.jpg?MediaSourceId=${OTHER}&static=true`);
    expect(res.status).toBe(403);
    expect(mediaCalls()).toHaveLength(0);
  });

  it("refuse aussi une source étrangère dans un chemin de sous-titres", async () => {
    const res = await get(`${OTHER}/Subtitles/3/stream.vtt`);
    expect(res.status).toBe(403);
    expect(mediaCalls()).toHaveLength(0);
  });

  it("laisse passer le titre lui-même sans rien demander, et une vraie seconde version après vérification", async () => {
    expect((await get(`Trickplay/320/0.jpg?MediaSourceId=${ITEM}`)).status).toBe(200);
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes("/Items?Ids="))).toBe(false);
    sources = [ITEM, OTHER];
    expect((await get(`stream.mkv?static=true&MediaSourceId=${OTHER}`)).status).toBe(200);
  });
});

describe("F21 — le type de Jellyfin recopié tel quel", () => {
  it("`stream.html`, `stream.svg` et les pièces jointes ne sont pas des formes servies", async () => {
    for (const path of ["stream.html?static=true", "stream.svg?static=true", `${ITEM}/Attachments/0?static=true`]) {
      expect((await get(path)).status).toBe(400);
    }
    expect(mediaCalls()).toHaveLength(0);
  });

  it("un type actif venu de Jellyfin repart neutralisé ; les types des médias passent", async () => {
    const cases: Array<[string, string, string]> = [
      ["Trickplay/320/0.jpg", "image/svg+xml", "text/plain; charset=utf-8"],
      ["stream.mkv?static=true", "application/x-shockwave-flash", "application/octet-stream"],
      ["stream.mkv?static=true", "video/x-matroska", "video/x-matroska"],
      ["Trickplay/320/0.jpg", "image/jpeg", "image/jpeg"],
      [`hls1/main/0.mp4?PlaySessionId=p&MediaSourceId=${ITEM}`, "video/mp4", "video/mp4"],
      [`master.m3u8?PlaySessionId=p&MediaSourceId=${ITEM}`, "application/x-mpegURL", "application/x-mpegURL"],
      [`master.m3u8?PlaySessionId=p&MediaSourceId=${ITEM}`, "text/html", "application/vnd.apple.mpegurl"],
      [`${ITEM}/Subtitles/3/stream.vtt`, "text/vtt; charset=utf-8", "text/vtt; charset=utf-8"],
      [`${ITEM}/Subtitles/3/stream.vtt`, "text/html", "text/vtt"],
    ];
    for (const [path, upstreamType, expected] of cases) {
      media = () => new Response("<script>x</script>", { status: 200, headers: { "Content-Type": upstreamType } });
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type"), `${path} servi en ${upstreamType}`).toBe(expected);
    }
    // Le fichier rendu en `text/html` n'est plus servi neutralisé mais pas servi du tout (revue adverse R1
    // du 11/12/2026, §3) : le fichier d'un titre n'est jamais du texte — voir `securite-revue-r1-relais`.
    media = () => new Response("<script>x</script>", { status: 200, headers: { "Content-Type": "text/html" } });
    const file = await get("stream.mkv?static=true");
    expect(file.status).toBe(502);
    expect(file.headers.get("Content-Type") ?? "").not.toContain("html");
  });
});

describe("F24, F75 — la politique Jellyfin du compte", () => {
  const masterUrl = `master.m3u8?PlaySessionId=p&DeviceId=d&MediaSourceId=${ITEM}&VideoCodec=h264,hevc&AudioCodec=aac&VideoBitrate=40000000`;

  it("un compte privé de transcodage vidéo et audio n'obtient qu'une copie", async () => {
    policy = { EnableVideoPlaybackTranscoding: false, EnableAudioPlaybackTranscoding: false };
    expect((await get(masterUrl)).status).toBe(200);
    const target = String(mediaCalls()[0][0]);
    expect(target).toContain("VideoCodec=copy");
    expect(target).toContain("AudioCodec=copy");
    expect(target).not.toContain("hevc");
    expect(target).toContain("VideoBitrate=40000000");
  });

  it("privé du seul son : l'image garde les codecs demandés", async () => {
    policy = { EnableAudioPlaybackTranscoding: false };
    await get(masterUrl);
    const target = String(mediaCalls()[0][0]);
    expect(target).toContain("VideoCodec=h264,hevc");
    expect(target).toContain("AudioCodec=copy");
  });

  it("un compte ordinaire : la chaîne part telle quelle, octet pour octet", async () => {
    await get(masterUrl);
    expect(String(mediaCalls()[0][0])).toBe(`http://jf.test/videos/${ITEM}/${masterUrl}`);
  });

  it("la lecture du fichier n'est jamais réécrite (ce n'est pas un transcodage)", async () => {
    policy = { EnableVideoPlaybackTranscoding: false };
    await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`);
    expect(String(mediaCalls()[0][0])).toBe(`http://jf.test/videos/${ITEM}/stream.mkv?static=true&MediaSourceId=${ITEM}`);
  });

  it("un compte privé de lecture ne reçoit rien, fichier ni liste", async () => {
    policy = { EnableMediaPlayback: false };
    for (const path of [`stream.mkv?static=true&MediaSourceId=${ITEM}`, masterUrl]) {
      const res = await get(path);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "playback-not-allowed" });
    }
    expect(mediaCalls()).toHaveLength(0);
  });

  it("Jellyfin muet sur la politique : la lecture continue, comme avant (défaut de Jellyfin)", async () => {
    mockFetch.mockImplementationOnce(async () => {
      throw new TypeError("fetch failed");
    });
    expect((await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`)).status).toBe(200);
  });
});

describe("F29, F112 — l'appareil et la séance d'un transcodage", () => {
  it("un transcodage sans séance est refusé : Jellyfin couperait tous ceux de l'appareil nommé", async () => {
    const res = await get(`hls1/main/-1.mp4?DeviceId=cine-offline&runtimeTicks=0&actualSegmentLengthTicks=0&SegmentContainer=mp4&VideoCodec=h264&AudioCodec=aac`);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "play-session-required" });
    expect(mediaCalls()).toHaveLength(0);
  });

  it("une séance ne couvre qu'un ffmpeg : changer d'appareil ou de titre prend une autre place", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await get(`master.m3u8?PlaySessionId=unique&DeviceId=d${i}&MediaSourceId=${ITEM}`)).status).toBe(200);
    }
    expect((await get(`master.m3u8?PlaySessionId=unique&DeviceId=d5&MediaSourceId=${ITEM}`)).status).toBe(429);
    // La même lecture continue : maître, variante, segments sous la même place.
    expect((await get(`main.m3u8?PlaySessionId=unique&DeviceId=d2&MediaSourceId=${ITEM}`)).status).toBe(200);
    expect((await get(`hls1/main/7.mp4?PlaySessionId=unique&DeviceId=d2&MediaSourceId=${ITEM}`)).status).toBe(200);
  });
});

describe("F79 — deux sous-titres lents n'ouvrent plus le coupe-circuit de toute la maison", () => {
  const timeout = () => Object.assign(new DOMException("délai", "TimeoutError"));

  async function subtitle() {
    const { GET } = await import("@/app/api/jellyfin/stream/subtitle/[itemId]/route");
    const url = new URL(`http://app/api/jellyfin/stream/subtitle/${ITEM}?mediaSourceId=${ITEM}&index=3`);
    return GET(
      { method: "GET", cookies: { get: () => ({ value: "t" }) }, nextUrl: url, headers: new Headers(), signal: new AbortController().signal } as unknown as NextRequest,
      { params: Promise.resolve({ itemId: ITEM }) }
    );
  }

  it("relais de sous-titres : deux délais dépassés, le disjoncteur reste fermé", async () => {
    const { jellyfinIsDown } = await import("@/lib/jellyfinBreaker");
    mockFetch.mockImplementation(async () => {
      throw timeout();
    });
    expect((await subtitle()).status).toBe(502);
    expect((await subtitle()).status).toBe(502);
    expect(jellyfinIsDown()).toBe(false);
  });

  it("relais de flux : de même ; un échec certain (connexion refusée), lui, ouvre toujours", async () => {
    const { jellyfinIsDown } = await import("@/lib/jellyfinBreaker");
    mockFetch.mockImplementation(async (input: string) => {
      if (input.startsWith("http://jf.test/Users/")) return Response.json({ Policy: {} });
      throw timeout();
    });
    await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`);
    await get(`stream.mkv?static=true&MediaSourceId=${ITEM}`);
    expect(jellyfinIsDown()).toBe(false);
    mockFetch.mockImplementation(async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    });
    await subtitle();
    expect(jellyfinIsDown()).toBe(true);
  });

  it("un sous-titre trop gros n'est pas lu en mémoire", async () => {
    mockFetch.mockImplementation(async () =>
      new Response(new ReadableStream({ pull: () => {} }), { status: 200, headers: { "Content-Length": String(64 * 1024 * 1024) } })
    );
    expect((await subtitle()).status).toBe(502);
  });
});
