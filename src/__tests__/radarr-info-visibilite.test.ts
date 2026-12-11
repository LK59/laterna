import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Un film caché au compte que Radarr tient sans TMDB (remédiation de l'audit du 10/12/2026, jumeau de
 * F53 côté films). Le contrôle ne courait que si Radarr connaissait le TMDB : sans lui, la fiche
 * répondait 200 avec l'identifiant IMDb du film à qui énumérait les identifiants Radarr, qui se suivent.
 * La route demande désormais aussi la fiche (`fiche:movie:<id Radarr>`), comme sa jumelle des séries.
 */
const s = vi.hoisted(() => ({
  hidden: new Set<string>(["fiche:movie:5"]),
  session: { u: "lea", role: "user", jfId: "jf-lea", jti: "j" } as Record<string, unknown> | null,
}));
vi.mock("@/lib/blockedTags", () => ({
  hiddenTmdbKeysFor: async () => s.hidden,
  ficheKey: (type: string, id: number) => `fiche:${type}:${id}`,
}));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => s.session }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/jellyfinOnlyInfo", () => ({ jellyfinOnlyInfo: async () => null }));
vi.mock("@/lib/clients/bazarr", () => ({ bazarr: { getMovieDetails: vi.fn(async () => null) } }));
vi.mock("@/lib/clients/omdb", () => ({ omdb: { isEnabled: () => false, getRating: vi.fn() } }));
vi.mock("@/lib/clients/tmdb", async (importOriginal) => ({
  pickTrailer: (await importOriginal<typeof import("@/lib/clients/tmdb")>()).pickTrailer,
  createTmdbClient: () => ({ isEnabled: () => true }),
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
}));
vi.mock("@/lib/title-logo", () => ({ getTitleLogoFor: async () => null }));
vi.mock("@/lib/i18n", () => ({ getTmdbLocale: () => "fr-FR", localeOf: () => "fr" }));
vi.mock("@/lib/server-cache", () => ({
  // Deux films que Radarr tient sans TMDB ; le 5 est caché au compte.
  cachedMovies: async () => [
    { id: 5, tmdbId: 0, imdbId: "tt0000005" },
    { id: 6, tmdbId: null, imdbId: "tt0000006" },
  ],
  withCache: async (_k: string, _t: number, fn: () => unknown) => fn(),
  withPersistentCache: async (_k: string, _t: number, fn: () => unknown) => fn(),
  TTL: { VERY_SHORT: 5_000, SHORT: 15_000 },
}));
vi.mock("@/lib/downloadProgress", () => ({ radarrQueue: async () => ({ records: [] }), sonarrQueue: async () => [], queueProgress: () => null }));

import { GET } from "@/app/api/radarr/movies/[id]/info/route";

const req = { cookies: { get: () => ({ value: "t" }) } } as unknown as NextRequest;

beforeEach(() => {
  s.hidden = new Set(["fiche:movie:5"]);
  s.session = { u: "lea", role: "user", jfId: "jf-lea", jti: "j" };
});

describe("un film caché sans TMDB chez Radarr", () => {
  it("sa fiche : 404, rien de son identifiant IMDb", async () => {
    const res = await GET(req, { params: Promise.resolve({ id: "5" }) });
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain("tt0000005");
  });

  it("un autre film sans TMDB, visible : servi comme avant", async () => {
    const res = await GET(req, { params: Promise.resolve({ id: "6" }) });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect((await res.json()).imdbId).toBe("tt0000006");
  });

  it("l'administrateur voit tout", async () => {
    s.session = { u: "admin", role: "admin", jti: "j" };
    const res = await GET(req, { params: Promise.resolve({ id: "5" }) });
    expect(res.status).toBe(200);
  });
});
