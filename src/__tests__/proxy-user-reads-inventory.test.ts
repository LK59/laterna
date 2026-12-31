import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";

// L'inventaire des lectures d'un compte ordinaire (revue externe du 30/11/2026).
//
// La porte (`src/proxy.ts`) laisse tout GET à un `user`, sauf ce que `ADMIN_ONLY_READS` retient. Une
// route de lecture ajoutée sans y penser est donc ouverte à tous — c'est ainsi que les listes
// Radarr/Sonarr de la gestion ont porté jusqu'au 08/10/2026 des titres que les tags bloqués d'un
// compte lui cachent (DECISIONS.md §54). Les liens de partage ont leur inventaire fermé
// (`share-gate.test.ts`) ; les comptes ordinaires n'en avaient aucun.
//
// Ce test ne change rien à la porte : il interroge le vrai `proxy()` avec une session `user` pour
// chaque route qui exporte GET ou HEAD, et exige que chaque lecture qu'elle laisse passer figure
// dans `OUVERTES_AUX_COMPTES` ci-dessous. Une nouvelle route de lecture fait donc échouer la suite
// tant que quelqu'un n'a pas décidé : l'ajouter ici (le cinéma la lit, et elle retire elle-même ce
// que le compte ne doit pas voir), ou la fermer dans `ADMIN_ONLY_READS`. Une entrée devenue
// réservée ou disparue fait échouer aussi, pour que la liste reste vraie.
//
// Une route listée ici peut encore refuser elle-même (`adminOnly`, une fonction coupée) : ce test
// dit ce que la porte laisse passer, pas ce que la route répond.

vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => false,
  refreshSessionToken: async () => "renouvelé",
}));
vi.mock("@/lib/db", () => ({ sessionDb: { touch: vi.fn() } }));
const mockVerify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => mockVerify(...a) }));

function req(method: string, pathname: string): NextRequest {
  const url = new URL(`https://cine.example${pathname}`);
  return { nextUrl: url, url: url.toString(), method, headers: new Headers(), cookies: { get: () => ({ value: "t" }) } } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockVerify.mockResolvedValue({ u: "compte", jfUser: "compte", role: "user", jti: "j" });
});

/** Chaque route qui exporte GET ou HEAD : son modèle (`/api/x/[id]`) et une adresse d'exemple. */
function readRoutes(): { template: string; sample: string }[] {
  const root = path.join(process.cwd(), "src/app/api");
  const out: { template: string; sample: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "route.ts") {
        const source = fs.readFileSync(full, "utf8");
        if (!/export\s+(?:async\s+function|const|function)\s+(GET|HEAD)\b/.test(source)) continue;
        const rel = path.relative(root, path.dirname(full)).split(path.sep).filter((s) => s && !/^\(.*\)$/.test(s));
        const template = `/api/${rel.join("/")}`;
        const sample = `/api/${rel.map((s) => (s.startsWith("[[...") || s.startsWith("[...") ? "a/b" : s.startsWith("[") ? "x1" : s)).join("/")}`;
        out.push({ template, sample });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.template.localeCompare(b.template));
}

/**
 * Les lectures qu'un compte ordinaire peut faire, revues le 30/11/2026. Une ligne par route, son
 * modèle tel que le dossier l'écrit.
 */
