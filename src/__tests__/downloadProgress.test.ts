import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * « Ça arrive, et où ça en est » (`downloadProgress.ts`). La file se lit titre par titre (24/12/2026) :
 * `getQueue` n'en rend que cinquante lignes, et une grosse série les occupait toutes — tout autre titre
 * en téléchargement paraissait ne pas arriver.
 */
const radarr = vi.hoisted(() => ({ getQueue: vi.fn(async () => ({ records: [] })), getQueueForMovie: vi.fn() }));
const sonarr = vi.hoisted(() => ({ getQueue: vi.fn(async () => ({ records: [] })), getQueueForSeries: vi.fn() }));
vi.mock("@/lib/clients/radarr", () => ({ radarr }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr }));
vi.mock("@/lib/server-cache", () => ({
  TTL: { VERY_SHORT: 1 },
  withCache: (_key: string, _ttl: number, fn: () => unknown) => fn(),
  cachedMovies: async () => [{ id: 55, tmdbId: 500 }],
  cachedSeries: async () => [{ id: 66, tmdbId: 600 }],
}));

import { queueProgress, titleDownloadProgress } from "@/lib/downloadProgress";

beforeEach(() => vi.clearAllMocks());

describe("titleDownloadProgress", () => {
  it("lit la file du titre, jamais la première page de celle du service", async () => {
    radarr.getQueueForMovie.mockResolvedValue([{ movieId: 55, size: 100, sizeleft: 25 }]);
    sonarr.getQueueForSeries.mockResolvedValue([{ seriesId: 66, episodeId: 1, size: 100, sizeleft: 0 }, { seriesId: 66, episodeId: 2, size: 100, sizeleft: 100 }]);
    expect(await titleDownloadProgress("movie", 500)).toBe(0.75);
    expect(await titleDownloadProgress("series", 600)).toBe(0.5);
    expect(radarr.getQueueForMovie).toHaveBeenCalledWith(55);
    expect(sonarr.getQueueForSeries).toHaveBeenCalledWith(66);
    expect(radarr.getQueue).not.toHaveBeenCalled();
    expect(sonarr.getQueue).not.toHaveBeenCalled();
  });

  it("rien en cours, titre inconnu ou service en panne : pas de pourcentage, pas d'erreur", async () => {
    radarr.getQueueForMovie.mockResolvedValue([]);
    expect(await titleDownloadProgress("movie", 500)).toBeNull();
    expect(await titleDownloadProgress("movie", 1)).toBeNull();
    radarr.getQueueForMovie.mockRejectedValue(new Error("down"));
    expect(await titleDownloadProgress("movie", 500)).toBeNull();
  });

  it("une taille pas encore connue compte comme un début", () => {
    expect(queueProgress([{ size: 0, sizeleft: 0 }])).toBe(0);
  });
});
