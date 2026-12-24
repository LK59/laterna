import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";

/**
 * La collecte du tri (DECISIONS.md §198), services factices : à quel titre va une lecture, à quel compte
 * va une ligne du journal, et ce qui reste d'une collecte partie avant une suppression (24/12/2026).
 */

const m = vi.hoisted(() => ({
  movies: [] as unknown[],
  series: [] as unknown[],
  jfMovies: [] as unknown[],
  jfSeries: [] as unknown[],
  watched: {} as Record<string, unknown[]>,
  requests: [] as unknown[],
  hold: null as Promise<void> | null,
  df: [] as { total: number; used: number; free: number }[],
  removed: [] as { title: string; freedBytes: number | null }[],
}));

vi.mock("@/lib/server-cache", async (original) => ({
  ...(await original<typeof import("@/lib/server-cache")>()),
  cachedMovies: async () => {
    const now = m.movies;
    await m.hold;
    return now;
  },
  cachedSeries: async () => m.series,
  invalidateLibrary: () => {},
  invalidateJellyfinLibrary: () => {},
  invalidateByPrefix: () => {},
}));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => Object.keys(m.watched).map((name) => ({ Id: name, Name: name })),
    getAllMoviesAdmin: async () => m.jfMovies,
    getAllSeriesAdmin: async () => m.jfSeries,
    getWatchedOrStarted: async (id: string) => m.watched[id],
    refreshLibrary: async () => {},
  },
}));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: { getAllRequests: async () => m.requests } }));
vi.mock("@/lib/clients/radarr", () => ({ radarr: { deleteMovieWithFiles: async () => {} } }));
vi.mock("@/lib/tri/plan", () => ({
  diskIndex: async () => ({}),
  forgetDiskIndex: () => {},
  planRemoval: async () => ({ fingerprint: "f", title: "Film", torrents: [], jellyseerrMediaId: null, freedBytesEstimate: 1000 }),
}));
vi.mock("@/lib/tri/removals", () => ({
  listRemovals: () => [...m.removed],
  freedTotal: () => 0,
  recordRemoval: (r: { title: string; freedBytes: number | null }) => void m.removed.push(r),
}));
vi.mock("@/lib/diskUsage", () => ({ dfStatsAsync: async () => m.df.shift() ?? { total: -1, used: -1, free: -1 } }));
vi.mock("@/lib/taskLog", () => ({ taskLog: () => {} }));

const logs = vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const dir = mkdtempSync(`${tmpdir()}/tri-`);
  process.env.DATA_DIR = dir;
  return { dir, player: `${dir}/player.log` };
});
vi.mock("@/lib/playerLog", () => ({ playerLogFiles: () => [logs.player] }));

import { forgetTriPayload, triPayload } from "@/lib/tri/collect";
import { executeRemoval } from "@/lib/tri/execute";

const film = (id: number, title: string, year: number, tmdbId: number) => ({ id, title, year, tmdbId, hasFile: true, sizeOnDisk: 1e9, genres: ["Drama"], path: `/media/movies/${title} (${year})` });
const jfFilm = (Id: string, Name: string, folder: string, tmdb?: number) => ({ Id, Name, Type: "Movie", Path: `/media/movies/${folder}/x.mkv`, ProviderIds: tmdb ? { Tmdb: String(tmdb) } : {} });
const seen = (Id: string, last: string) => ({ Id, Type: "Movie", UserData: { LastPlayedDate: last } });

beforeEach(() => {
  Object.assign(m, { movies: [], series: [], jfMovies: [], jfSeries: [], watched: {}, requests: [], hold: null, df: [], removed: [] });
  fs.writeFileSync(logs.player, "");
  forgetTriPayload();
});

