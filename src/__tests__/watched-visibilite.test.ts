import { describe, it, expect, vi, afterAll, beforeEach } from "vitest";
import fs from "node:fs";

/**
 * Marquer « vu » un titre que la vue du compte lui cache (audit de sécurité du 10/12/2026, F10).
 *
 * `setWatched` marquait le film chez Jellyfin sous l'identité du compte ; Jellyfin refusait (404) un
 * élément hors de ses droits, et la route répondait 502 — quand un titre absent répondait 200. Un compte
 * restreint dressait ainsi la liste de ce qu'on lui cache. Pour lui, un tel titre est absent : même
 * chemin, même réponse, rien chez Jellyfin.
 */
const dir = vi.hoisted(() => {
  const fsm = require("node:fs") as typeof import("node:fs");
  const osm = require("node:os") as typeof import("node:os");
  const pathm = require("node:path") as typeof import("node:path");
  return fsm.mkdtempSync(pathm.join(osm.tmpdir(), "cine-watched-vis-"));
});
vi.mock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

const fake = vi.hoisted(() => ({
  calls: [] as string[],
  /** Chaque appel à Jellyfin, refusé ou non. */
  tries: [] as string[],
  hidden: new Set<string>(),
  /** Ce que Jellyfin refuse à ce compte sans qu'aucun tag ne le dise (bibliothèque, contrôle parental). */
  refused: new Set<string>(),
}));
vi.mock("@/lib/server-cache", () => ({
  cachedJellyfinMoviesAdmin: async () => [
    { Id: "m-cache", ProviderIds: { Tmdb: "100" } },
    { Id: "m-parental", ProviderIds: { Tmdb: "200" } },
    { Id: "m-libre", ProviderIds: { Tmdb: "300" } },
  ],
  cachedJellyfinSeriesAdmin: async () => [],
  cachedJellyfinPlayed: async () => [],
  getProviderIdCI: (ids: Record<string, string> | undefined, key: string) => ids?.[key[0].toUpperCase() + key.slice(1)],
  invalidateKey: vi.fn(),
}));
vi.mock("@/lib/sonarrLink", () => ({ catalogueLinksState: async () => ({ links: new Map(), complete: true }) }));
vi.mock("@/lib/blockedTags", () => ({ hiddenTmdbKeysFor: async () => fake.hidden }));
vi.mock("@/lib/clients/jellyfin", async () => {
  const { HttpError } = await import("@/lib/http");
  const mark = (kind: string) => async (_u: string, id: string) => {
    fake.tries.push(id);
    if (fake.refused.has(id)) throw new HttpError("404 Not Found", 404);
    fake.calls.push(`${kind}:${id}`);
  };
  return { jellyfin: { markPlayed: mark("played"), markUnplayed: mark("unplayed") } };
});

import { setWatched, syncWatched, watchedRows, resetWatchedSyncForTests } from "@/lib/watched";
import { getDb } from "@/lib/db";

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const who = { userId: "jf-1", jfId: "jf-1" };
const rows = () => watchedRows("jf-1").map((r) => `${r.mediaType}:${r.tmdbId}${r.jfPresent ? ":présent" : ""}`).sort();

beforeEach(() => {
  getDb().exec("DELETE FROM watched_titles");
  fake.calls = [];
  fake.tries = [];
  fake.hidden = new Set(["movie:100"]);
  fake.refused = new Set(["m-cache", "m-parental"]);
  resetWatchedSyncForTests();
});

describe("setWatched — un titre caché au compte est absent pour lui", () => {
  it("caché par ses tags : gardé chez nous comme un titre absent, rien demandé à Jellyfin", async () => {
    expect(await setWatched(who, "movie", 100, true, { title: "Caché" })).toEqual({ watched: true });
    expect(fake.tries).toEqual([]);
    expect(rows()).toEqual(["movie:100"]);
    expect(await setWatched(who, "movie", 100, false)).toEqual({ watched: false });
    expect(rows()).toEqual([]);
  });

  it("refusé par Jellyfin pour une autre raison (404) : la même réponse qu'un titre absent, pas une erreur", async () => {
    expect(await setWatched(who, "movie", 200, true)).toEqual({ watched: true });
    expect(rows()).toEqual(["movie:200"]);
  });

  it("un titre visible : marqué chez Jellyfin, comme avant", async () => {
    await setWatched(who, "movie", 300, true);
    expect(fake.calls).toEqual(["played:m-libre"]);
    expect(rows()).toEqual(["movie:300:présent"]);
  });

  it("la synchronisation ne reporte pas chez Jellyfin le vu d'un titre caché", async () => {
    await setWatched(who, "movie", 100, true);
    await syncWatched(who, { force: true });
    expect(fake.tries).toEqual([]);
    expect(rows()).toEqual(["movie:100"]);
  });
});
