import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Ce qu'une erreur amont laisse voir à un compte ordinaire (audit Claude Security du 10/12/2026, F65).
 *
 * `fetchJson` construit ses erreurs avec ce que l'amont a dit — « 404 Not Found: <300 octets du corps> »,
 * ou « jellyfin:8096 ne répond pas (ECONNREFUSED) » — et `withErrorHandling` comme quatre routes
 * ouvertes à tous les comptes (favori, vu, reprise, épisodes) les renvoyaient telles quelles : l'adresse
 * interne d'un service et le corps de ses réponses parvenaient à n'importe quel compte du foyer. Un
 * administrateur garde le texte entier (ses pages de gestion s'en servent pour diagnostiquer) ; les
 * autres reçoivent une phrase fixe, le statut et le code ; le journal garde tout.
 */

vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
const role = vi.hoisted(() => ({ value: null as null | "admin" | "user" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (role.value ? { value: "jeton" } : undefined) }),
}));
vi.mock("@/lib/session", () => ({
  verifySessionFull: async (token?: string) => (token && role.value ? { u: "compte", role: role.value } : null),
}));

beforeEach(() => {
  role.value = "user";
});

async function load() {
  const helpers = await import("@/lib/api-helpers");
  const http = await import("@/lib/http");
  return { ...helpers, ...http };
}

describe("withErrorHandling — erreurs amont et compte ordinaire", () => {
  it("ne renvoie ni l'hôte ni le détail réseau d'un service injoignable", async () => {
    const { withErrorHandling, UpstreamUnreachableError, UPSTREAM_UNREACHABLE } = await load();
    const res = await withErrorHandling(async () => {
      throw new UpstreamUnreachableError("jellyfin:8096 ne répond pas (ECONNREFUSED)", "ECONNREFUSED", "jellyfin:8096");
    });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.code).toBe(UPSTREAM_UNREACHABLE);
    expect(JSON.stringify(body)).not.toMatch(/jellyfin:8096|ECONNREFUSED/);
  });

  it("ne renvoie pas le corps d'une réponse d'erreur amont, mais garde son statut", async () => {
    const { withErrorHandling, HttpError } = await load();
    const res = await withErrorHandling(async () => {
      throw new HttpError("500 Internal Server Error: System.Exception at /srv/jellyfin/Program.cs", 500);
    });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/System\.Exception|Program\.cs/);
  });

  it("garde le message d'un refus nommé par la route (HttpError avec un code)", async () => {
    const { withErrorHandling, HttpError } = await load();
    const res = await withErrorHandling(async () => {
      throw new HttpError("Jellyseerr ne reconnaît pas encore ce compte.", 503, "request_identity_pending");
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Jellyseerr ne reconnaît pas encore ce compte.", code: "request_identity_pending" });
  });

  it("sans session lisible (hors requête), répond comme à un compte ordinaire", async () => {
    role.value = null;
    const { withErrorHandling, HttpError } = await load();
    const res = await withErrorHandling(async () => {
      throw new HttpError("404 Not Found: corps amont", 404);
    });
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain("corps amont");
  });
});

describe("withErrorHandling — administrateur", () => {
  it("garde le texte entier de l'amont pour les pages de gestion", async () => {
    role.value = "admin";
    const { withErrorHandling, HttpError, UpstreamUnreachableError } = await load();
    const a = await withErrorHandling(async () => {
      throw new HttpError("400 Bad Request: This movie has already been added", 400);
    });
    expect((await a.json()).error).toBe("400 Bad Request: This movie has already been added");
    const b = await withErrorHandling(async () => {
      throw new UpstreamUnreachableError("radarr:7878 ne répond pas (ECONNREFUSED)", "ECONNREFUSED", "radarr:7878");
    });
    expect((await b.json()).error).toBe("radarr:7878 ne répond pas (ECONNREFUSED)");
  });
});

describe("upstreamErrorResponse — routes qui gardent leur propre statut", () => {
  it("impose le statut demandé et masque l'amont pour un compte ordinaire", async () => {
    const { upstreamErrorResponse, UpstreamUnreachableError } = await load();
    const res = await upstreamErrorResponse(
      new UpstreamUnreachableError("jellyfin:8096 ne répond pas (hors ligne depuis 02:10 — ECONNREFUSED)", "ECONNREFUSED", "jellyfin:8096"),
      "jellyfin-favorite",
      { status: 502 },
    );
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toMatch(/jellyfin:8096|ECONNREFUSED/);
  });
});

describe("upstreamFailure — catalogue, reprise, fiches, lien de partage (24/12/2026)", () => {
  it("masque l'amont pour un compte ordinaire, garde 502 et le code", async () => {
    const { UpstreamUnreachableError, HttpError, UPSTREAM_UNREACHABLE } = await load();
    const { upstreamFailure } = await import("@/lib/upstreamResponse");
    const down = await upstreamFailure(new UpstreamUnreachableError("jellyfin:8096 ne répond pas (ECONNREFUSED)", "ECONNREFUSED", "jellyfin:8096"), "resume");
    expect(down.status).toBe(502);
    const body = await down.json();
    expect(body.code).toBe(UPSTREAM_UNREACHABLE);
    expect(JSON.stringify(body)).not.toMatch(/jellyfin:8096|ECONNREFUSED/);
    // Un 404 de l'amont reste un 502 ici : le lecteur et le pare-feu ne doivent pas voir changer le statut.
    const refused = await upstreamFailure(new HttpError("404 Not Found: corps amont", 404), "resume");
    expect(refused.status).toBe(502);
    expect(JSON.stringify(await refused.json())).not.toContain("corps amont");
  });
});
