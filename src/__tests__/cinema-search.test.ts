import { describe, it, expect } from "vitest";
import { searchCinemaLibrary } from "@/lib/cinemaSearch";
import type { CinemaMovie } from "@/app/api/cinema/movies/route";
import type { CinemaSeries } from "@/app/api/cinema/series/route";

function movie(radarrId: number, title: string, year: number, genres: string[], imdbRating: string | null = null): CinemaMovie {
  return {
    radarrId,
    jellyfinItemId: `jf-${radarrId}`,
    tmdbId: radarrId,
    title,
    year,
    posterUrl: null,
    backdropUrl: null,
    logoUrl: null,
    overview: null,
    imdbRating,
    genres,
  } as CinemaMovie;
}

function series(sonarrId: number, title: string, year: number, genres: string[]): CinemaSeries {
  return {
    sonarrId,
    jellyfinItemId: `jf-s${sonarrId}`,
    tvdbId: sonarrId,
    tmdbId: sonarrId,
    title,
    year,
    posterUrl: null,
    backdropUrl: null,
    logoUrl: null,
    overview: null,
    imdbRating: null,
    genres,
  } as CinemaSeries;
}

const MOVIES = [
  movie(1, "Interstellar", 2014, ["Science Fiction", "Adventure"], "8.7"),
  movie(2, "Mad Max: Fury Road", 2015, ["Action", "Adventure"], "8.1"),
  movie(3, "John Wick", 2014, ["Action", "Thriller"], "7.4"),
  // Cent neuf des sept cent dix films d'ici portent un titre d'origine différent de celui qu'on
  // affiche, et dans un foyer francophone c'est souvent par celui-là qu'on les cherche.
  { ...movie(4, "Piège de cristal", 1988, ["Action"], "8.2"), originalTitle: "Die Hard" },
];
const SERIES = [
  series(10, "Breaking Bad", 2008, ["Drama", "Crime"]),
  series(11, "The Expanse", 2015, ["Sci-Fi & Fantasy", "Drama"]),
];

describe("searchCinemaLibrary", () => {
  it("matches a title across both media types", () => {
    const r = searchCinemaLibrary("interstellar", MOVIES, SERIES, "fr");
    expect(r).toHaveLength(1);
    expect(r[0].item.title).toBe("Interstellar");

    const s = searchCinemaLibrary("breaking", MOVIES, SERIES, "fr");
    expect(s[0].kind).toBe("series");
  });

  it("tolerates typos, like the global search does", () => {
    const r = searchCinemaLibrary("interstelar", MOVIES, SERIES, "fr");
    expect(r[0]?.item.title).toBe("Interstellar");
  });

  it("lists a whole genre when the query is only a genre phrase", () => {
    const r = searchCinemaLibrary("films d'action", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title).sort()).toEqual(["John Wick", "Mad Max: Fury Road", "Piège de cristal"]);
  });

  it("honours a media-type hint", () => {
    const r = searchCinemaLibrary("séries drame", MOVIES, SERIES, "fr");
    expect(r.every((x) => x.kind === "series")).toBe(true);
    expect(r).toHaveLength(2);
  });

  it("bridges Sonarr's compound genre names", () => {
    const r = searchCinemaLibrary("science fiction", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title).sort()).toEqual(["Interstellar", "The Expanse"]);
  });

  it("filters on a year found in the query", () => {
    const r = searchCinemaLibrary("action 2015", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title)).toEqual(["Mad Max: Fury Road"]);
  });

  it("returns nothing for a too-short or meaningless query", () => {
    expect(searchCinemaLibrary("a", MOVIES, SERIES, "fr")).toEqual([]);
    expect(searchCinemaLibrary("de", MOVIES, SERIES, "fr")).toEqual([]);
    expect(searchCinemaLibrary("zzzz", MOVIES, SERIES, "fr")).toEqual([]);
  });
});

describe("searchCinemaLibrary — le titre d'origine", () => {
  it("trouve un film par son titre d'origine", () => {
    const r = searchCinemaLibrary("die hard", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title)).toEqual(["Piège de cristal"]);
  });

  // Et sur son début, comme n'importe quel titre : c'est le même score de préfixe.
  it("le trouve aussi sur le début du titre d'origine", () => {
    const r = searchCinemaLibrary("die ha", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title)).toEqual(["Piège de cristal"]);
  });

  // On cherche par ce dont on se souvient, on lit ce qu'on connaît : la carte garde le titre
  // traduit, et le titre affiché continue évidemment de marcher.
  it("garde le titre affiché comme voie d'accès", () => {
    const r = searchCinemaLibrary("piege de cristal", MOVIES, SERIES, "fr");
    expect(r.map((x) => x.item.title)).toEqual(["Piège de cristal"]);
  });
});

