import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

const mockJellyseerr = {
  getMovieMedia: vi.fn(),
  getTvMedia: vi.fn(),
  getRequests: vi.fn(),
  getRequestsByUser: vi.fn(),
  getUsers: vi.fn(),
  getMe: vi.fn(),
  approveRequest: vi.fn(),
  declineRequest: vi.fn(),
  createRequest: vi.fn(),
  importFromJellyfin: vi.fn(),
};
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: mockJellyseerr }));
vi.mock("@/lib/jellyseerr-enrich", () => ({ enrichRequests: async (r: unknown[]) => r }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
const mockVerifySessionFull = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...args: unknown[]) => mockVerifySessionFull(...args) }));
vi.mock("@/lib/server-cache", () => ({
  withCache: async (_key: string, _ttl: number, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

function fakeReq(opts: { params?: Record<string, string>; body?: unknown; cookie?: string } = {}): NextRequest {
  return {
    nextUrl: { searchParams: new URLSearchParams(opts.params ?? {}) },
    cookies: { get: (name: string) => (name === "cine_session" && opts.cookie ? { value: opts.cookie } : undefined) },
    json: async () => opts.body ?? null,
  } as unknown as NextRequest;
}

beforeEach(async () => {
  vi.clearAllMocks();
  // La liste des comptes Jellyseerr est gardée en mémoire par le module d'identité.
  (await import("@/lib/jellyseerrIdentity")).resetJellyseerrIdentityCache();
});

describe("GET /api/jellyseerr/media", () => {
  it("returns 400 when tmdbId or type is missing", async () => {
    const { GET } = await import("@/app/api/jellyseerr/media/route");
    const res = await GET(fakeReq({ params: { tmdbId: "42" } }));
    expect(res.status).toBe(400);
  });

  it("returns status 1 (not requested) when Jellyseerr call fails", async () => {
    mockJellyseerr.getMovieMedia.mockRejectedValue(new Error("down"));
    const { GET } = await import("@/app/api/jellyseerr/media/route");
    const res = await GET(fakeReq({ params: { tmdbId: "42", type: "movie" } }));
    expect((await res.json()).status).toBe(1);
  });

  // 24/12/2026 : la fenêtre de demande lisait « aucune saison » et concluait que la série n'en avait pas.
  it("dit qu'elle n'a pas pu lire les saisons, sans quitter le 200", async () => {
    mockJellyseerr.getTvMedia.mockRejectedValue(new Error("down"));
    const { GET } = await import("@/app/api/jellyseerr/media/route");
    const res = await GET(fakeReq({ params: { tmdbId: "7", type: "series" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 1, seasons: [], unavailable: true });
  });

  it("routes to getTvMedia for type=series", async () => {
    mockJellyseerr.getTvMedia.mockResolvedValue({ mediaInfo: { status: 4 } });
    const { GET } = await import("@/app/api/jellyseerr/media/route");
    const res = await GET(fakeReq({ params: { tmdbId: "7", type: "tv" } }));
    // Avec la clé d'API seule, même quand la session porte un cookie Jellyseerr : l'état d'un
    // titre est commun à tous, et un cookie expiré faisait répondre 403 (23/09/2026).
    expect(mockJellyseerr.getTvMedia).toHaveBeenCalledWith(7);
    const body = await res.json();
    expect(body.status).toBe(4);
    expect(body.seasons).toEqual([]);
  });
});

describe("GET /api/jellyseerr/my-requests", () => {
  it("returns all pending requests for an admin with no Jellyfin account", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "admin" });
    mockJellyseerr.getRequests.mockResolvedValue({ results: [{ id: 1 }] });
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    const res = await GET(fakeReq());
    expect(mockJellyseerr.getRequests).toHaveBeenCalledWith("all");
    expect((await res.json()).results).toEqual([{ id: 1 }]);
  });

  it("returns empty results for a non-admin with no Jellyfin account", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user" });
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    const res = await GET(fakeReq());
    expect((await res.json()).results).toEqual([]);
  });

  it("matches the Jellyfin username to a Jellyseerr user (case-insensitive)", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "Victor" });
    mockJellyseerr.getUsers.mockResolvedValue({ results: [{ id: 5, jellyfinUsername: "victor" }] });
    mockJellyseerr.getRequestsByUser.mockResolvedValue({ results: [{ id: 9 }] });
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    const res = await GET(fakeReq());
    expect(mockJellyseerr.getRequestsByUser).toHaveBeenCalledWith(5, undefined);
    expect((await res.json()).results).toEqual([{ id: 9 }]);
  });

  it("returns empty results when no Jellyseerr user matches the Jellyfin username", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "Victor" });
    mockJellyseerr.getUsers.mockResolvedValue({ results: [] });
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    const res = await GET(fakeReq());
    expect((await res.json()).results).toEqual([]);
  });
});

