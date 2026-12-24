import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** « TMDB ne connaît pas encore cette série » était gardé quatre semaines sur disque (24/12/2026). */
const kv = vi.hoisted(() => new Map<string, { value: unknown; fetchedAt: number }>());
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  kvCacheDb: { get: (k: string) => kv.get(k) ?? null, set: (k: string, value: unknown, fetchedAt: number) => void kv.set(k, { value, fetchedAt }) },
}));

const EPISODE = "a".repeat(32);
const SERIES = "b".repeat(32);
vi.mock("@/lib/clients/jellyfin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clients/jellyfin")>()),
  jellyfin: {
    getItemForAnalysis: async (id: string) =>
      id === SERIES
        ? { Type: "Series", ProviderIds: { Tvdb: "777" } }
        : { Type: "Episode", Path: "/m/a.mkv", SeriesId: SERIES, ParentIndexNumber: 1, IndexNumber: 2, MediaSources: [{ ETag: "e1" }] },
  },
}));

import { tmdb } from "@/lib/clients/tmdb";
import { cachedTmdbIdForTvdb } from "@/lib/titleInfoCache";
import { analysisTarget } from "@/lib/xray/cast";

const HOUR = 3600_000;
const client = (findTvByTvdbId: ReturnType<typeof vi.fn>) => ({ findTvByTvdbId }) as unknown as Parameters<typeof cachedTmdbIdForTvdb>[0];

beforeEach(() => {
  kv.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("cachedTmdbIdForTvdb", () => {
  it("une absence se redemande six heures plus tard, une correspondance se garde", async () => {
    const find = vi.fn().mockResolvedValue({ tv_results: [] });
    expect(await cachedTmdbIdForTvdb(client(find), 555)).toBeNull();
    expect(await cachedTmdbIdForTvdb(client(find), 555)).toBeNull();
    expect(find).toHaveBeenCalledTimes(1);
    expect(kv.size).toBe(0);

    vi.advanceTimersByTime(6 * HOUR);
    find.mockResolvedValue({ tv_results: [{ id: 42 }] });
    expect(await cachedTmdbIdForTvdb(client(find), 555)).toBe(42);
    vi.advanceTimersByTime(7 * 24 * HOUR);
    expect(await cachedTmdbIdForTvdb(client(find), 555)).toBe(42);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("une panne de TMDB n'est pas une absence", async () => {
    const find = vi.fn().mockRejectedValueOnce(new Error("429")).mockResolvedValue({ tv_results: [{ id: 43 }] });
    await expect(cachedTmdbIdForTvdb(client(find), 556)).rejects.toThrow("429");
    expect(await cachedTmdbIdForTvdb(client(find), 556)).toBe(43);
  });
});

describe("analysisTarget — une série que Jellyfin ne connaît que par TVDB", () => {
  it("retrouve sa distribution quelques heures après que TMDB l'a reliée, pas une semaine", async () => {
    const find = vi.spyOn(tmdb, "findTvByTvdbId").mockResolvedValue({ tv_results: [] } as never);
    expect((await analysisTarget(EPISODE))?.tmdb).toBeNull();
    find.mockResolvedValue({ tv_results: [{ id: 88 }] } as never);
    vi.advanceTimersByTime(6 * HOUR);
    expect((await analysisTarget(EPISODE))?.tmdb).toEqual({ kind: "episode", tvId: 88, season: 1, episode: 2 });
  });
});
