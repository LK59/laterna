import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Une série cachée au compte que Sonarr tient sans TMDB (audit de sécurité du 10/12/2026, F53/F54).
 *
 * Le contrôle des tags bloqués ne courait que si Sonarr connaissait le TMDB de la série : sans lui, la
 * fiche (synopsis, distribution, affiches) et la grille des épisodes manquants partaient à qui
 * énumérait les identifiants Sonarr, qui se suivent. Les deux routes demandent désormais aussi la
 * fiche (`fiche:series:<id Sonarr>`), que `hiddenTmdbKeysFor` tient pour tout titre caché.
 */
const s = vi.hoisted(() => ({
  hidden: new Set<string>(["fiche:series:5"]),
  session: { u: "lea", role: "user", jfId: "jf-lea", jti: "j" } as Record<string, unknown> | null,
}));
vi.mock("@/lib/blockedTags", () => ({
  hiddenTmdbKeysFor: async () => s.hidden,
  ficheKey: (type: string, id: number) => `fiche:${type}:${id}`,
}));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => s.session }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/jellyfinOnlyInfo", () => ({ jellyfinOnlyInfo: async () => null }));
vi.mock("@/lib/clients/bazarr", () => ({ bazarr: { getEpisodesDetails: vi.fn(async () => []) } }));
vi.mock("@/lib/clients/omdb", () => ({ omdb: { isEnabled: () => false, getRating: vi.fn() } }));
const tmdb = vi.hoisted(() => ({
  isEnabled: () => true,
  findTvByTvdbId: async () => ({ tv_results: [{ id: 100 }] }),
  getTv: async () => ({ overview: "Un synopsis caché", genres: [], credits: { cast: [] } }),
  getTvVideos: async () => ({ results: [] }),
}));
vi.mock("@/lib/clients/tmdb", async (importOriginal) => ({
  pickTrailer: (await importOriginal<typeof import("@/lib/clients/tmdb")>()).pickTrailer,
  createTmdbClient: () => tmdb,
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
}));
vi.mock("@/lib/title-logo", () => ({ getTitleLogoFor: async () => null }));
vi.mock("@/lib/i18n", () => ({ getTmdbLocale: () => "fr-FR", localeOf: () => "fr" }));
vi.mock("@/lib/server-cache", () => ({
  // Deux séries que Sonarr tient sans TMDB ; la 5 est cachée au compte.
  cachedSeries: async () => [
    { id: 5, tvdbId: 55, tmdbId: 0, imdbId: null },
    { id: 6, tvdbId: 66, tmdbId: null, imdbId: null },
  ],
  withCache: async (_k: string, _t: number, fn: () => unknown) => fn(),
  withPersistentCache: async (_k: string, _t: number, fn: () => unknown) => fn(),
  TTL: { VERY_SHORT: 5_000, SHORT: 15_000 },
}));
vi.mock("@/lib/clients/sonarr", () => ({
  sonarr: { getEpisodes: async () => [{ id: 1, seasonNumber: 1, episodeNumber: 1, title: "Un épisode caché", hasFile: false, airDate: "2020-01-01" }] },
}));
vi.mock("@/lib/downloadProgress", () => ({ sonarrQueue: async () => [], queueProgress: () => null }));

import { GET as INFO } from "@/app/api/sonarr/series/[id]/info/route";
import { GET as MISSING } from "@/app/api/player/series/[sonarrId]/missing/route";

const req = { cookies: { get: () => ({ value: "t" }) } } as unknown as NextRequest;

beforeEach(() => {
  s.hidden = new Set(["fiche:series:5"]);
  s.session = { u: "lea", role: "user", jfId: "jf-lea", jti: "j" };
});

describe("une série cachée sans TMDB chez Sonarr", () => {
  it("sa fiche : 404, rien de son synopsis", async () => {
    const res = await INFO(req, { params: Promise.resolve({ id: "5" }) });
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain("synopsis");
  });

  it("ses épisodes manquants : 404", async () => {
    const res = await MISSING(req, { params: Promise.resolve({ sonarrId: "5" }) });
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain("Un épisode caché");
  });

  it("une autre série sans TMDB, visible : servie comme avant", async () => {
    const info = await INFO(req, { params: Promise.resolve({ id: "6" }) });
    expect(info.status, JSON.stringify(await info.clone().json())).toBe(200);
    const missing = await MISSING(req, { params: Promise.resolve({ sonarrId: "6" }) });
    expect(missing.status).toBe(200);
    expect((await missing.json()).seasons[0].episodes[0].title).toBe("Un épisode caché");
  });
});
