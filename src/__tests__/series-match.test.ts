import { beforeEach, describe, expect, it, vi } from "vitest";
import { readSeriesPlan, requestSeries } from "@/lib/seriesRequest";
import { getPlayerRequests } from "@/lib/playerRequests";
import { getDb } from "@/lib/db";
import type { SessionPayload } from "@/lib/auth";

const m = vi.hoisted(() => ({
  createRequest: vi.fn(), lookupSeries: vi.fn(), lookupEpisodes: vi.fn(), getEpisodeIds: vi.fn(),
  getTvMedia: vi.fn(), getRequestsByUser: vi.fn(), cachedSeries: vi.fn(), getSeriesById: vi.fn(),
  getEpisodes: vi.fn(), updateSeries: vi.fn(), triggerSearch: vi.fn(),
}));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: m }));
vi.mock("@/lib/clients/tmdb", () => ({ tmdb: m }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: { ...m, getQueueForSeries: async () => [], monitorEpisodes: async () => {} } }));
vi.mock("@/lib/serviceConfigured", () => ({ serviceConfigured: () => true }));
vi.mock("@/lib/jellyseerrIdentity", () => ({ resolveJellyseerrIdentity: async () => ({ userId: 23 }) }));
vi.mock("@/lib/playerLibrary", () => ({ playableLibrary: async () => ({}), playableId: () => null }));
vi.mock("@/lib/blockedTags", () => ({ hiddenTmdbKeysFor: async () => new Set() }));
vi.mock("@/lib/server-cache", () => ({
  cachedSeries: m.cachedSeries, invalidateLibrary: vi.fn(), invalidateByPrefix: vi.fn(),
  withCache: (_key: string, _ttl: number, fn: () => unknown) => fn(),
  cachedTvInfo: (id: number) => m.getTvMedia(id),
}));

const user = { identity: { userId: 23 }, admin: false };
const child = { name: "Suite : le retour", externalIds: { tvdbId: null }, seasons: [{ seasonNumber: 1, episodeCount: 2 }] };
const parent = { name: "Origine", externalIds: { tvdbId: 42 }, seasons: [{ seasonNumber: 1, episodeCount: 5 }] };
const episodes = [1, 2].map((n) => ({ tvdbId: 100 + n, seasonNumber: 3, episodeNumber: n }));
const show = { tvdbId: 42, tmdbId: 8, episodes };
beforeEach(() => {
  vi.resetAllMocks();
  getDb().prepare("DELETE FROM series_season_links").run();
  m.cachedSeries.mockResolvedValue([]);
  m.getTvMedia.mockImplementation(async (id: number) => id === 7 ? child : parent);
  m.lookupSeries.mockImplementation(async (term: string) => term === "Suite" ? [show] : []);
  m.getEpisodeIds.mockImplementation(async (_id: number, _s: number, n: number) => ({ tvdb_id: 100 + n }));
  m.lookupEpisodes.mockResolvedValue(show);
  m.createRequest.mockResolvedValue({ id: 33 });
});

