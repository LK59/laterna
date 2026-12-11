import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * La route de recherche des répliques (DECISIONS.md §88) : session exigée, absente tant que
 * l'option est coupée ou l'index vide, films cachés par les tags bloqués retirés, borne par compte.
 */

const state = vi.hoisted(() => ({
  session: { jfId: "u1", u: "victor", role: "user" } as Record<string, unknown> | null,
  hasLines: true,
  blocked: [] as string[],
  visible: null as Set<string> | null | "unknown",
  refused: null as Response | null,
  search: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ verifySessionFull: async () => state.session }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/repliques/search", () => ({
  dialogueIndexHasLines: () => state.hasLines,
  searchDialogue: (...args: unknown[]) => state.search(...args),
}));
// La vue du compte (`accountViewOf`, audit du 10/12/2026) : ses tags bloqués, et ce que Jellyfin montre à
// un compte restreint (`visible`) ; la règle qui en décide (`hiddenByView`) est la vraie.
vi.mock("@/lib/blockedTags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/blockedTags")>()),
  accountViewOf: async () => ({ blocked: state.blocked, visible: state.visible }),
}));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: async () => state.refused }));
vi.mock("@/lib/server-cache", () => ({
  cachedJellyfinMoviesAdmin: async () => [
    { Id: "a".repeat(32), Tags: ["prive"] },
    { Id: "b".repeat(32), Tags: [] },
  ],
}));

import { GET } from "@/app/api/repliques/route";

function req(params: Record<string, string>): NextRequest {
  return {
    nextUrl: { searchParams: new URLSearchParams(params) },
    cookies: { get: () => ({ value: "tok" }) },
  } as unknown as NextRequest;
}

beforeEach(() => {
  state.session = { jfId: "u1", u: "victor", role: "user" };
  state.hasLines = true;
  state.blocked = [];
  state.visible = null;
  state.refused = null;
  state.search.mockReset();
  state.search.mockReturnValue({ terms: ["pere"], prefixes: [], films: [] });
  process.env.REPLIQUES_ENABLED = "true";
});

describe("GET /api/repliques", () => {
  it("exige une session", async () => {
    state.session = null;
    expect((await GET(req({ q: "je suis ton pere" }))).status).toBe(401);
  });

  it("n'existe pas tant que l'option est coupée ou l'index vide", async () => {
    delete process.env.REPLIQUES_ENABLED;
    expect(await (await GET(req({}))).json()).toEqual({ available: false });
    process.env.REPLIQUES_ENABLED = "true";
    state.hasLines = false;
    expect(await (await GET(req({ q: "je suis ton pere" }))).json()).toEqual({ available: false });
    expect(state.search).not.toHaveBeenCalled();
  });

  it("retire dans la requête les films que les tags bloqués cachent au compte", async () => {
    state.blocked = ["prive"];
    const res = await GET(req({ q: "je suis ton pere" }));
    expect(res.status).toBe(200);
    expect(state.search).toHaveBeenCalledWith("je suis ton pere", { hidden: ["a".repeat(32)] });
    // « Voir plus » sur un film caché : rien, sans même chercher.
    state.search.mockClear();
    const hidden = await (await GET(req({ q: "je suis", film: "a".repeat(32) }))).json();
    expect(hidden.films).toEqual([]);
    expect(state.search).not.toHaveBeenCalled();
  });

  // Audit de sécurité du 10/12/2026 (F71) : seuls les tags bloqués étaient retirés ; un compte limité par
  // bibliothèques ou contrôle parental lisait les répliques de films que le relais des sous-titres lui refuse.
  it("un compte restreint : les films que Jellyfin ne lui montre pas sont retirés", async () => {
    state.visible = new Set(["b".repeat(32)]);
    await GET(req({ q: "je suis ton pere" }));
    expect(state.search).toHaveBeenCalledWith("je suis ton pere", { hidden: ["a".repeat(32)] });
  });

  it("restreint, et Jellyfin muet sur ce qu'il voit : aucun film", async () => {
    state.visible = "unknown";
    await GET(req({ q: "je suis ton pere" }));
    expect(state.search).toHaveBeenCalledWith("je suis ton pere", { hidden: ["a".repeat(32), "b".repeat(32)] });
  });

  it("« voir plus » sur un film que Jellyfin refuse au compte : rien, sans chercher", async () => {
    state.refused = new Response(null, { status: 404 });
    const body = await (await GET(req({ q: "je suis", film: "b".repeat(32) }))).json();
    expect(body.films).toEqual([]);
    expect(state.search).not.toHaveBeenCalled();
  });

  it("refuse un identifiant de film mal formé", async () => {
    expect((await GET(req({ q: "je suis", film: "../x" }))).status).toBe(400);
  });

  it("borne à 120 recherches par minute et par compte", async () => {
    state.session = { jfId: "bavard", u: "bavard", role: "user" };
    let last = 200;
    for (let i = 0; i < 121; i++) last = (await GET(req({ q: `phrase ${i}` }))).status;
    expect(last).toBe(429);
  });

  // Audit du 10/12/2026, F74 (arbitrage A10 b) : sous la seule borne de 120, une question « mot rare + début de
  // mot » répétée tenait la boucle 13 à 20 s par minute et par compte.
  it("vingt recherches de répliques par minute et par compte : la vingt et unième répond 429 avec Retry-After, sans chercher", async () => {
    state.session = { jfId: "curieux", u: "curieux", role: "user" };
    // La question « la recherche existe-t-elle ? » (sans `q`) ne compte pas.
    for (let i = 0; i < 30; i++) expect((await GET(req({}))).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await GET(req({ q: `zebra thi ${i}` }))).status).toBe(200);
    state.search.mockClear();
    const refused = await GET(req({ q: "zebra thi" }));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ available: true, retryAfterS: expect.any(Number) });
    expect(state.search).not.toHaveBeenCalled();
    // Un autre compte n'en est pas gêné.
    state.session = { jfId: "voisin", u: "voisin", role: "user" };
    expect((await GET(req({ q: "zebra thi" }))).status).toBe(200);
  });

  // Arbitrage P4 : le temps de recherche d'un compte est borné, quel que soit leur nombre.
  it("au-delà de 3 s de recherche dans la minute, la suivante est refusée sans chercher", async () => {
    state.session = { jfId: "lent", u: "lent", role: "user" };
    let clock = 1_000_000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      state.search.mockImplementation(() => {
        clock += 1600;
        return { terms: [], prefixes: [], films: [] };
      });
      expect((await GET(req({ q: "thi a" }))).status).toBe(200);
      expect((await GET(req({ q: "thi b" }))).status).toBe(200);
      expect(state.search).toHaveBeenCalledTimes(2);
      const refused = await GET(req({ q: "thi c" }));
      expect(refused.status).toBe(429);
      expect(state.search).toHaveBeenCalledTimes(2);
      // Une recherche qui lève compte aussi son temps.
      state.session = { jfId: "lent2", u: "lent2", role: "user" };
      state.search.mockImplementation(() => {
        clock += 3100;
        throw new Error("fts5: syntax error");
      });
      expect((await GET(req({ q: "x" }))).status).toBe(200);
      expect((await GET(req({ q: "y" }))).status).toBe(429);
    } finally {
      now.mockRestore();
    }
  });
});
