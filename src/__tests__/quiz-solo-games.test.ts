import { describe, it, expect } from "vitest";
import { rememberSoloGame, settleSoloGame } from "@/lib/quiz/soloGames";

/**
 * Les parties seules gardées en mémoire (`soloGames.ts`, DECISIONS.md §146). Audit du 10/12/2026, F36 : le magasin
 * commun (500 parties, la plus ancienne poussée dehors) n'avait aucun plafond par compte — un compte qui demandait
 * des parties en boucle effaçait celles des autres, dont le bilan ne s'enregistrait plus.
 */
const picks = (answers: number[]) => answers.map((choice) => ({ choice, at: 0.5 }));

describe("les parties seules", () => {
  it("un compte qui demande des parties en boucle n'efface pas celle d'un autre", () => {
    rememberSoloGame("partie-victime", "compte-victime", "mixte", [0, 1, 2]);
    for (let i = 0; i < 600; i++) rememberSoloGame(`rafale-${i}`, "compte-rafale", "mixte", [0, 0, 0]);
    expect(settleSoloGame("partie-victime", "compte-victime", picks([0, 1, 2]))).toMatchObject({ correct: 3, total: 3 });
  });

  it("un compte garde ses trois dernières parties : une partie relancée ne perd pas la précédente", () => {
    for (const id of ["a1", "a2", "a3", "a4"]) rememberSoloGame(id, "compte-a", "mixte", [1, 1, 1]);
    expect(settleSoloGame("a1", "compte-a", picks([1, 1, 1]))).toBeNull();
    for (const id of ["a2", "a3", "a4"]) expect(settleSoloGame(id, "compte-a", picks([1, 1, 1]))).toMatchObject({ correct: 3 });
  });
});
