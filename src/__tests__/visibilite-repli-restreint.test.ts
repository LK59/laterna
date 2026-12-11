// Le repli de `hiddenTmdbKeysFor` pour un compte restreint (revue contradictoire du 11/12/2026, R2-I1).
// Banc repris de `visibilite-compte.test.ts`.
//
// - F4/F84 : le catalogue lisait le *premier* cookie `cine_session`, le proxy le *dernier* ; un compte
//   aux tags bloqués recevait le catalogue entier en doublant son cookie.
// - F16 : seuls les `BlockedTags` étaient appliqués ; un compte limité par bibliothèques, tags
//   autorisés ou contrôle parental voyait tout le catalogue.
// - F66/F67 : un refus 4xx après redémarrage rendait « aucun tag », et les copies sur disque (tags d'un
//   compte, index des titres étiquetés) n'étaient réécrites qu'au changement — le ménage de trente
//   jours de `kv_cache` les effaçait sous un processus qui dure.
// - F53/F54 : une série que Sonarr tient sans TMDB n'avait aucune clé que ses routes puissent demander.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Une base à part : ce fichier réécrit l'index commun (`blocked-tags:tmdb-index`), que
// `blocked-tags-hidden-restart.test.ts` lit aussi.
await vi.hoisted(async () => {
  const fsp = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  process.env.DATA_DIR = fsp.mkdtempSync(p.join(os.tmpdir(), "laterna-visibilite-repli-"));
});

vi.mock("@/lib/config", () => ({ config: { jellyfin: { url: "http://jellyfin.test:8096", apiKey: "k" }, accounts: { newBlockedTags: "" } } }));
const lists = vi.hoisted(() => ({
  movies: (): Promise<unknown[]> => Promise.resolve([]),
  series: (): Promise<unknown[]> => Promise.resolve([]),
  links: new Map<string, unknown>(),
}));
vi.mock("@/lib/server-cache", () => ({
  cachedJellyfinMoviesAdmin: () => lists.movies(),
  cachedJellyfinSeriesAdmin: () => lists.series(),
}));
vi.mock("@/lib/sonarrLink", () => ({ catalogueLinks: async () => lists.links }));

// Les comptes, par jeton de session.
const TAGS = "a".repeat(32); // tags bloqués, toutes les bibliothèques cochées une à une (le cas réel)
const FOLDERS = "b".repeat(32); // les séries seulement
const PARENTAL = "c".repeat(32); // une classification maximale
const OPEN = "d".repeat(32); // aucune restriction
const tokens: Record<string, string> = { "jeton-tags": TAGS, "jeton-dossiers": FOLDERS, "jeton-parental": PARENTAL, "jeton-libre": OPEN };
vi.mock("@/lib/session", () => ({
  verifySessionFull: async (token?: string) => (token && tokens[token] ? { u: token, role: "user", jfId: tokens[token], jti: token, exp: 0 } : null),
}));

import {
  blockedTagsOf,
  forgetBlockedTags,
  forgetTaggedIndex,
  hiddenTmdbKeysFor,
} from "@/lib/blockedTags";
import { kvCacheDb } from "@/lib/db";

