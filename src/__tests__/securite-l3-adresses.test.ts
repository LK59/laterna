import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * L'adresse de la connexion, l'optimiseur d'images et les lectures qui agissent (remédiation du
 * 11/12/2026, F39, F41, F55, F60, F81).
 */

vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => false,
  refreshSessionToken: async () => "renouvelé",
}));
vi.mock("@/lib/db", () => ({ sessionDb: { touch: vi.fn() } }));
const mockVerify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => mockVerify(...a) }));

const h = (map: Record<string, string>) => ({ get: (name: string) => map[name] ?? null });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CINE_PEER_HEADER = "1";
  mockVerify.mockResolvedValue(null);
});
afterEach(() => {
  delete process.env.CINE_PEER_HEADER;
  vi.restoreAllMocks();
});

describe("une connexion dont le démarrage n'a pas pu noter l'adresse (F81)", () => {
  it("n'est ni la boucle locale, ni `next dev` : son X-Forwarded-For n'est pas cru", async () => {
    const { clientAddressOf, forwardedFromTrustedPeer, fromLoopback } = await import("@/lib/trustedProxy");
    const headers = h({ "x-cine-peer": "", "x-forwarded-for": "6.6.6.6", "x-forwarded-host": "evil.example" });
    expect(fromLoopback(headers)).toBe(false);
    expect(clientAddressOf(headers, "")).toBeNull();
    expect(forwardedFromTrustedPeer(headers, "")).toBe(false);
    // L'en-tête absent compte pareil quand le démarrage tourne.
    expect(fromLoopback(h({}))).toBe(false);
  });
});

describe("X-Forwarded-For n'est cru que s'il porte une adresse (F39)", () => {
  it("une chaîne quelconque d'un voisin privé laisse l'adresse de la connexion", async () => {
    const { clientAddressOf } = await import("@/lib/trustedProxy");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(clientAddressOf(h({ "x-cine-peer": "172.20.0.9", "x-forwarded-for": "x".repeat(15_000) }), "")).toBe("172.20.0.9");
    expect(clientAddressOf(h({ "x-cine-peer": "172.20.0.9", "x-forwarded-for": "1.2.3.4, pas-une-adresse" }), "")).toBe("172.20.0.9");
    expect(clientAddressOf(h({ "x-cine-peer": "172.20.0.9", "x-forwarded-for": "[2001:db8::5]" }), "")).toBe("2001:db8::5");
    // Derrière un relais déclaré, une entrée illisible ne remplace pas la connexion du relais.
    expect(clientAddressOf(h({ "x-cine-peer": "172.20.0.16", "x-forwarded-for": "nimporte" }), "172.20.0.16")).toBe("172.20.0.16");
  });

  it("sous `next dev`, une chaîne quelconque n'est plus une adresse", async () => {
    delete process.env.CINE_PEER_HEADER;
    const { clientAddressOf } = await import("@/lib/trustedProxy");
    expect(clientAddressOf(h({ "x-forwarded-for": "<script>" }), "")).toBeNull();
    expect(clientAddressOf(h({ "x-forwarded-for": "1.2.3.4" }), "")).toBe("1.2.3.4");
  });
});

describe("sans TRUSTED_PROXIES, croire un voisin privé se dit une fois (F60)", () => {
  it("une ligne d'avertissement par processus, qui nomme le réglage", async () => {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.trustedProxy.warned")];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { clientAddressOf } = await import("@/lib/trustedProxy");
    for (let i = 0; i < 3; i++) clientAddressOf(h({ "x-cine-peer": "172.20.0.9", "x-forwarded-for": `1.2.3.${i}` }), "");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("TRUSTED_PROXIES");
  });
});

function imageReq(headers: Record<string, string>): NextRequest {
  const url = new URL("https://cine.example/_next/image?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw185%2Fx.jpg&w=64&q=75");
  return { nextUrl: url, url: url.toString(), method: "GET", headers: new Headers(headers), cookies: { get: () => undefined } } as unknown as NextRequest;
}

