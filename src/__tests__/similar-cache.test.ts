import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * « Titres similaires » et son cache de six heures (24/12/2026), avec le vrai `withCache` : une panne y était
 * gardée comme une rangée vide, la langue du premier venu servait à tous, et un titre ajouté restait absent.
 */
const { radarr, sonarr, tmdb, library } = vi.hoisted(() => ({
  radarr: { getMovie: vi.fn() },
  sonarr: { getSeriesById: vi.fn() },
  tmdb: { movieRecommendations: vi.fn(), tvRecommendations: vi.fn() },
  library: { movies: [] as { id: number; tmdbId: number }[], series: [] as { id: number; tmdbId: number }[] },
}));
vi.mock("@/lib/clients/radarr", () => ({ radarr }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr }));
vi.mock("@/lib/clients/tmdb", () => ({
  createTmdbClient: (lang: string) => ({
    isEnabled: () => true,
    movieRecommendations: (id: number) => tmdb.movieRecommendations(id, lang),
    tvRecommendations: (id: number) => tmdb.tvRecommendations(id, lang),
  }),
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
}));
vi.mock("@/lib/blockedTags", () => ({ hiddenTmdbKeysFor: async () => new Set<string>() }));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => null }));
vi.mock("@/lib/server-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server-cache")>()),
  cachedMovies: async () => library.movies,
  cachedSeries: async () => library.series,
}));

const req = (lang: string) =>
  ({ cookies: { get: (n: string) => (n === "cine-lang" ? { value: lang } : undefined) } }) as unknown as NextRequest;

beforeEach(() => {
  vi.clearAllMocks();
  library.movies = [];
  library.series = [];
});

describe.each([
  { kind: "movie" as const, load: () => import("@/app/api/radarr/movies/[id]/similar/route"), source: tmdb.movieRecommendations, own: "radarrId", tmdbId: 1000 },
  { kind: "series" as const, load: () => import("@/app/api/sonarr/series/[id]/similar/route"), source: tmdb.tvRecommendations, own: "sonarrId", tmdbId: 2000 },
])("titres similaires — $kind", ({ kind, load, source, own, tmdbId }) => {
  const ask = async (lang: string) => {
    const { GET } = await load();
    return (await (await GET(req(lang), { params: Promise.resolve({ id: "1" }) })).json()).items;
  };
  const answer = (title: string) => ({ results: [{ id: 99, title, name: title, poster_path: "/p.jpg", vote_average: 7 }] });
  const at = (id: number) => {
    radarr.getMovie.mockResolvedValue({ id: 1, tmdbId: id });
    sonarr.getSeriesById.mockResolvedValue({ id: 1, tmdbId: id });
  };

  it("une panne donne une rangée vide cette fois-là, pas six heures", async () => {
    at(tmdbId);
    source.mockRejectedValueOnce(new Error("TMDB muet")).mockResolvedValue(answer("Rec"));
    expect(await ask("fr")).toEqual([]);
    expect(await ask("fr")).toHaveLength(1);
    await ask("fr");
    expect(source).toHaveBeenCalledTimes(2);
  });

  it("chaque langue a la sienne, et un titre ajouté devient « dans la bibliothèque » aussitôt", async () => {
    at(tmdbId + 1);
    source.mockImplementation(async (_id: number, lang: string) => answer(lang));
    const [fr] = await ask("fr");
    const [en] = await ask("en");
    expect(en.title).not.toBe(fr.title);
    expect(fr).toMatchObject({ [own]: null, inLibrary: false });
    library[kind === "movie" ? "movies" : "series"] = [{ id: 55, tmdbId: 99 }];
    expect((await ask("fr"))[0]).toMatchObject({ [own]: 55, inLibrary: true });
    expect(source).toHaveBeenCalledTimes(2);
  });
});
