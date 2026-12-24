import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const mockRadarr = {
  getCalendar: vi.fn(),
  getQualityProfiles: vi.fn(),
  getRootFolders: vi.fn(),
  getQueue: vi.fn(),
  grabRelease: vi.fn(),
  getMovie: vi.fn(),
  updateMovie: vi.fn(),
};
vi.mock("@/lib/clients/radarr", () => ({ radarr: mockRadarr }));
const mockCachedMovies = vi.fn();
const mockInvalidateLibrary = vi.fn();
vi.mock("@/lib/server-cache", () => ({
  cachedMovies: (...args: unknown[]) => mockCachedMovies(...args),
  invalidateLibrary: () => mockInvalidateLibrary(),
}));
vi.mock("@/lib/images", () => ({ posterUrl: () => "poster.jpg" }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

function fakeReq(params: Record<string, string> = {}, body?: unknown): NextRequest {
  return {
    nextUrl: { searchParams: new URLSearchParams(params) },
    json: async () => body ?? null,
  } as unknown as NextRequest;
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/radarr/calendar", () => {
  it("forwards start/end query params to radarr.getCalendar", async () => {
    mockRadarr.getCalendar.mockResolvedValue([]);
    const { GET } = await import("@/app/api/radarr/calendar/route");
    await GET(fakeReq({ start: "2024-01-01", end: "2024-02-01" }));
    expect(mockRadarr.getCalendar).toHaveBeenCalledWith("2024-01-01", "2024-02-01");
  });
});

describe("GET /api/radarr/meta", () => {
  it("returns quality profiles and root folders together", async () => {
    mockRadarr.getQualityProfiles.mockResolvedValue([{ id: 1, name: "HD" }]);
    mockRadarr.getRootFolders.mockResolvedValue([{ path: "/movies" }]);
    const { GET } = await import("@/app/api/radarr/meta/route");
    const res = await GET();
    const body = await res.json();
    expect(body).toEqual({ qualityProfiles: [{ id: 1, name: "HD" }], defaultQualityProfileId: 1, rootFolders: [{ path: "/movies" }] });
  });

  it("returns 502 when Radarr is unreachable", async () => {
    mockRadarr.getQualityProfiles.mockRejectedValue(new Error("down"));
    mockRadarr.getRootFolders.mockResolvedValue([]);
    const { GET } = await import("@/app/api/radarr/meta/route");
    const res = await GET();
    expect(res.status).toBe(502);
  });
});

describe("GET /api/radarr/queue", () => {
  it("returns radarr.getQueue()'s result as-is", async () => {
    mockRadarr.getQueue.mockResolvedValue({ records: [{ id: 1 }] });
    const { GET } = await import("@/app/api/radarr/queue/route");
    const res = await GET();
    const body = await res.json();
    expect(body).toEqual({ records: [{ id: 1 }] });
  });
});

describe("POST /api/radarr/releases", () => {
  it("returns 400 when guid or indexerId is missing", async () => {
    const { POST } = await import("@/app/api/radarr/releases/route");
    const res = await POST(fakeReq({}, { guid: "abc" }));
    expect(res.status).toBe(400);
  });

  it("grabs the release when both fields are present", async () => {
    mockRadarr.grabRelease.mockResolvedValue({ ok: true });
    const { POST } = await import("@/app/api/radarr/releases/route");
    const res = await POST(fakeReq({}, { guid: "abc", indexerId: 3 }));
    expect(res.status).toBe(200);
    expect(mockRadarr.grabRelease).toHaveBeenCalledWith("abc", 3);
  });

  // Le film repassait bien « suivi » dans Radarr, mais la liste gardée l'affichait encore non suivi.
  it("vide la liste gardée quand la release choisie remet le film en suivi", async () => {
    mockRadarr.grabRelease.mockResolvedValue({ ok: true });
    mockRadarr.getMovie.mockResolvedValue({ id: 7, monitored: false });
    mockRadarr.updateMovie.mockResolvedValue({ id: 7, monitored: true });
    const { POST } = await import("@/app/api/radarr/releases/route");
    const res = await POST(fakeReq({}, { guid: "abc", indexerId: 3, mediaId: 7 }));
    expect(res.status).toBe(200);
    expect(mockRadarr.updateMovie).toHaveBeenCalledWith(7, { id: 7, monitored: true });
    expect(mockInvalidateLibrary).toHaveBeenCalledTimes(1);
  });

  it("n'y touche pas quand rien n'a été écrit, et la prise reste réussie", async () => {
    mockRadarr.grabRelease.mockResolvedValue({ ok: true });
    mockRadarr.getMovie.mockResolvedValue({ id: 7, monitored: false });
    mockRadarr.updateMovie.mockRejectedValue(new Error("down"));
    const { POST } = await import("@/app/api/radarr/releases/route");
    expect((await POST(fakeReq({}, { guid: "abc", indexerId: 3, mediaId: 7 }))).status).toBe(200);
    mockRadarr.getMovie.mockResolvedValue({ id: 7, monitored: true });
    expect((await POST(fakeReq({}, { guid: "abc", indexerId: 3, mediaId: 7 }))).status).toBe(200);
    expect(mockInvalidateLibrary).not.toHaveBeenCalled();
  });
});