describe("l'optimiseur d'images sans session (F41, F81)", () => {
  it("la boucle locale seule ne suffit plus : un relais sur la machine y arrive aussi", async () => {
    const { proxy } = await import("@/proxy");
    expect((await proxy(imageReq({ "x-cine-peer": "127.0.0.1", "x-forwarded-for": "203.0.113.9" }))).status).toBe(401);
    expect((await proxy(imageReq({ "x-cine-peer": "127.0.0.1" }))).status).toBe(401);
  });

  it("le préchauffage des affiches passe, avec le jeton du processus", async () => {
    const { localWarmHeaders } = await import("@/lib/selfWarm");
    const { proxy } = await import("@/proxy");
    expect((await proxy(imageReq({ "x-cine-peer": "::ffff:127.0.0.1", ...localWarmHeaders() }))).status).toBe(200);
    // Le même jeton d'ailleurs que la boucle locale ne vaut rien.
    expect((await proxy(imageReq({ "x-cine-peer": "172.20.0.5", ...localWarmHeaders() }))).status).toBe(401);
  });

  it("une connexion sans adresse notée n'est pas prise pour `next dev`", async () => {
    const { proxy } = await import("@/proxy");
    expect((await proxy(imageReq({ "x-cine-peer": "" }))).status).toBe(401);
  });

  it("le préchauffage envoie bien ce jeton", async () => {
    const { prewarmPosters } = await import("@/lib/posterPrewarm");
    const { localWarmPassFor } = await import("@/lib/selfWarm");
    const seen: Headers[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen.push(new Headers({ ...(init?.headers as Record<string, string>), "x-cine-peer": "127.0.0.1" }));
      return new Response(new Uint8Array(1), { status: 200 });
    }) as unknown as typeof fetch;
    await prewarmPosters(["https://image.tmdb.org/t/p/w342/a.jpg"], { widths: [384], base: "http://127.0.0.1:3000", done: new Set(), fetchImpl });
    expect(seen).toHaveLength(1);
    expect(localWarmPassFor(seen[0])).toBe(true);
  });
});

describe("les lectures qui agissent chez un service (F55)", () => {
  const PATHS = ["/api/radarr/movies/12/releases", "/api/sonarr/series/7/releases", "/api/bazarr/movies/3/subtitles", "/api/bazarr/episodes/9/subtitles", "/api/health", "/api/stats/storage"];
  function getReq(pathname: string, headers: Record<string, string>): NextRequest {
    const url = new URL(`https://cine.example${pathname}`);
    return { nextUrl: url, url: url.toString(), method: "GET", headers: new Headers({ host: "cine.example", ...headers }), cookies: { get: () => ({ value: "t" }) } } as unknown as NextRequest;
  }

  beforeEach(() => {
    delete process.env.CINE_PEER_HEADER;
    mockVerify.mockResolvedValue({ u: "admin", role: "admin", jti: "j" });
  });

  it("refuse celles qu'envoie une autre page, même du même site", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of PATHS) {
      expect((await proxy(getReq(path, { "sec-fetch-site": "same-site" }))).status, path).toBe(403);
      expect((await proxy(getReq(path, { "sec-fetch-site": "cross-site" }))).status, path).toBe(403);
      expect((await proxy(getReq(path, { origin: "https://voisin.example" }))).status, path).toBe(403);
    }
  });

  it("laisse celles de nos propres pages, d'une adresse tapée, d'un script", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of PATHS) {
      expect((await proxy(getReq(path, { "sec-fetch-site": "same-origin" }))).status, path).toBe(200);
      expect((await proxy(getReq(path, { "sec-fetch-site": "none" }))).status, path).toBe(200);
      expect((await proxy(getReq(path, {}))).status, path).toBe(200);
    }
  });

  it("ne touche pas les autres lectures, même venues d'ailleurs", async () => {
    const { proxy } = await import("@/proxy");
    for (const path of ["/api/radarr/movies/12/info", "/api/cinema/movies", "/api/status/public", "/api/stats/storage-forecast"]) {
      expect((await proxy(getReq(path, { "sec-fetch-site": "cross-site" }))).status, path).toBe(200);
    }
  });
});
