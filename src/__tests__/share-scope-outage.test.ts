import { describe, it, expect, vi, beforeEach } from "vitest";
import { HttpError } from "@/lib/http";
import type { Share } from "@/lib/share/store";

/**
 * 24/12/2026 : une question sans réponse de Jellyfin était gardée trente minutes comme un refus — l'épisode
 * d'un invité restait coupé bien après le retour du serveur.
 */
const jf = vi.hoisted(() => ({ answer: async (): Promise<unknown> => null, asked: 0 }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { getItemBasic: () => ((jf.asked += 1), jf.answer()) } }));

import { __testing, itemInShare } from "@/lib/share/scope";

const SERIES = "b".repeat(32);
const EPISODE = "c".repeat(32);
const share = { id: "s1", kind: "series", itemId: SERIES, jfUserId: "f".repeat(32) } as Share;
const MIN = 60_000;
const T0 = 1_000_000;
const yes = async () => ({ Type: "Episode", SeriesId: SERIES });
const down = async () => {
  throw new HttpError("indisponible", 503);
};

beforeEach(() => {
  __testing.reset();
  jf.asked = 0;
});

describe("itemInShare — Jellyfin ne répond pas", () => {
  it("première question sans réponse : refusée, mais reposée aussitôt après", async () => {
    jf.answer = down;
    expect(await itemInShare(share, EPISODE, T0)).toBe(false);
    jf.answer = yes;
    expect(await itemInShare(share, EPISODE, T0 + 1000)).toBe(true);
  });

  it("un « oui » déjà connu survit à la panne, même expiré", async () => {
    jf.answer = yes;
    expect(await itemInShare(share, EPISODE, T0)).toBe(true);
    jf.answer = down;
    expect(await itemInShare(share, EPISODE, T0 + 31 * MIN)).toBe(true);
  });

  it("un vrai « non » reste gardé : élément introuvable, ou d'une autre série", async () => {
    jf.answer = async () => {
      throw new HttpError("absent", 404);
    };
    expect(await itemInShare(share, EPISODE, T0)).toBe(false);
    jf.answer = yes;
    expect(await itemInShare(share, EPISODE, T0 + MIN)).toBe(false);
    expect(jf.asked).toBe(1);

    __testing.reset();
    jf.answer = async () => ({ Type: "Episode", SeriesId: "e".repeat(32) });
    expect(await itemInShare(share, EPISODE, T0)).toBe(false);
    jf.answer = down;
    expect(await itemInShare(share, EPISODE, T0 + 31 * MIN)).toBe(false);
  });
});