const OUVERTES_AUX_COMPTES: string[] = [
  "/api/admin/activity",
  "/api/admin/activity/accounts/[id]",
  "/api/admin/activity/logs",
  "/api/admin/activity/logs/line",
  "/api/admin/activity/period",
  "/api/admin/activity/reports",
  "/api/admin/activity/seances/[id]",
  "/api/admin/login-background",
  "/api/admin/onboarding",
  "/api/admin/streamdeck/tokens",
  "/api/auth/me",
  "/api/auth/sessions",
  "/api/books",
  "/api/books/[id]",
  "/api/books/[id]/bookmarks",
  "/api/books/[id]/cover",
  "/api/books/[id]/file",
  "/api/books/[id]/progress",
  "/api/books/facets",
  "/api/books/home",
  "/api/books/list",
  "/api/books/me",
  "/api/books/reader-prefs",
  "/api/books/requests",
  "/api/books/search",
  "/api/cinema/ask/[itemId]",
  "/api/cinema/hero/[type]/[tmdbId]",
  "/api/cinema/movies",
  "/api/cinema/next-up",
  "/api/cinema/progress/[itemId]",
  "/api/cinema/recaps",
  "/api/cinema/series",
  "/api/cinema/series/[jellyfinId]/episodes",
  // Les bandes-annonces (§218) : les trois routes demandent `assertVisible` pour le titre.
  "/api/cinema/trailer/[itemId]",
  "/api/cinema/trailer/[itemId]/ready",
  "/api/cinema/trailer/[itemId]/subtitles",
  "/api/config/public",
  "/api/immersion/[...path]",
  "/api/jellyfin/chapters",
  "/api/jellyfin/direct/[itemId]",
  "/api/jellyfin/image",
  "/api/jellyfin/playback",
  "/api/jellyfin/playback-state/[itemId]",
  "/api/jellyfin/resume",
  "/api/jellyfin/sessions",
  "/api/jellyfin/stream/[itemId]/[...path]",
  "/api/jellyfin/stream/subtitle/[itemId]",
  "/api/jellyfin/streams/[itemId]",
  "/api/jellyfin/trickplay/info",
  "/api/jellyfin/trickplay/tile",
  "/api/jellyseerr/media",
  "/api/jellyseerr/my-requests",
  "/api/jellyseerr/requests",
  "/api/lab/offline-samples",
  "/api/lab/offline-samples/[file]",
  "/api/login-background",
  "/api/lumen/[...path]",
  "/api/maintenance",
  "/api/mdblist/[imdbId]",
  "/api/notifications/settings",
  "/api/offline/details/[itemId]",
  "/api/offline/jobs/[jobId]",
  "/api/offline/jobs/[jobId]/file",
  "/api/offline/jobs/[jobId]/index",
  "/api/offline/subtitles/[itemId]",
  "/api/onboarding",
  "/api/ping",
  "/api/pip-test/[...path]",
  "/api/player/account/preferences",
  "/api/player/bench",
  "/api/player/bench/plan",
  "/api/player/cast",
  "/api/player/discover",
  "/api/player/download/[itemId]",
  "/api/player/frame/[itemId]",
  "/api/player/item/[itemId]",
  "/api/player/lists",
  "/api/player/requests",
  "/api/player/resume-thresholds",
  "/api/player/series/[sonarrId]/missing",
  "/api/player/title/[type]/[tmdbId]",
  "/api/player/xray/[itemId]",
  "/api/push/vapid-key",
  "/api/quiz/image",
  "/api/quiz/stats",
  "/api/radarr/movies/[id]/info",
  "/api/release-notes",
  "/api/repliques",
  "/api/reports",
  "/api/reports/[id]",
  "/api/reports/[id]/images/[imageId]",
  "/api/reports/unread",
  "/api/salons/avatar",
  "/api/salons/pass",
  "/api/search",
  "/api/search/describe",
  "/api/setup/status",
  "/api/share/title",
  "/api/sonarr/series/[id]/info",
  "/api/status/public",
  "/api/streamdeck/image",
  "/api/streamdeck/plays",
  "/api/subtitle-gen/files/[file]",
  "/api/subtitle-gen/options",
  "/api/tmdb/collection/[id]",
  "/api/tmdb/person/[id]",
  "/api/tmdb/person/[id]/enriched",
  "/api/tmdb/person/[id]/photos",
  "/api/user/preferences",
  "/api/version",
  "/api/watchlist",
  "/api/watchlist/bulk-status",
  "/api/watchlist/item",
];

describe("proxy — inventaire des lectures d'un compte ordinaire", () => {
  it("parcourt bien toutes les routes de lecture", () => {
    expect(readRoutes().length).toBeGreaterThan(150);
  });

  it("chaque lecture que la porte laisse à un `user` est inventoriée, et rien d'autre", async () => {
    const { proxy } = await import("@/proxy");
    const ouvertes: string[] = [];
    for (const route of readRoutes()) {
      const res = await proxy(req("GET", route.sample));
      if (res.status !== 403) ouvertes.push(route.template);
    }
    const nonInventoriees = ouvertes.filter((t) => !OUVERTES_AUX_COMPTES.includes(t));
    const plusOuvertes = OUVERTES_AUX_COMPTES.filter((t) => !ouvertes.includes(t));
    expect(nonInventoriees, "lecture ouverte à tout compte sans décision : l'inventorier ici ou la fermer dans ADMIN_ONLY_READS").toEqual([]);
    expect(plusOuvertes, "entrée réservée ou disparue : la retirer de l'inventaire").toEqual([]);
  });

  it("une route `/api/admin/…` que la porte laisse passer se garde elle-même", () => {
    // La porte ne retient pas tout `/api/admin/` : l'activité, les jetons du Stream Deck, l'accueil
    // vérifient le rôle dans la route (`adminOnly`). Sans ce contrôle, une telle route serait ouverte
    // à tout compte par son seul nom de dossier.
    for (const template of OUVERTES_AUX_COMPTES.filter((t) => t.startsWith("/api/admin/"))) {
      const source = fs.readFileSync(path.join(process.cwd(), "src/app", template, "route.ts"), "utf8");
      expect(/adminOnly|role !== "admin"|role === "admin"/.test(source), template).toBe(true);
    }
  });

  it("la même décision vaut en HEAD", async () => {
    const { proxy } = await import("@/proxy");
    for (const route of readRoutes()) {
      const get = (await proxy(req("GET", route.sample))).status === 403;
      const head = (await proxy(req("HEAD", route.sample))).status === 403;
      expect(head, route.template).toBe(get);
    }
  });
});