// 24/12/2026 : Jellyseerr arrêté, l'écran disait « aucune demande » et la page Santé restait verte.
describe("GET /api/jellyseerr/my-requests — Jellyseerr en panne", () => {
  beforeEach(() => vi.stubEnv("JELLYSEERR_API_KEY", "k"));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["les demandes", () => {
      mockJellyseerr.getUsers.mockResolvedValue({ results: [{ id: 5, jellyfinUsername: "victor" }] });
      mockJellyseerr.getRequestsByUser.mockRejectedValue(new Error("down"));
    }],
    ["les comptes", () => mockJellyseerr.getUsers.mockRejectedValue(new Error("down"))],
  ])("répond 502 quand il ne rend pas %s", async (_what, breakIt) => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor" });
    breakIt();
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    expect((await GET(fakeReq())).status).toBe(502);
  });

  it("reste une liste vide quand il n'est pas configuré", async () => {
    vi.stubEnv("JELLYSEERR_API_KEY", "");
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor" });
    mockJellyseerr.getUsers.mockRejectedValue(new Error("401"));
    const { GET } = await import("@/app/api/jellyseerr/my-requests/route");
    const res = await GET(fakeReq());
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual([]);
  });
});

// Gestes d'administrateur : la clé d'API, jamais le cookie d'une session qui se prolonge sans lui (24/12/2026).
describe("POST /api/jellyseerr/requests/[id]", () => {
  beforeEach(() => mockVerifySessionFull.mockResolvedValue({ role: "admin", jfUser: "victor", jsCookie: "s%3Aperime" }));

  it("approves on action=approve", async () => {
    mockJellyseerr.approveRequest.mockResolvedValue({ ok: true });
    const { POST } = await import("@/app/api/jellyseerr/requests/[id]/route");
    await POST(fakeReq({ body: { action: "approve" } }), { params: Promise.resolve({ id: "3" }) });
    expect(mockJellyseerr.approveRequest).toHaveBeenCalledWith(3);
  });

  it("declines on action=decline", async () => {
    mockJellyseerr.declineRequest.mockResolvedValue({ ok: true });
    const { POST } = await import("@/app/api/jellyseerr/requests/[id]/route");
    await POST(fakeReq({ body: { action: "decline" } }), { params: Promise.resolve({ id: "3" }) });
    expect(mockJellyseerr.declineRequest).toHaveBeenCalledWith(3);
  });

  it("returns 400 for an unknown action", async () => {
    const { POST } = await import("@/app/api/jellyseerr/requests/[id]/route");
    const res = await POST(fakeReq({ body: { action: "explode" } }), { params: Promise.resolve({ id: "3" }) });
    expect(res.status).toBe(400);
  });

  it("répond 400, pas 500, à un corps illisible (26/09/2026)", async () => {
    const { POST } = await import("@/app/api/jellyseerr/requests/[id]/route");
    const req = { ...fakeReq({}), json: async () => { throw new SyntaxError("bad"); } } as unknown as NextRequest;
    const res = await POST(req, { params: Promise.resolve({ id: "3" }) });
    expect(res.status).toBe(400);
    expect(mockJellyseerr.approveRequest).not.toHaveBeenCalled();
  });
});

