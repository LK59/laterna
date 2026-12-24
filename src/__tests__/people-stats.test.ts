import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Les acteurs et réalisateurs de Statistiques pendant une panne (24/12/2026) : Radarr ou Sonarr absents
 * au moment du calcul rendaient un classement vide — ou sans les films, ou sans les séries — rangé six
 * heures à la place du bon.
 */
const lib = vi.hoisted(() => ({ movies: vi.fn(), series: vi.fn(), getMovie: vi.fn(), getTv: vi.fn() }));
vi.mock("@/lib/server-cache", () => ({
  cachedMovies: () => lib.movies(),
  cachedSeries: () => lib.series(),
  withPersistentCache: (_key: string, _ttl: number, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/clients/tmdb", () => ({
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
  tmdb: { isEnabled: () => true, getMovie: lib.getMovie, getTv: lib.getTv },
}));

import { getPeopleStats, warmPeopleStats } from "@/lib/peopleStats";

const MINUTE = 60_000;
const credits = { credits: { cast: [{ id: 1, name: "Actrice" }], crew: [{ id: 2, name: "Réalisatrice", job: "Director" }] } };
const films = (n: number) => Array.from({ length: n }, (_, i) => ({ tmdbId: i + 1, hasFile: true }));

beforeEach(() => {
  vi.useFakeTimers();
  delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("laterna.peopleStats")];
  lib.movies.mockReset().mockResolvedValue(films(10));
  lib.series.mockReset().mockResolvedValue([]);
  lib.getMovie.mockReset().mockResolvedValue(credits);
});
afterEach(() => vi.useRealTimers());

describe("getPeopleStats", () => {
  it("une panne au démarrage n'est pas un classement vide : on attend, et on réessaie une minute après", async () => {
    lib.series.mockRejectedValue(new Error("sonarr ne répond pas"));
    await warmPeopleStats();
    // La page redemande toutes les quatre secondes : le calcul ne repart pas à chaque fois.
    expect(getPeopleStats()).toMatchObject({ topActors: [], computedAt: 0, computing: true });
    expect(lib.movies).toHaveBeenCalledTimes(1);

    lib.series.mockResolvedValue([]);
    vi.advanceTimersByTime(MINUTE);
    await warmPeopleStats();
    expect(getPeopleStats()).toMatchObject({ topActors: [{ name: "Actrice", count: 10 }], computing: false });
  });

  it("une panne au recalcul garde le classement d'avant", async () => {
    await warmPeopleStats();
    lib.movies.mockRejectedValue(new Error("radarr ne répond pas"));
    vi.advanceTimersByTime(6 * 60 * MINUTE);
    await warmPeopleStats();
    expect(getPeopleStats().topDirectors).toMatchObject([{ name: "Réalisatrice", count: 10 }]);
  });

  it("TMDB muet : aucun résultat rangé ; à moitié muet : refait un quart d'heure plus tard ; un titre retiré : gardé six heures", async () => {
    lib.getMovie.mockRejectedValue(new Error("429"));
    await warmPeopleStats();
    expect(getPeopleStats().computedAt).toBe(0);

    vi.advanceTimersByTime(MINUTE);
    lib.getMovie.mockImplementation(async (id: number) => (id <= 5 ? credits : Promise.reject(new Error("429"))));
    await warmPeopleStats();
    expect(getPeopleStats().topActors[0].count).toBe(5);

    vi.advanceTimersByTime(15 * MINUTE);
    lib.getMovie.mockImplementation(async (id: number) => (id < 10 ? credits : Promise.reject(new Error("404"))));
    await warmPeopleStats();
    expect(getPeopleStats().topActors[0].count).toBe(9);
    vi.advanceTimersByTime(5 * 60 * MINUTE);
    lib.movies.mockClear();
    await warmPeopleStats();
    expect(lib.movies).not.toHaveBeenCalled();
  });
});
