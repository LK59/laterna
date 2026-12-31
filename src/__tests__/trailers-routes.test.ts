import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const lab = vi.hoisted(() => ({
  role: "user" as string | null,
  hidden: false,
  enabled: true,
  facts: { start: 6, bars: 0.13 } as { start: number; bars: number } | null,
  gone: false,
  ensure: [] as string[],
  tool: [] as boolean[],
  cleared: 0,
}));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => (lab.role ? { role: lab.role, username: "x" } : null) }));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: async () => (lab.hidden ? new Response(null, { status: 204 }) : null) }));
vi.mock("@/lib/catalogueMembers", () => ({
  catalogueMembers: async () => ({ byJellyfinId: new Map([["a".repeat(32), { tmdbId: 27205, type: "movie" }]]) }),
}));
vi.mock("@/lib/titleNames", () => ({ getTitleExtras: () => ({ trailers: { fr: "YoHD9XEInc0", en: "YoHD9XEInc0" } }) }));
vi.mock("@/lib/config", async (original) => {
  const real = await original<typeof import("@/lib/config")>();
  return { ...real, config: new Proxy(real.config, { get: (c, k) => (k === "trailers" ? { enabled: lab.enabled } : Reflect.get(c, k)) }) };
});
vi.mock("@/lib/trailers/download", () => ({
  ensureTrailer: async (key: string) => (lab.ensure.push(key), lab.facts),
  trailerGone: () => lab.gone,
  downloadStatus: () => ({ active: 0, waiting: 0, last: null }),
  forgetFailures: vi.fn(),
}));
vi.mock("@/lib/trailers/files", () => ({
  serveTrailer: async (key: string, range: string | null, head: boolean) => Response.json({ key, range, head }),
  trailerStorage: async () => ({ count: 1, bytes: 10, free: 100 }),
  clearTrailers: async () => ++lab.cleared,
}));
vi.mock("@/lib/trailers/tool", () => ({
  refreshTool: async (adopt: boolean) => (lab.tool.push(adopt), adopt),
  toolStatus: async () => ({ version: "2026.12.12" }),
}));

const { GET: ready } = await import("@/app/api/cinema/trailer/[itemId]/ready/route");
const { GET: bytes } = await import("@/app/api/cinema/trailer/[itemId]/route");
const admin = await import("@/app/api/admin/trailers/route");

const FILM = "a".repeat(32);
const ask = (route: typeof ready, itemId: string, headers = {}) =>
  route(new NextRequest(`http://localhost/api/cinema/trailer/${itemId}`, { headers }), { params: Promise.resolve({ itemId }) });
const post = (body: unknown) => admin.POST(new NextRequest("http://localhost/api/admin/trailers", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  Object.assign(lab, { role: "user", hidden: false, enabled: true, facts: { start: 6, bars: 0.13 }, gone: false, ensure: [], tool: [], cleared: 0 });
});

describe("la bande-annonce d'un titre", () => {
  it("se prépare d'après le titre, et dit où la lire", async () => {
    expect(await (await ask(ready, FILM)).json()).toEqual({ state: "ready", src: `/api/cinema/trailer/${FILM}?v=YoHD9XEInc0`, start: 6, bars: 0.13 });
  });
  it("répond 200 quand elle ne se lit pas, et dit si la vidéo n'existe plus", async () => {
    lab.facts = null;
    lab.gone = true;
    const res = await ask(ready, FILM);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "unavailable", gone: true });
  });
  it("ne télécharge rien : option coupée, titre caché, inconnu, ou sans session", async () => {
    lab.enabled = false;
    expect(await (await ask(ready, FILM)).json()).toMatchObject({ state: "unavailable" });
    expect((await ask(bytes, FILM)).status).toBe(204);
    lab.enabled = true;
    lab.hidden = true;
    expect((await ask(ready, FILM)).status).toBe(204);
    lab.hidden = false;
    expect(await (await ask(ready, "b".repeat(32))).json()).toMatchObject({ state: "unavailable" });
    expect((await ask(ready, "../autre")).status).toBe(400);
    lab.role = null;
    expect((await ask(ready, FILM)).status).toBe(401);
    expect(lab.ensure).toEqual([]);
  });
  it("transmet la plage demandée", async () => {
    expect(await (await ask(bytes, FILM, { range: "bytes=0-1" })).json()).toEqual({ key: "YoHD9XEInc0", range: "bytes=0-1", head: false });
  });
});

describe("la page de gestion", () => {
  it("est à l'administrateur seul", async () => {
    expect((await admin.GET(new NextRequest("http://localhost/api/admin/trailers"))).status).toBe(403);
    expect((await post({ action: "clear" })).status).toBe(403);
    expect(lab.cleared).toBe(0);
  });
  it("vérifie, met à jour, efface, et refuse le reste", async () => {
    lab.role = "admin";
    await post({ action: "check" });
    await post({ action: "update" });
    expect(lab.tool).toEqual([false, true]);
    expect(await (await post({ action: "clear" })).json()).toMatchObject({ storage: { count: 1 }, tool: { version: "2026.12.12" } });
    expect(lab.cleared).toBe(1);
    expect((await post({ action: "rm -rf" })).status).toBe(400);
  });
});
