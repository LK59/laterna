import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Les mémoires « une entrée par titre » sont bornées (audit F28, 11/12/2026).
 *
 * `/api/player/title/<type>/<tmdbId>` accepte n'importe quel identifiant TMDB : un compte qui bouclait
 * sur N = 1…1 000 000 laissait chaque titre (noms, synopsis et accroches dans quatre langues) dans des
 * `Map` du processus jusqu'au redémarrage, et menait le conteneur à sa limite mémoire. Ces tests
 * observent la borne par ses effets : une entrée lâchée est relue sur disque à la demande suivante.
 */

const { tmdb, kv, kvGet, withSlot } = vi.hoisted(() => {
  const kv = new Map<string, { value: unknown; fetchedAt: number }>();
  return {
    tmdb: { isEnabled: vi.fn(() => true), getMovieTranslations: vi.fn(), getTvTranslations: vi.fn() },
    kv,
    kvGet: vi.fn((k: string) => kv.get(k) ?? null),
    // Une file qui ne se vide jamais : chaque appel est une recherche mise en attente.
    withSlot: vi.fn((_fn: () => Promise<unknown>) => new Promise(() => {})),
  };
});
vi.mock("@/lib/clients/tmdb", () => ({ tmdb }));
vi.mock("@/lib/title-art", () => ({ withSlot }));
vi.mock("@/lib/db", () => ({
  kvCacheDb: {
    get: (k: string) => kvGet(k),
    set: (k: string, value: unknown, fetchedAt: number) => kv.set(k, { value, fetchedAt }),
  },
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

import { getTitleExtras, getTitleNames, getTitleOverviews, resetTitleNames, MAX_PENDING_REFRESH } from "@/lib/titleNames";
import { PER_TITLE_MEMORY_MAX } from "@/lib/lruMap";

const now = Date.now();
function seed(id: number) {
  kv.set(`tmdb:titles:v3:movie:${id}`, { value: { fr: `Film ${id}` }, fetchedAt: now });
  kv.set(`tmdb:overviews:v1:movie:${id}`, { value: { fr: `Résumé ${id}` }, fetchedAt: now });
  kv.set(`tmdb:extras:v3:movie:${id}`, { value: { taglines: {}, trailers: {} }, fetchedAt: now });
}

beforeEach(() => {
  vi.clearAllMocks();
  kv.clear();
  resetTitleNames();
});

describe("titleNames — mémoires bornées", () => {
  it("une entrée connue reste servie de la mémoire, sans relire le disque", () => {
    seed(1);
    expect(getTitleNames(1, "movie")).toEqual({ fr: "Film 1" });
    kvGet.mockClear();
    expect(getTitleNames(1, "movie")).toEqual({ fr: "Film 1" });
    expect(getTitleOverviews(1, "movie")).toEqual({ fr: "Résumé 1" });
    getTitleOverviews(1, "movie");
    getTitleExtras(1, "movie");
    getTitleExtras(1, "movie");
    // Un seul passage par le disque pour les synopsis et les accroches (la première lecture), aucun
    // pour les noms déjà en mémoire.
    expect(kvGet.mock.calls.map(([k]) => k)).toEqual(["tmdb:overviews:v1:movie:1", "tmdb:extras:v3:movie:1"]);
  });

  it("TRAILERS_ORIGINAL : chaque choix a son rangement, l'autre sert d'intérim sans être gardé", () => {
    const usual = { taglines: { fr: "Accroche" }, trailers: { fr: "doublee" } };
    const original = { taglines: { fr: "Accroche" }, trailers: { fr: "vo" } };
    kv.set("tmdb:extras:v3:movie:5", { value: usual, fetchedAt: now });
    vi.stubEnv("TRAILERS_ORIGINAL", "true");
    expect(getTitleExtras(5, "movie")).toEqual(usual);
    kv.set("tmdb:extras:v4:movie:5", { value: original, fetchedAt: now });
    expect(getTitleExtras(5, "movie")).toEqual(original);
    vi.stubEnv("TRAILERS_ORIGINAL", "false");
    expect(getTitleExtras(5, "movie")).toEqual(usual);
    vi.unstubAllEnvs();
  });

  it("au-delà de la borne, la moins récemment servie est lâchée — et relue sur disque", () => {
    const n = PER_TITLE_MEMORY_MAX + 1;
    for (let id = 1; id <= n; id++) {
      seed(id);
      getTitleNames(id, "movie");
      getTitleOverviews(id, "movie");
      getTitleExtras(id, "movie");
    }
    kvGet.mockClear();
    // Le titre 1, le plus ancien, est parti des trois mémoires ; le dernier y est encore.
    getTitleNames(n, "movie");
    getTitleOverviews(n, "movie");
    getTitleExtras(n, "movie");
    expect(kvGet).not.toHaveBeenCalled();
    expect(getTitleNames(1, "movie")).toEqual({ fr: "Film 1" });
    expect(getTitleOverviews(1, "movie")).toEqual({ fr: "Résumé 1" });
    expect(getTitleExtras(1, "movie")).toEqual({ taglines: {}, trailers: {} });
    expect(kvGet.mock.calls.map(([k]) => k)).toEqual([
      "tmdb:titles:v3:movie:1",
      "tmdb:overviews:v1:movie:1",
      "tmdb:extras:v3:movie:1",
    ]);
  });

  it("un titre relu régulièrement (la bibliothèque) ne part pas avant ceux demandés une fois", () => {
    seed(1);
    getTitleNames(1, "movie");
    for (let id = 2; id <= PER_TITLE_MEMORY_MAX + 10; id++) {
      seed(id);
      getTitleNames(id, "movie");
      // Le catalogue relit ses titres à chaque construction : le titre 1 remonte en tête.
      if (id % 1000 === 0) getTitleNames(1, "movie");
    }
    kvGet.mockClear();
    getTitleNames(1, "movie");
    expect(kvGet).not.toHaveBeenCalled();
  });

  it("borne le nombre de recherches en attente ; celles écartées repartent à la demande suivante", () => {
    // Aucun titre sur disque : chaque lecture lance une recherche, et la file ne se vide jamais.
    for (let id = 1; id <= MAX_PENDING_REFRESH + 500; id++) getTitleNames(id, "movie");
    expect(withSlot).toHaveBeenCalledTimes(MAX_PENDING_REFRESH);
    // La borne couvre largement le premier remplissage de la bibliothèque (~1 200 titres).
    expect(MAX_PENDING_REFRESH).toBeGreaterThanOrEqual(2000);
    // Une recherche écartée n'est pas comptée comme un échec : elle repartira, une fois de la place.
    resetTitleNames();
    withSlot.mockClear();
    getTitleNames(MAX_PENDING_REFRESH + 400, "movie");
    expect(withSlot).toHaveBeenCalledTimes(1);
  });
});
