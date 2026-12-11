import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `upgraded` (title-art.ts) et `LruMap` / `LruSet` : bornés (audit F28, 11/12/2026). L'ensemble des
 * visuels vérifiés gardait une clé par identifiant TMDB jamais demandé, jusqu'au redémarrage.
 */

const mockGetMovieImages = vi.fn(async () => ({ logos: [], posters: [] }));
vi.mock("@/lib/clients/tmdb", () => ({
  tmdb: { isEnabled: () => true, getMovieImages: () => mockGetMovieImages(), getTvImages: () => mockGetMovieImages() },
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
}));
vi.mock("@/lib/server-cache", () => ({
  withPersistentCache: (_k: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/logoLuminance", () => ({
  logoIsDark: async () => false,
  logoLook: async () => ({ dark: false, saturation: 0 }),
}));
const mockKvGet = vi.fn((_key: string): { value: unknown; fetchedAt: number } | null => null);
vi.mock("@/lib/db", () => ({ kvCacheDb: { get: (key: string) => mockKvGet(key) } }));

import { getTitleArt } from "@/lib/title-art";
import { LruMap, LruSet, PER_TITLE_MEMORY_MAX } from "@/lib/lruMap";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getTitleArt — visuels vérifiés bornés", () => {
  it("vérifie la clé v4 une fois par titre, et de nouveau une fois le titre sorti de la borne", async () => {
    const v4 = (id: number) => `tmdb:art:v4:movie:${id}`;
    const checks = (id: number) => mockKvGet.mock.calls.filter(([k]) => k === v4(id)).length;
    await getTitleArt(1, "movie");
    await getTitleArt(1, "movie");
    expect(checks(1)).toBe(1);
    for (let id = 2; id <= PER_TITLE_MEMORY_MAX + 1; id++) await getTitleArt(id, "movie");
    mockKvGet.mockClear();
    await getTitleArt(PER_TITLE_MEMORY_MAX + 1, "movie");
    expect(checks(PER_TITLE_MEMORY_MAX + 1)).toBe(0);
    await getTitleArt(1, "movie");
    expect(checks(1)).toBe(1);
  });
});

describe("LruMap / LruSet", () => {
  it("LruMap lâche la moins récemment servie, et `get` remonte l'entrée", () => {
    const m = new LruMap<string, number>(2);
    m.set("a", 1).set("b", 2);
    expect(m.get("a")).toBe(1);
    m.set("c", 3);
    expect([...m.keys()]).toEqual(["a", "c"]);
    expect(m.has("b")).toBe(false);
    expect(m.get("absent")).toBeUndefined();
    // Une valeur `undefined` rangée reste une entrée, et réécrire une clé ne grossit rien.
    const u = new LruMap<string, number | undefined>(2);
    u.set("x", undefined).set("x", undefined);
    expect(u.size).toBe(1);
    expect(u.has("x")).toBe(true);
  });

  it("LruSet lâche la plus anciennement ajoutée", () => {
    const s = new LruSet<string>(2);
    s.add("a").add("b").add("a").add("c");
    expect([...s]).toEqual(["a", "c"]);
  });

  it("refuse une borne qui n'en est pas une", () => {
    expect(() => new LruMap(0)).toThrow();
    expect(() => new LruSet(1.5)).toThrow();
  });
});
