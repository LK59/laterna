import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * L'état Jellyseerr d'un titre que la vue du compte lui cache (audit de sécurité du 10/12/2026, F1/F82).
 *
 * La route répondait, avec la clé d'API, « disponible » ou « en cours » pour n'importe quel TMDB : un
 * compte aux tags bloqués listait ainsi ce que le catalogue, la recherche et les fiches lui cachent.
 * Elle répond désormais pour lui comme pour un titre que Jellyseerr ne connaît pas.
 */
const s = vi.hoisted(() => ({
  session: { u: "lea", role: "user", jfId: "a".repeat(32), jti: "j" } as Record<string, unknown> | null,
  hidden: new Set<string>(["movie:42", "series:7"]),
}));
const mockJellyseerr = vi.hoisted(() => ({ getMovieMedia: vi.fn(), getTvMedia: vi.fn() }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: mockJellyseerr }));
vi.mock("@/lib/blockedTags", () => ({
  requestSession: async () => s.session,
  hiddenTmdbKeysFor: async () => s.hidden,
}));

import { GET } from "@/app/api/jellyseerr/media/route";

const req = (params: Record<string, string>) => ({ nextUrl: { searchParams: new URLSearchParams(params) } }) as unknown as NextRequest;

beforeEach(() => {
  s.session = { u: "lea", role: "user", jfId: "a".repeat(32), jti: "j" };
  mockJellyseerr.getMovieMedia.mockReset().mockResolvedValue({ mediaInfo: { status: 5 } });
  mockJellyseerr.getTvMedia.mockReset().mockResolvedValue({
    mediaInfo: { status: 4, seasons: [{ seasonNumber: 1, status: 5 }] },
    seasons: [{ seasonNumber: 0, name: "Spéciaux", episodeCount: 2 }, { seasonNumber: 1, name: "Saison 1", episodeCount: 8 }],
  });
});

describe("GET /api/jellyseerr/media — vue du compte", () => {
  it("un film caché : l'état d'un titre inconnu, sans même demander à Jellyseerr", async () => {
    expect(await (await GET(req({ tmdbId: "42", type: "movie" }))).json()).toEqual({ status: 1 });
    expect(mockJellyseerr.getMovieMedia).not.toHaveBeenCalled();
  });

  it("une série cachée : ses saisons (celles de TMDB), sans aucun état", async () => {
    expect(await (await GET(req({ tmdbId: "7", type: "tv" }))).json()).toEqual({
      status: 1,
      seasons: [{ seasonNumber: 1, name: "Saison 1", episodeCount: 8, status: null }],
    });
  });

  it("un titre visible : l'état de Jellyseerr, comme avant", async () => {
    expect(await (await GET(req({ tmdbId: "43", type: "movie" }))).json()).toEqual({ status: 5 });
    expect((await (await GET(req({ tmdbId: "8", type: "tv" }))).json()).seasons[0].status).toBe(5);
  });

  it("l'administrateur voit tout (les pages de gestion lisent cette route)", async () => {
    s.session = { u: "admin", role: "admin", jti: "j" };
    expect(await (await GET(req({ tmdbId: "42", type: "movie" }))).json()).toEqual({ status: 5 });
  });
});
