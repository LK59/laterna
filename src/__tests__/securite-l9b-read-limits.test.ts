import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * P3 (remédiation de l'audit, 11/12/2026) : une limite par compte sur `/api/player/title` et sur
 * `/_next/image`, assez haute pour qu'aucun usage relevé ne la touche (`readLimits.ts`).
 */

vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => false,
  refreshSessionToken: async () => "renouvelé",
}));
vi.mock("@/lib/db", () => ({ sessionDb: { touch: vi.fn() }, watchlistDb: {} }));
const mockVerify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => mockVerify(...a) }));

const VICTOR = { u: "victor", role: "user", jfId: "aaaabbbbccccddddeeeeffff00001111", jti: "j1" };
const NADIA = { u: "nadia", role: "user", jfId: "1111bbbbccccddddeeeeffff0000aaaa", jti: "j2" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
  process.env.CINE_PEER_HEADER = "1";
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.CINE_PEER_HEADER;
  vi.clearAllMocks();
});

function imageReq(n: number): NextRequest {
  const url = new URL(`https://cine.example/_next/image?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw185%2F${n}.jpg&w=256&q=75`);
  return {
    nextUrl: url,
    url: url.toString(),
    method: "GET",
    headers: new Headers({ "x-cine-peer": "172.20.0.9" }),
    cookies: { get: () => ({ value: "jeton" }) },
  } as unknown as NextRequest;
}

describe("P3 — /_next/image : 1 500 images par minute et par compte", () => {
  it("une grille ordinaire passe ; au-delà du plafond, 429 pour ce compte seul, puis la minute suivante passe", async () => {
    const { READ_LIMITS } = await import("@/lib/readLimits");
    const { proxy } = await import("@/proxy");
    mockVerify.mockResolvedValue(VICTOR);
    const max = READ_LIMITS.imageOptimizer.max;
    expect(max).toBeGreaterThanOrEqual(4 * 307); // le pire relevé, une minute, un appareil
    for (let i = 0; i < max; i += 1) expect((await proxy(imageReq(i))).status, `image ${i}`).toBe(200);
    const refused = await proxy(imageReq(max));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    mockVerify.mockResolvedValue(NADIA);
    expect((await proxy(imageReq(0))).status).toBe(200);
    mockVerify.mockResolvedValue(VICTOR);
    vi.advanceTimersByTime(READ_LIMITS.imageOptimizer.windowMs + 1);
    expect((await proxy(imageReq(0))).status).toBe(200);
  });

  it("sans session : toujours 401, jamais compté", async () => {
    const { proxy } = await import("@/proxy");
    mockVerify.mockResolvedValue(null);
    expect((await proxy(imageReq(1))).status).toBe(401);
  });
});

describe("P3 — /api/player/title : 120 fiches par minute et par compte", () => {
  async function call(n: number) {
    const { GET } = await import("@/app/api/player/title/[type]/[tmdbId]/route");
    // Un type invalide : la route répond 400 sans appeler TMDB — la limite passe avant la validation.
    const req = new NextRequest(`https://cine.example/api/player/title/x/${n}`, { headers: { cookie: "cine_session=jeton" } });
    return GET(req, { params: Promise.resolve({ type: "x", tmdbId: String(n) }) });
  }

  it("au-delà du plafond : 429, un autre compte passe, la minute suivante aussi", async () => {
    const { READ_LIMITS } = await import("@/lib/readLimits");
    const max = READ_LIMITS.playerTitle.max;
    expect(max).toBeGreaterThanOrEqual(9 * 13); // le pire relevé en une minute
    mockVerify.mockResolvedValue(VICTOR);
    for (let i = 0; i < max; i += 1) expect((await call(i)).status).toBe(400);
    const refused = await call(max);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    mockVerify.mockResolvedValue(NADIA);
    expect((await call(1)).status).toBe(400);
    mockVerify.mockResolvedValue(VICTOR);
    vi.advanceTimersByTime(READ_LIMITS.playerTitle.windowMs + 1);
    expect((await call(1)).status).toBe(400);
  });

  it("le compte local et un compte Jellyfin homonyme ne partagent pas leur compteur", async () => {
    const { readLimitKey } = await import("@/lib/readLimits");
    expect(readLimitKey({ u: "victor" })).not.toBe(readLimitKey({ u: "victor", jfId: "victor" }));
  });
});
