import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AccountView } from "@/lib/blockedTags";

/** « Devine le film » ne tire que des films que tous les présents voient, politique Jellyfin entière (24/12/2026). */
const views = vi.hoisted(() => ({ byId: {} as Record<string, unknown> }));
vi.mock("@/lib/blockedTags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/blockedTags")>()),
  accountViewOf: async (id: string) => views.byId[id] as AccountView,
}));
vi.mock("@/lib/server-cache", () => ({ cachedMovies: async () => [], cachedJellyfinMoviesAdmin: async () => [] }));
vi.mock("@/lib/catalogueMembers", () => ({
  matchMovies: () => [
    { m: { title: "Libre" }, jfItem: { Id: "a1", Tags: [] } },
    { m: { title: "Autre bibliothèque" }, jfItem: { Id: "a2", Tags: [] } },
    { m: { title: "Étiqueté" }, jfItem: { Id: "a3", Tags: ["Prive"] } },
  ],
}));
vi.mock("@/lib/cinemaEntries", () => ({ toCinemaMovie: async (m: { title: string }) => ({ title: m.title }) }));

import { quizTitlesFor } from "@/lib/quiz/candidates";

const titles = async (...subs: string[]) => (await quizTitlesFor(subs, "fr")).map((x) => x.title);

beforeEach(() => {
  views.byId = {
    libre: { blocked: [], visible: null },
    tags: { blocked: ["prive"], visible: null },
    dossier: { blocked: [], visible: new Set(["a1", "a3"]) },
    muet: { blocked: [], visible: "unknown" },
  };
});

describe("quizTitlesFor", () => {
  it("un compte sans restriction, ou local : toute la bibliothèque", async () => {
    expect(await titles("libre", "local:gerant")).toHaveLength(3);
  });
  it("un compte limité par bibliothèque ne reçoit pas les films que Jellyfin lui cache", async () => {
    expect(await titles("dossier")).toEqual(["Libre", "Étiqueté"]);
  });
  it("à plusieurs : seulement ce que chacun voit", async () => {
    expect(await titles("dossier", "tags", "libre")).toEqual(["Libre"]);
  });
  it("vue inconnue : rien plutôt que trop", async () => {
    expect(await titles("muet")).toEqual([]);
  });
});