describe("GET /api/jellyseerr/requests", () => {
  it("scopes a guest session to only their own Jellyseerr requests", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor" });
    mockJellyseerr.getUsers.mockResolvedValue({ results: [{ id: 5, jellyfinUsername: "victor" }] });
    mockJellyseerr.getRequestsByUser.mockResolvedValue({ results: [{ id: 1 }], pageInfo: { results: 1 } });
    const { GET } = await import("@/app/api/jellyseerr/requests/route");
    const res = await GET(fakeReq());
    expect(mockJellyseerr.getRequestsByUser).toHaveBeenCalledWith(5, undefined);
    expect(mockJellyseerr.getRequests).not.toHaveBeenCalled();
    expect((await res.json()).results).toEqual([{ id: 1 }]);
  });

  it("returns empty results for a guest with no matching Jellyseerr user, without calling getRequests", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor" });
    mockJellyseerr.getUsers.mockResolvedValue({ results: [] });
    const { GET } = await import("@/app/api/jellyseerr/requests/route");
    const res = await GET(fakeReq());
    expect((await res.json()).results).toEqual([]);
    expect(mockJellyseerr.getRequests).not.toHaveBeenCalled();
  });

  it("uses the filter query param for an admin session", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "admin", jfUser: "victor", jsCookie: "s%3Aperime" });
    mockJellyseerr.getRequests.mockResolvedValue({ results: [], pageInfo: { results: 0 } });
    const { GET } = await import("@/app/api/jellyseerr/requests/route");
    await GET(fakeReq({ params: { filter: "approved" } }));
    expect(mockJellyseerr.getRequests).toHaveBeenCalledWith("approved");
  });

  it("lit cent demandes en attente : au-delà de 25, les autres n'étaient nulle part (24/12/2026)", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "admin" });
    mockJellyseerr.getRequests.mockResolvedValue({ results: [], pageInfo: { results: 0 } });
    const { GET } = await import("@/app/api/jellyseerr/requests/route");
    await GET(fakeReq());
    expect(mockJellyseerr.getRequests).toHaveBeenCalledWith("pending", 100);
  });
});

describe("POST /api/jellyseerr/requests", () => {
  it("returns 400 when mediaType or mediaId is missing", async () => {
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    const res = await POST(fakeReq({ body: { mediaType: "movie" } }));
    expect(res.status).toBe(400);
  });

  it("resolves the requester's Jellyseerr user id from their Jellyfin username before creating the request", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor" });
    mockJellyseerr.getUsers.mockResolvedValue({ results: [{ id: 5, jellyfinUsername: "victor" }] });
    mockJellyseerr.createRequest.mockResolvedValue({ id: 1 });
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    await POST(fakeReq({ body: { mediaType: "movie", mediaId: 42 } }));
    expect(mockJellyseerr.createRequest).toHaveBeenCalledWith("movie", 42, 5, undefined, undefined);
  });

  it("creates the request with no user id for a session with no Jellyfin account", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "admin" });
    mockJellyseerr.createRequest.mockResolvedValue({ id: 1 });
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    await POST(fakeReq({ body: { mediaType: "movie", mediaId: 42 } }));
    expect(mockJellyseerr.createRequest).toHaveBeenCalledWith("movie", 42, undefined, undefined, undefined);
  });

  it("prefers the session's own Jellyseerr cookie over resolving a userId", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor", jsCookie: "s%3Asecret" });
    mockJellyseerr.createRequest.mockResolvedValue({ id: 1 });
    mockJellyseerr.getMe.mockResolvedValue({ id: 1 });
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    await POST(fakeReq({ body: { mediaType: "movie", mediaId: 42 } }));
    expect(mockJellyseerr.createRequest).toHaveBeenCalledWith("movie", 42, undefined, "s%3Asecret", undefined);
    expect(mockJellyseerr.getUsers).not.toHaveBeenCalled();
  });

  it("rejects a tv request with no seasons — Jellyseerr's own handler crashes without one", async () => {
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    const res = await POST(fakeReq({ body: { mediaType: "tv", mediaId: 7 } }));
    expect(res.status).toBe(400);
    expect(mockJellyseerr.createRequest).not.toHaveBeenCalled();
  });

  it("passes seasons through for a tv request", async () => {
    mockVerifySessionFull.mockResolvedValue({ role: "user", jfUser: "victor", jsCookie: "s%3Asecret" });
    mockJellyseerr.createRequest.mockResolvedValue({ id: 1 });
    mockJellyseerr.getMe.mockResolvedValue({ id: 1 });
    const { POST } = await import("@/app/api/jellyseerr/requests/route");
    await POST(fakeReq({ body: { mediaType: "tv", mediaId: 7, seasons: [1, 2] } }));
    expect(mockJellyseerr.createRequest).toHaveBeenCalledWith("tv", 7, undefined, "s%3Asecret", [1, 2]);
  });
});
