import { describe, it, expect } from "vitest";
import { nextEpisodeFromList, nextEpisodeIn } from "@/lib/nextEpisode";
import type { CinemaSeason } from "@/app/api/cinema/series/[jellyfinId]/episodes/route";

// L'enchaînement automatique : recopié trois fois sans un test jusqu'au 21/09.

const episode = (id: string, seasonNumber: number, episodeNumber: number) =>
  ({ jellyfinItemId: id, seasonNumber, episodeNumber, title: `Épisode ${id}` }) as CinemaSeason["episodes"][number];

const seasons: CinemaSeason[] = [
  { seasonNumber: 1, episodes: [episode("s1e1", 1, 1), episode("s1e2", 1, 2)] },
  { seasonNumber: 2, episodes: [episode("s2e1", 2, 1)] },
];

describe("nextEpisodeIn", () => {
  it("donne l'épisode suivant dans la saison", () => {
    expect(nextEpisodeIn(seasons)("s1e1")).toEqual({ itemId: "s1e2", title: "Épisode s1e2" });
  });

  it("passe à la saison suivante après un final de saison", () => {
    expect(nextEpisodeIn(seasons)("s1e2")?.itemId).toBe("s2e1");
  });

  it("s'arrête après le dernier épisode, et sur un épisode inconnu", () => {
    expect(nextEpisodeIn(seasons)("s2e1")).toBeNull();
    expect(nextEpisodeIn(seasons)("inconnu")).toBeNull();
    expect(nextEpisodeIn([])("s1e1")).toBeNull();
  });
});

/**
 * Les spéciaux ne sont pas la suite de la série.
 *
 * La route range la saison 0 en dernier : aplatie avec le reste, elle faisait du premier spécial
 * l'« épisode suivant » du final de la série (relevé le 23/09/2026).
 */
describe("nextEpisodeIn — spéciaux", () => {
  const withSpecials: CinemaSeason[] = [
    ...seasons,
    { seasonNumber: 0, episodes: [episode("s0e1", 0, 1), episode("s0e2", 0, 2)] },
  ];

  it("ne propose rien après le dernier épisode ordinaire", () => {
    expect(nextEpisodeIn(withSpecials)("s2e1")).toBeNull();
  });

  it("enchaîne un spécial sur le spécial suivant", () => {
    expect(nextEpisodeIn(withSpecials)("s0e1")?.itemId).toBe("s0e2");
    expect(nextEpisodeIn(withSpecials)("s0e2")).toBeNull();
  });
});

// 24/12/2026 : Jellyfin donne la liste sans répondre pour « à suivre », et la fiche perdait son bouton Lire.
describe("nextEpisodeFromList — où en est la personne, d'après la liste seule", () => {
  const list = (facts: Partial<CinemaSeason["episodes"][number]>[]): CinemaSeason[] => [
    { seasonNumber: 1, episodes: facts.map((f, i) => ({ ...episode(`e${i + 1}`, 1, i + 1), watched: false, resumeTicks: null, ...f })) },
    { seasonNumber: 0, episodes: [{ ...episode("s0e1", 0, 1), watched: false, resumeTicks: 5 }] },
  ];

  it("le premier non vu après le dernier vu, même s'il reste des trous plus haut", () => {
    expect(nextEpisodeFromList(list([{}, { watched: true }, {}, {}]))?.jellyfinItemId).toBe("e3");
    expect(nextEpisodeFromList(list([{}, {}]))?.jellyfinItemId).toBe("e1");
  });

  it("l'épisode en cours passe devant, un épisode sans fichier est sauté", () => {
    expect(nextEpisodeFromList(list([{ watched: true }, {}, { resumeTicks: 9 }]))?.jellyfinItemId).toBe("e3");
    expect(nextEpisodeFromList(list([{ watched: true }, { fileMissing: true }, {}]))?.jellyfinItemId).toBe("e3");
  });

  it("rien après le dernier vu : ni trou plus haut, ni spécial", () => {
    expect(nextEpisodeFromList(list([{}, { watched: true }]))).toBeNull();
    expect(nextEpisodeFromList([])).toBeNull();
  });
});