describe("Une série TMDB indépendante classée comme saison par TVDB", () => {
  it("envoie la saison exacte au nom du compte et conserve la fiche TMDB au retour", async () => {
    expect(await requestSeries(7, [1], user)).toEqual({ seasons: [1], missed: [] });
    expect(m.createRequest).toHaveBeenCalledWith("tv", 8, 23, undefined, [3]);
    const request = { id: 33, status: 1, type: "tv", media: { tmdbId: 8 }, seasons: [{ seasonNumber: 3 }] };
    m.getTvMedia.mockImplementation(async (id: number) => id === 7 ? child : { ...parent, mediaInfo: { requests: [request] } });
    expect((await readSeriesPlan(7)).seasons).toMatchObject([{ seasonNumber: 1, state: "requested" }]);
    expect((await readSeriesPlan(7, { hiddenKeys: new Set(["series:8"]) })).seasons[0].state).toBe("requestable");
    m.getRequestsByUser.mockResolvedValue({ results: [request] });
    expect(await getPlayerRequests({} as SessionPayload)).toMatchObject([{ id: 33, tmdbId: 7, title: child.name }]);
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_duplicate" });
    expect(m.createRequest).toHaveBeenCalledTimes(1);
  });

  it("une série déjà suivie conserve son état et ses saisons distinctes", async () => {
    const series = { id: 66, tmdbId: 8, tvdbId: 42, monitored: true, seasons: [
      { seasonNumber: 1, monitored: true }, { seasonNumber: 3, monitored: true },
    ] };
    m.cachedSeries.mockResolvedValue([series]);
    m.getSeriesById.mockResolvedValue(series);
    m.getEpisodes.mockResolvedValue(episodes.map((e) => ({ ...e, hasFile: true })));
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_duplicate" });
    expect(m.createRequest).not.toHaveBeenCalled();
    expect((await readSeriesPlan(7)).seasons).toMatchObject([{ seasonNumber: 1, state: "available", files: 2 }]);
    expect((await readSeriesPlan(8)).seasons.map((s) => s.seasonNumber)).toEqual([1]);
    expect((await readSeriesPlan(7, { hiddenKeys: new Set(["series:8"]) })).status).toBe(1);
  });

  it("retrouve les épisodes déjà connus de Sonarr quand la recherche par titre est en panne", async () => {
    const series = { id: 66, tmdbId: 8, tvdbId: 42, monitored: true, seasons: [
      { seasonNumber: 1, monitored: true }, { seasonNumber: 3, monitored: false, statistics: { totalEpisodeCount: 2 } },
    ] };
    m.lookupSeries.mockRejectedValue(new Error("Skyhook HTTP 500"));
    m.cachedSeries.mockResolvedValue([series]);
    m.getSeriesById.mockResolvedValue(series);
    m.getEpisodes.mockResolvedValue(episodes.map((e) => ({ ...e, id: e.tvdbId, hasFile: false, monitored: false, airDate: "2022-05-23" })));
    m.getTvMedia.mockImplementation(async (id: number) => id === 7 ? child : { ...parent, mediaInfo: { status: 5, seasons: [{ seasonNumber: 1, status: 5 }] } });
    expect(await requestSeries(7, [1], { ...user, admin: true })).toEqual({ seasons: [1], missed: [] });
    expect(m.lookupSeries).not.toHaveBeenCalled();
    expect(m.lookupEpisodes).not.toHaveBeenCalled();
    expect(m.createRequest).toHaveBeenCalledWith("tv", 8, 23, undefined, [3]);
    expect(m.triggerSearch.mock.calls).toEqual([[66, 3]]);
  });

  it.each([
    [episodes.slice(1)], [[...episodes, { tvdbId: 103, episodeNumber: 3, seasonNumber: 3 }]],
    [episodes.map((e) => ({ ...e, tvdbId: 203 - e.tvdbId }))],
  ])("refuse un découpage différent %j", async (other) => {
    m.lookupEpisodes.mockResolvedValue({ ...show, episodes: other });
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_series_unmatched" });
    expect(m.createRequest).not.toHaveBeenCalled();
  });

  it("refuse deux correspondances et un identifiant manquant", async () => {
    const second = { ...show, tvdbId: 43, tmdbId: 9 };
    m.lookupSeries.mockResolvedValue([show, second]);
    m.lookupEpisodes.mockImplementation(async (n: number) => n === 42 ? show : second);
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_series_unmatched" });
    m.getEpisodeIds.mockResolvedValue({ tvdb_id: null });
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_series_unmatched" });
    expect(m.createRequest).not.toHaveBeenCalled();
  });

  it("respecte les refus de quota et ne passe jamais en direct pour les contourner", async () => {
    const { HttpError } = await import("@/lib/http");
    m.createRequest.mockRejectedValue(new HttpError("Quota exceeded", 403));
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_quota" });
    expect(m.updateSeries).not.toHaveBeenCalled();
  });
});
