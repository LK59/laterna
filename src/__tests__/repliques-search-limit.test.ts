import { describe, it, expect, beforeEach } from "vitest";
import {
  DIALOGUE_SEARCHES_PER_MINUTE,
  DIALOGUE_TIME_PER_MINUTE_MS,
  dialogueRetryAfterSeconds,
  dialogueSearchAllowed,
  noteDialogueSearchTime,
  resetDialogueSearchLimitsForTests,
} from "@/lib/repliques/searchLimit";

/**
 * La borne propre à la recherche de répliques (`searchLimit.ts`, audit du 10/12/2026, F74, arbitrages A10 b et P4) :
 * un nombre de recherches et un temps de recherche par minute et par compte.
 */
beforeEach(() => resetDialogueSearchLimitsForTests());

describe("dialogueSearchAllowed", () => {
  it("le temps se juge sur ce qui est déjà dépensé, et un refus pour le temps ne prend pas de place au nombre", () => {
    const t = 5_000_000;
    expect(dialogueSearchAllowed("temps", t)).toBe(true);
    noteDialogueSearchTime("temps", DIALOGUE_TIME_PER_MINUTE_MS - 1, t);
    // Juste sous le budget : la recherche part (et ira à son terme).
    expect(dialogueSearchAllowed("temps", t + 10)).toBe(true);
    noteDialogueSearchTime("temps", 400, t + 10);
    expect(dialogueSearchAllowed("temps", t + 20)).toBe(false);
    expect(dialogueRetryAfterSeconds("temps", t + 20)).toBe(60);
    // La minute passée, le budget revient.
    expect(dialogueSearchAllowed("temps", t + 60_001)).toBe(true);
  });

  it("une recherche ordinaire n'approche jamais le budget : vingt de 106 ms (« je suis », la plus lourde du banc)", () => {
    const t = 9_000_000;
    for (let i = 0; i < DIALOGUE_SEARCHES_PER_MINUTE; i++) {
      expect(dialogueSearchAllowed("ordinaire", t + i)).toBe(true);
      noteDialogueSearchTime("ordinaire", 106, t + i);
    }
  });

  it("une clé démesurée est rangée par son condensé", () => {
    const long = "x".repeat(10_000);
    noteDialogueSearchTime(long, DIALOGUE_TIME_PER_MINUTE_MS, 1);
    expect(dialogueSearchAllowed(long, 2)).toBe(false);
    expect(dialogueSearchAllowed("x".repeat(9_999), 2)).toBe(true);
  });
});
