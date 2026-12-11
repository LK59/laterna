import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Favori et « vu » écrivent chez Jellyfin avec la clé d'administration, pour n'importe quel identifiant
 * qu'on leur donne (constat N1, remédiation de l'audit du 10/12/2026 — même famille que F10). Sans
 * contrôle, un compte pouvait viser un titre que ses tags bloqués ou sa politique lui cachent : la
 * réponse (200, ou 502 quand l'élément n'existe pas) disait si le titre était dans la bibliothèque, et
 * l'état du titre caché changeait. Les deux routes demandent désormais `assertVisible`, comme le flux,
 * le cadre ou le fichier hors ligne ; un titre caché se comporte en tout point comme un titre absent.
 */

const ID = "0123456789abcdef0123456789abcdef";
const jf = vi.hoisted(() => ({ markFavorite: vi.fn(), unmarkFavorite: vi.fn(), markPlayed: vi.fn(), markUnplayed: vi.fn() }));
const verdict = vi.hoisted(() => ({ value: null as null | number }));
const asked = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: jf }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/server-cache", () => ({ invalidateKey: vi.fn() }));
vi.mock("@/lib/session", () => ({
  verifySessionFull: async () => ({ u: "compte", role: "user", jfId: "jf-1", jti: "j1" }),
}));
vi.mock("@/lib/watched", () => ({ libraryIndex: async () => null }));
vi.mock("@/lib/db", () => ({ watchedDb: { get: vi.fn(), upsert: vi.fn(), remove: vi.fn() } }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/itemVisibility", () => ({
  assertVisible: async (...a: unknown[]) => {
    asked.calls.push(a);
    return verdict.value === null ? null : new NextResponse(null, { status: verdict.value });
  },
}));

function fakeReq(body: unknown): NextRequest {
  return { cookies: { get: () => ({ value: "t" }) }, json: async () => body } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  verdict.value = null;
  asked.calls = [];
});

describe("favori et vu : un titre caché au compte n'est ni touché ni trahi", () => {
  it("favori : un titre caché répond 404 sans écrire chez Jellyfin", async () => {
    verdict.value = 404;
    const { POST } = await import("@/app/api/jellyfin/favorite/route");
    const res = await POST(fakeReq({ itemId: ID, favorite: true }));
    expect(res.status).toBe(404);
    expect(jf.markFavorite).not.toHaveBeenCalled();
    expect(asked.calls[0]?.[1]).toBe(ID);
  });

  it("vu : un titre caché répond 404 sans écrire chez Jellyfin", async () => {
    verdict.value = 404;
    const { POST } = await import("@/app/api/jellyfin/played/route");
    const res = await POST(fakeReq({ itemId: ID, played: true }));
    expect(res.status).toBe(404);
    expect(jf.markPlayed).not.toHaveBeenCalled();
  });

  it("Jellyfin injoignable pour la vérification : rien n'est écrit (une panne n'ouvre jamais l'accès)", async () => {
    verdict.value = 503;
    const { POST } = await import("@/app/api/jellyfin/favorite/route");
    const res = await POST(fakeReq({ itemId: ID, favorite: false }));
    expect(res.status).toBe(503);
    expect(jf.unmarkFavorite).not.toHaveBeenCalled();
  });

  it("un titre visible s'écrit comme avant", async () => {
    const fav = await import("@/app/api/jellyfin/favorite/route");
    expect((await fav.POST(fakeReq({ itemId: ID, favorite: true }))).status).toBe(200);
    expect(jf.markFavorite).toHaveBeenCalledWith("jf-1", ID);
    const played = await import("@/app/api/jellyfin/played/route");
    expect((await played.POST(fakeReq({ itemId: ID, played: false }))).status).toBe(200);
    expect(jf.markUnplayed).toHaveBeenCalledWith("jf-1", ID);
  });

  it("un identifiant invalide est refusé avant toute question à Jellyfin", async () => {
    const { POST } = await import("@/app/api/jellyfin/favorite/route");
    expect((await POST(fakeReq({ itemId: "../x", favorite: true }))).status).toBe(400);
    expect(asked.calls).toHaveLength(0);
  });
});