describe("à quel titre va une lecture", () => {
  it("un titre mal identifié par Jellyfin se retrouve par son dossier, et ne prête pas ses vues à un autre", async () => {
    m.movies = [film(1, "Aliens", 1986, 679), film(2, "Alien 3", 1992, 8077)];
    // Jellyfin a pris Aliens pour Alien 3 : même identifiant que le vrai.
    m.jfMovies = [jfFilm("vrai", "Alien 3", "Alien 3 (1992)", 8077), jfFilm("faux", "Alien 3", "Aliens (1986)", 8077)];
    m.watched = { marie: [seen("faux", "2026-12-01T00:00:00Z")] };
    const { titles } = await triPayload();
    expect(titles.find((t) => t.id === 1)?.viewers.map((v) => v.user)).toEqual(["marie"]);
    expect(titles.find((t) => t.id === 2)?.viewers).toEqual([]);
  });

  it("une série sans identifiant TVDB se retrouve par son dossier", async () => {
    m.series = [{ id: 5, title: "The Arena", year: 2026, tvdbId: 99, path: "/tv/The Arena (2026)", statistics: { episodeFileCount: 1, episodeCount: 1, sizeOnDisk: 1 } }];
    m.jfSeries = [{ Id: "s", Name: "The World's Greatest Arena", Type: "Series", Path: "/media/tv/The Arena (2026)", ProviderIds: {} }];
    m.watched = { marie: [{ Id: "e", Type: "Episode", SeriesId: "s", UserData: {} }] };
    expect((await triPayload()).titles[0].viewers).toEqual([{ user: "marie", played: 1, lastPlayed: null }]);
  });

  it("un film en deux éléments chez Jellyfin a été vu, que ce soit sur l'un ou sur l'autre", async () => {
    m.movies = [film(1, "Heat", 1995, 949)];
    m.jfMovies = [jfFilm("a", "Heat", "Heat (1995)", 949), jfFilm("b", "Heat", "Heat 4K", 949)];
    m.watched = { marie: [seen("b", "2026-12-01T00:00:00Z")], paul: [seen("a", "2026-11-01T00:00:00Z"), seen("b", "2026-12-02T00:00:00Z")] };
    expect((await triPayload()).titles[0].viewers).toEqual([
      { user: "paul", played: 1, lastPlayed: "2026-12-02T00:00:00Z" },
      { user: "marie", played: 1, lastPlayed: "2026-12-01T00:00:00Z" },
    ]);
  });

  it("un titre sans fichier n'est pas rapproché : il ne prend pas l'élément d'un homonyme", async () => {
    m.movies = [film(1, "Heat", 1995, 949), { ...film(2, "Heat", 1996, 5), hasFile: false, sizeOnDisk: 0 }];
    m.jfMovies = [jfFilm("b", "Heat", "Heat 4K", 949), jfFilm("a", "Heat", "Heat (1995)", 949)];
    m.watched = { marie: [seen("b", "2026-12-01T00:00:00Z")] };
    const { titles } = await triPayload();
    expect(titles.map((t) => [t.id, t.viewers.map((v) => v.user)])).toEqual([[1, ["marie"]]]);
  });
});

it("un compte dont le nom porte une majuscule retrouve ses séances au journal", async () => {
  m.movies = [film(1, "Heat", 1995, 949)];
  m.jfMovies = [jfFilm("a", "Heat", "Heat (1995)", 949)];
  m.requests = [{ id: 1, type: "movie", createdAt: "2026-12-01T20:00:00Z", media: { id: 3, externalServiceId: 1 }, requestedBy: { jellyfinUsername: "Marie" } }];
  fs.writeFileSync(logs.player, `${JSON.stringify({ timestamp: "2026-12-01T20:10:00Z", kind: "start", user: "Marie", session: "s1", itemId: "a", title: "Heat", device: "iPhone · Safari" })}\n`);
  const { titles, accounts } = await triPayload();
  expect(titles[0].requests[0]).toMatchObject({ user: "marie", device: "iPhone" });
  expect(titles[0].sessions[0].user).toBe("marie");
  expect(accounts[0]).toMatchObject({ user: "marie", opened: 1, profiles: ["iPhone"] });
});

describe("une collecte pendant une suppression", () => {
  it("commencée avant, elle ne remet pas le titre supprimé dans la liste", async () => {
    let release = () => {};
    m.hold = new Promise<void>((r) => (release = r));
    m.movies = [film(1, "Supprimé", 2020, 1)];
    const before = triPayload();
    m.movies = [];
    forgetTriPayload();
    m.hold = null;
    const after = triPayload();
    release();
    expect((await before).titles).toHaveLength(1);
    expect((await after).titles).toHaveLength(0);
    expect((await triPayload()).titles).toHaveLength(0);
  });

  it("partie pendant l'attente du disque, elle ne masque pas la suppression ; un df raté ne compte pas", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      m.df = [
        { total: 1e13, used: 5e12, free: 5e12 },
        { total: -1, used: -1, free: -1 },
        { total: 1e13, used: 5e12 - 1000, free: 5e12 + 1000 },
      ];
      const run = executeRemoval({ kind: "movie", id: 1, fingerprint: "f", jellyseerrMediaId: null, requests: 0, year: 2020, requestedBy: [], sizeBytes: 1000, by: "admin" });
      await vi.advanceTimersByTimeAsync(2000);
      expect((await triPayload()).removed).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect((await run).freedBytes).toBe(1000);
      expect((await triPayload()).removed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
