// La vue d'un compte — « ce compte voit-il ce titre ? » — audit de sécurité du 10/12/2026 (lot L2).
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
  process.env.DATA_DIR = fsp.mkdtempSync(p.join(os.tmpdir(), "laterna-visibilite-"));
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
  CatalogueSessionError,
  blockedTagsOf,
  forgetBlockedTags,
  forgetTaggedIndex,
  hiddenForRequest,
  hiddenTmdbKeysFor,
  requestJfId,
} from "@/lib/blockedTags";
import { kvCacheDb } from "@/lib/db";
import { UpstreamUnreachableError } from "@/lib/http";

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
    return json({ Items: (visibleTo[items[1]] ?? []).map((Id) => ({ Id })) });
  }
  const user = /\/Users\/([0-9a-f]{32})$/.exec(url);
  if (user) return json({ Policy: policies[user[1]] ?? {} });
  return new Response("?", { status: 404 });
});

let now = Date.now();
beforeEach(() => {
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

/** Le catalogue tel que les routes le passent : identifiant de fiche, tags, élément Jellyfin. */
const catalogue = [
  { id: 1, tags: movies[0].Tags, itemId: M1 },
  { id: 2, tags: movies[1].Tags, itemId: M2 },
  { id: 3, tags: series[0].Tags, itemId: S1 },
];
const req = (cookie?: string) => new Request("https://cine.example/api/cinema/movies", { headers: cookie ? { cookie } : {} });
const hiddenOf = (r: Request) => hiddenForRequest(r, catalogue, (x) => x.tags, (x) => x.id, (x) => x.itemId);

describe("F4 — le catalogue lit la session comme le proxy", () => {
  it("deux cookies `cine_session` : le dernier, celui que le proxy a validé — le titre réservé reste caché", async () => {
    const { hidden, jfId } = await hiddenOf(req("cine_session=nimporte; cine_session=jeton-tags"));
    expect(jfId).toBe(TAGS);
    expect([...hidden]).toEqual([1]);
    expect(await requestJfId(req("cine_session=nimporte; cine_session=jeton-tags"))).toBe(TAGS);
  });

  it("le même résultat que l'analyseur de Next, quelle que soit la forme de l'en-tête", async () => {
    const { NextRequest } = await import("next/server");
    for (const cookie of ["cine_session=jeton-tags", "a=1;cine_session=nimporte;  cine_session=jeton-tags", "cine_session=jeton-tags; cine_session=%E0%A4%A"]) {
      const expected = new NextRequest("https://cine.example/", { headers: { cookie } }).cookies.get("cine_session")?.value;
      expect(await requestJfId(req(cookie))).toBe(expected ? (tokens[expected] ?? null) : null);
    }
  });

  it("un cookie présenté qui ne se vérifie plus : jamais le catalogue entier", async () => {
    await expect(hiddenOf(req("cine_session=revoque"))).rejects.toBeInstanceOf(CatalogueSessionError);
  });

  it("sans cookie (le préchauffage du serveur) : rien n'est retiré, comme avant", async () => {
    const { hidden, signature, jfId } = await hiddenOf(req());
    expect(hidden.size).toBe(0);
    expect(signature).toBe("");
    expect(jfId).toBeNull();
  });
});

describe("F16 — la politique Jellyfin du compte, au-delà des tags bloqués", () => {
  it("un compte limité à certaines bibliothèques ne reçoit que ce que Jellyfin lui montre", async () => {
    const { hidden, signature } = await hiddenOf(req("cine_session=jeton-dossiers"));
    expect([...hidden].sort()).toEqual([1, 2]);
    // Sa propre réponse préparée : sa liste n'est qu'à lui.
    expect(signature).toContain(`compte:${FOLDERS}`);
  });

  it("un compte au contrôle parental, de même", async () => {
    const { hidden } = await hiddenOf(req("cine_session=jeton-parental"));
    expect([...hidden]).toEqual([1]);
  });

  it("toutes les bibliothèques cochées une à une (les comptes d'aujourd'hui) : ses tags seuls, sans question de plus", async () => {
    const { hidden, signature } = await hiddenOf(req("cine_session=jeton-tags"));
    expect([...hidden]).toEqual([1]);
    expect(signature).toBe("prive");
    expect(fetchMock.mock.calls.map(([u]) => String(u)).some((u) => u.includes("/Items?"))).toBe(false);
  });

  it("un compte sans restriction : rien de retiré, aucune liste demandée", async () => {
    const { hidden, signature } = await hiddenOf(req("cine_session=jeton-libre"));
    expect(hidden.size).toBe(0);
    expect(signature).toBe("");
    expect(fetchMock.mock.calls.map(([u]) => String(u)).some((u) => u.includes("/Items?") || u.includes("VirtualFolders"))).toBe(false);
  });

  it("restreint, et Jellyfin ne dit pas ce qu'il voit : une panne nommée (la copie de secours du compte), jamais tout", async () => {
    userItemsUp = false;
    await expect(hiddenOf(req("cine_session=jeton-dossiers"))).rejects.toBeInstanceOf(UpstreamUnreachableError);
  });

  it("les clés TMDB aussi : la recherche, la découverte et les fiches cachent les mêmes titres", async () => {
    const keys = await hiddenTmdbKeysFor(FOLDERS, now);
    expect([...keys].sort()).toEqual(["movie:100", "movie:200"]);
    // Redémarré pendant une panne : sa dernière liste, gardée sur disque.
    forgetBlockedTags();
    forgetTaggedIndex();
    jellyfinUp = false;
    lists.movies = () => Promise.reject(new TypeError("fetch failed"));
    lists.series = () => Promise.reject(new TypeError("fetch failed"));
    expect([...(await hiddenTmdbKeysFor(FOLDERS, now + 10 * 60_000))].sort()).toEqual(["movie:100", "movie:200"]);
  });

  // 24/12/2026 : la copie d'une bibliothèque interdite emportait la clé du film, et sa fiche répondait
  // « introuvable » à un compte qui l'a dans son catalogue.
  it("le même film en deux copies, l'une interdite : ses clés restent, sauf si la visible n'est pas celle du catalogue", async () => {
    const COPY = "e3".repeat(16);
    lists.movies = async () => [...movies, { Id: COPY, Tags: [], ProviderIds: { Tmdb: "200" } }];
    lists.links = new Map([[M2, { type: "movie", catalogueId: 2, tmdbId: 200 }]]);
    const parental = await hiddenTmdbKeysFor(PARENTAL, now); // voit M2, pas la copie
    expect(parental.has("movie:200")).toBe(false);
    expect(parental.has("movie:100")).toBe(true);

    // La copie visible n'est pas celle du catalogue : la carte est cachée, la clé aussi.
    lists.links = new Map([[COPY, { type: "movie", catalogueId: 2, tmdbId: 200 }]]);
    expect((await hiddenTmdbKeysFor(PARENTAL, now)).has("movie:200")).toBe(true);
  });

  it("une copie visible que Jellyfin prend pour un autre titre ne rend pas cet autre titre", async () => {
    // M2 est « 200 » au catalogue, mais Jellyfin le croit « 100 », qui est caché.
    lists.movies = async () => [movies[0], { ...movies[1], ProviderIds: { Tmdb: "100" } }];
    lists.links = new Map([[M2, { type: "movie", catalogueId: 2, tmdbId: 200 }]]);
    expect((await hiddenTmdbKeysFor(PARENTAL, now)).has("movie:100")).toBe(true);
  });

  it("restreint, listes là mais vue inconnue : tout le catalogue caché", async () => {
    userItemsUp = false;
    expect([...(await hiddenTmdbKeysFor(FOLDERS, now))].sort()).toEqual(["movie:100", "movie:200", "series:300"]);
  });

  it("un compte libre garde une recherche entière", async () => {
    expect((await hiddenTmdbKeysFor(OPEN, now)).size).toBe(0);
  });
});

describe("F66/F67 — les tags et l'index gardés pour une panne", () => {
  it("un refus 4xx après un redémarrage : la copie sur disque, pas « aucun tag »", async () => {
    expect(await blockedTagsOf(TAGS, now)).toEqual(["prive"]);
    forgetBlockedTags();
    fetchMock.mockImplementationOnce(async () => new Response("forbidden", { status: 403 }));
    expect(await blockedTagsOf(TAGS, now + 10 * 60_000)).toEqual(["prive"]);
  });

  it("la copie d'un compte est réécrite une fois par jour, même inchangée : le ménage de trente jours ne l'efface pas", async () => {
    await blockedTagsOf(TAGS, now);
    expect(kvCacheDb.get(`blocked-tags:${TAGS}`)?.fetchedAt).toBe(now);
    await blockedTagsOf(TAGS, now + 10 * 60_000);
    expect(kvCacheDb.get(`blocked-tags:${TAGS}`)?.fetchedAt).toBe(now); // pas une écriture par lecture
    await blockedTagsOf(TAGS, now + 25 * 3600_000);
    expect(kvCacheDb.get(`blocked-tags:${TAGS}`)?.fetchedAt).toBe(now + 25 * 3600_000);
  });

  it("l'index des titres étiquetés, de même", async () => {
    await hiddenTmdbKeysFor(TAGS, now);
    expect(kvCacheDb.get("blocked-tags:tmdb-index")?.fetchedAt).toBe(now);
    await hiddenTmdbKeysFor(TAGS, now + 10 * 60_000);
    expect(kvCacheDb.get("blocked-tags:tmdb-index")?.fetchedAt).toBe(now);
    await hiddenTmdbKeysFor(TAGS, now + 25 * 3600_000);
    expect(kvCacheDb.get("blocked-tags:tmdb-index")?.fetchedAt).toBe(now + 25 * 3600_000);
  });
});

describe("F53/F54 — un titre caché l'est aussi par sa fiche", () => {
  it("une série que Sonarr tient sans TMDB : sa fiche (`fiche:series:<id Sonarr>`) est dans l'ensemble", async () => {
    lists.series = async () => [{ Id: S1, Tags: ["Prive"], ProviderIds: {} }];
    lists.links = new Map([[S1, { type: "series", catalogueId: 12, tmdbId: null, source: "sonarr" }]]);
    const keys = await hiddenTmdbKeysFor(TAGS, now);
    expect(keys.has("fiche:series:12")).toBe(true);
    // Et la même clé après un redémarrage pendant une panne, par l'index gardé.
    forgetBlockedTags();
    forgetTaggedIndex();
    jellyfinUp = false;
    lists.movies = () => Promise.reject(new TypeError("fetch failed"));
    lists.series = () => Promise.reject(new TypeError("fetch failed"));
    expect((await hiddenTmdbKeysFor(TAGS, now + 10 * 60_000)).has("fiche:series:12")).toBe(true);
  });
});
