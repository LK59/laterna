import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Ce que le client demande à Jellyfin pour « Vus », les favoris et « Reprendre » (24/12/2026). */
const asked: { url: URL; body: unknown }[] = [];
beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push({ url: new URL(url, "http://jf.test"), body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ Items: [] }), { headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const USER = "a".repeat(32);
const ITEM = "b".repeat(32);

describe("les listes d'un compte", () => {
  it("« Vus » et les favoris sont demandés en entier : 500 laissait des films vus dehors, retirés ensuite", async () => {
    const { jellyfin } = await import("@/lib/clients/jellyfin");
    await jellyfin.getPlayedItems(USER);
    await jellyfin.getFavorites(USER);
    expect(asked.map((a) => Number(a.url.searchParams.get("Limit")))).toEqual([20000, 20000]);
  });

  it("« Reprendre » : dix par défaut, davantage à qui le demande", async () => {
    const { jellyfin } = await import("@/lib/clients/jellyfin");
    await jellyfin.getResumeItems(USER);
    await jellyfin.getResumeItems(USER, 50);
    expect(asked.map((a) => a.url.searchParams.get("Limit"))).toEqual(["10", "50"]);
  });
});

describe("une position écrite avec la clé du serveur", () => {
  it("porte la date qu'on lui donne, sinon celle du moment", async () => {
    const { jellyfin } = await import("@/lib/clients/jellyfin");
    await jellyfin.savePositionAsAdmin(USER, ITEM, 10, new Date("2026-12-20T10:00:00Z"));
    const before = Date.now();
    await jellyfin.savePositionAsAdmin(USER, ITEM, 10);
    expect((asked[0].body as { LastPlayedDate: string }).LastPlayedDate).toBe("2026-12-20T10:00:00.000Z");
    expect(Date.parse((asked[1].body as { LastPlayedDate: string }).LastPlayedDate)).toBeGreaterThanOrEqual(before);
  });
});