// Le titre de Radarr, remplacé à l'écran par celui de la langue de qui regarde (23/09/2026), reste
// une façon de trouver le film : c'est souvent sous ce nom-là qu'on s'en souvient.
describe("searchCinemaLibrary — le titre remplacé", () => {
  it("trouve un film sous le titre de Radarr qu'on n'affiche plus", () => {
    const prenom = { ...MOVIES[0], radarrId: 999, tmdbId: 77338, title: "Le Prénom", aka: "What's in a Name", genres: [] };
    const r = searchCinemaLibrary("what's in a name", [prenom], [], "fr");
    expect(r.map((x) => x.item.title)).toEqual(["Le Prénom"]);
  });

  // Un nombre de quatre chiffres était toujours lu comme une année de sortie, et retiré du titre :
  // « 1917 » (sorti en 2019) ne trouvait rien, « Blade Runner 2049 » non plus — l'écran de
  // signalement, qui n'a que cette recherche-là, ne pouvait pas les nommer.
  it("trouve un titre qui contient un nombre en forme d'année", () => {
    const lib = [
      movie(20, "1917", 2019, ["War"], "8.2"),
      movie(21, "Blade Runner 2049", 2017, ["Science Fiction"], "8.0"),
      movie(22, "2001 : L'Odyssée de l'espace", 1968, ["Science Fiction"], "8.3"),
      movie(23, "Les Évadés", 1994, ["Drama"], "9.3"),
    ];
    expect(searchCinemaLibrary("1917", lib, [], "fr").map((x) => x.item.title)).toEqual(["1917"]);
    expect(searchCinemaLibrary("blade runner 2049", lib, [], "fr").map((x) => x.item.title)).toEqual(["Blade Runner 2049"]);
    expect(searchCinemaLibrary("2001 l'odyssée de l'espace", lib, [], "fr").map((x) => x.item.title)).toEqual([
      "2001 : L'Odyssée de l'espace",
    ]);
    // L'année reste un filtre quand aucun titre ne la porte.
    expect(searchCinemaLibrary("1994", lib, [], "fr").map((x) => x.item.title)).toEqual(["Les Évadés"]);
  });
});

/**
 * Un mot du titre pris pour un type ou un genre (24/12/2026) : « truman sho » trouvait le film, la
 * dernière lettre le faisait disparaître.
 */
describe("searchCinemaLibrary — le titre entier l'emporte sur ce qu'on en comprend", () => {
  const lib = [
    movie(30, "The Truman Show", 1998, ["Comedy", "Drama"], "8.2"),
    movie(31, "La Famille Bélier", 2014, ["Comedy", "Drama"], "7.3"),
    movie(32, "American History X", 1998, ["Drama"], "8.5"),
    movie(33, "La Guerre des étoiles", 1977, ["Adventure", "Science Fiction"], "8.6"),
    movie(34, "The Rocky Horror Picture Show", 1975, ["Comedy", "Music"], "7.4"),
    movie(35, "Edward aux mains d'argent", 1990, ["Drama"], "7.9"),
    movie(36, "Dunkerque", 2017, ["War"], "7.8"),
    movie(37, "Le Cœur des hommes", 2003, ["Comedy"], "6.4"),
    movie(38, "Série noire", 1979, ["Crime"], "7.3"),
  ];
  const shows = [series(40, "The Movies That Made Us", 2019, ["Documentary"]), series(41, "The Office", 2005, ["Comedy"])];
  const found = (q: string, locale: "fr" | "en" | "es" | "de" = "fr") => searchCinemaLibrary(q, lib, shows, locale).map((r) => r.item.title);

  it("un mot de type dans le titre, dans les quatre langues", () => {
    for (const locale of ["fr", "en", "es", "de"] as const) {
      expect(found("truman show", locale)).toEqual(["The Truman Show"]);
      expect(found("the truman show", locale)).toEqual(["The Truman Show"]);
      expect(found("movies that made us", locale)).toEqual(["The Movies That Made Us"]);
      expect(found("rocky horror picture show", locale)).toEqual(["The Rocky Horror Picture Show"]);
    }
    expect(found("série noire")).toEqual(["Série noire"]);
    // Le mot seul : les titres qui le portent, pas toutes les séries.
    expect(found("show").sort()).toEqual(["The Rocky Horror Picture Show", "The Truman Show"]);
  });

  it("un mot de genre dans le titre, même en cours de frappe", () => {
    expect(found("la famille bélier")).toEqual(["La Famille Bélier"]);
    expect(found("american history x")).toEqual(["American History X"]);
    expect(found("la guerre des et")).toEqual(["La Guerre des étoiles"]);
  });

  it("le titre suivi de son année de sortie, et d'elle seule", () => {
    for (const locale of ["fr", "en", "es", "de"] as const) expect(found("truman show 1998", locale)).toEqual(["The Truman Show"]);
    expect(found("The Truman Show (1998)")).toEqual(["The Truman Show"]);
    expect(found("la guerre des étoiles 1977")).toEqual(["La Guerre des étoiles"]);
    expect(found("truman show 2005")).toEqual([]);
    expect(found("films de guerre 2017")).toEqual(["Dunkerque"]);
  });

  it("un genre ou un type demandé filtre toujours", () => {
    expect(found("films de guerre")).toEqual(["Dunkerque"]);
    // « war » n'est pas dans « Edward ».
    expect(found("war", "en")).toEqual(["Dunkerque"]);
    expect(found("séries comédie")).toEqual(["The Office"]);
  });

  it("« coeur » trouve « Cœur »", () => {
    expect(found("le coeur des hommes")).toEqual(["Le Cœur des hommes"]);
  });
});