// Les bibliothèques du serveur, écrites comme Jellyfin les écrit (tirets, majuscules) dans la politique.
const MOVIES_LIB = "11111111-1111-1111-1111-111111111111";
const TV_LIB = "22222222-2222-2222-2222-222222222222";
const BOOKS_LIB = "33333333-3333-3333-3333-333333333333";
const all = [MOVIES_LIB, TV_LIB, BOOKS_LIB];
const policies: Record<string, Record<string, unknown>> = {
  [TAGS]: { BlockedTags: ["Prive"], EnableAllFolders: false, EnabledFolders: all.map((f) => f.toUpperCase()) },
  [FOLDERS]: { BlockedTags: [], EnableAllFolders: false, EnabledFolders: [TV_LIB, BOOKS_LIB] },
  [PARENTAL]: { BlockedTags: [], EnableAllFolders: true, MaxParentalRating: 10 },
  [OPEN]: { BlockedTags: [], EnableAllFolders: true },
};
const M1 = "e1".repeat(16); // étiqueté « Prive »
const M2 = "e2".repeat(16);
const S1 = "f1".repeat(16);
const movies = [
  { Id: M1, Tags: ["Prive"], ProviderIds: { Tmdb: "100" } },
  { Id: M2, Tags: [], ProviderIds: { Tmdb: "200" } },
];
const series = [{ Id: S1, Tags: [], ProviderIds: { Tmdb: "300" } }];
/** Ce que Jellyfin montre à chaque compte restreint. */
const visibleTo: Record<string, string[]> = { [FOLDERS]: [S1], [PARENTAL]: [M2, S1] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let jellyfinUp = true;
let userItemsUp = true;
let slowItems = false;
const fetchMock = vi.fn(async (input: string | URL) => {
  const url = String(input);
  if (!jellyfinUp) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  if (url.endsWith("/Library/VirtualFolders")) {
    return json([
      { ItemId: MOVIES_LIB.replace(/-/g, ""), CollectionType: "movies" },
      { ItemId: TV_LIB.replace(/-/g, ""), CollectionType: "tvshows" },
      { ItemId: BOOKS_LIB.replace(/-/g, ""), CollectionType: "books" },
    ]);
  }
  const items = /\/Users\/([0-9a-f]{32})\/Items\?/.exec(url);
  if (items) {
    if (!userItemsUp) return new Response("oops", { status: 500 });
    if (slowItems) await new Promise((r) => setTimeout(r, 2500));
    return json({ Items: (visibleTo[items[1]] ?? []).map((Id) => ({ Id })) });
  }
  const user = /\/Users\/([0-9a-f]{32})$/.exec(url);
  if (user) return json({ Policy: policies[user[1]] ?? {} });
  return new Response("?", { status: 404 });
});

let now = Date.now();
beforeEach(() => {
  slowItems = false;
  now += 10 * 60_000;
  forgetBlockedTags();
  forgetTaggedIndex();
  jellyfinUp = true;
  userItemsUp = true;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  lists.movies = async () => movies;
  lists.series = async () => series;
  lists.links = new Map();
});
afterEach(() => vi.unstubAllGlobals());


describe("repli de hiddenTmdbKeysFor pour un compte restreint", () => {
  // Rouge avant : le repli ne regardait que la copie sur disque, écrite après un premier calcul réussi.
  it("vue qui tarde, politique restreinte connue en mémoire, aucune copie : le film qui lui est caché reste caché", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      slowItems = true;
      await blockedTagsOf(FOLDERS);
      expect(kvCacheDb.get(`blocked-tags:restricted:${FOLDERS}`)).toBeNull();
      const pending = hiddenTmdbKeysFor(FOLDERS);
      await vi.advanceTimersByTimeAsync(3000);
      expect([...(await pending)]).toContain("movie:200");
    } finally {
      vi.useRealTimers();
    }
  });

  it("témoin : même compte, vue rapide — seul le film hors de ses bibliothèques est caché", async () => {
    const hidden = await hiddenTmdbKeysFor(FOLDERS, now);
    expect([...hidden]).toContain("movie:200");
    expect([...hidden]).not.toContain("series:300");
  });

  // Rouge avant : chaque relecture de la vue (toutes les deux minutes) qui dépassait l'attente bornée
  // cachait toute la bibliothèque à la requête.
  it("une relecture lente de la vue sert la liste connue au lieu de tout cacher", async () => {
    const t0 = now;
    await hiddenTmdbKeysFor(FOLDERS, t0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      slowItems = true;
      const pending = hiddenTmdbKeysFor(FOLDERS, t0 + 3 * 60_000);
      await vi.advanceTimersByTimeAsync(3000);
      const hidden = await pending;
      expect([...hidden]).toContain("movie:200");
      expect([...hidden]).not.toContain("series:300");
    } finally {
      vi.useRealTimers();
    }
  });

  it("un compte redevenu libre perd sa copie restreinte", async () => {
    await hiddenTmdbKeysFor(FOLDERS, now);
    expect(kvCacheDb.get(`blocked-tags:restricted:${FOLDERS}`)).not.toBeNull();
    const before = policies[FOLDERS];
    policies[FOLDERS] = { BlockedTags: [], EnableAllFolders: true };
    try {
      forgetBlockedTags();
      expect([...(await hiddenTmdbKeysFor(FOLDERS, now + 60_000))]).toEqual([]);
      expect(kvCacheDb.get(`blocked-tags:restricted:${FOLDERS}`)).toBeNull();
    } finally {
      policies[FOLDERS] = before;
    }
  });
});
