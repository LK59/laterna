import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Les compteurs de tentatives, bornés en mémoire, et l'entrée d'un lien de partage (remédiation du
 * 11/12/2026, F39, F59, F78, F32).
 *
 * Chaque compteur gardait une entrée par clé jamais vue — un nom de compte de 256 caractères, une
 * adresse tirée d'un /48 IPv6, un `X-Forwarded-For` de 16 Ko —, sans borne : le tas grossissait jusqu'à
 * l'arrêt du processus, qui en redémarrant effaçait aussi tous les compteurs.
 */

const redeem = vi.hoisted(() => ({ ok: true, throws: false }));
vi.mock("@/lib/share/service", () => ({
  redeemShare: async () => {
    if (redeem.throws) throw new Error("serveur média injoignable");
    return redeem.ok ? { token: "jeton-partage", share: { expiresAt: Date.now() + 3_600_000 } } : null;
  },
}));
vi.mock("@/lib/share/store", () => ({ isShareCode: (c: string) => /^[a-z2-9]{10}$/.test(c) }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session", verifySessionToken: async () => null }));
vi.mock("@/lib/db", () => ({ sessionDb: { delete: () => null } }));
vi.mock("@/lib/activity/presence", () => ({ forgetBeat: () => {} }));
vi.mock("@/lib/jellyfinRevoke", () => ({ revokeJellyfinDevices: async () => {} }));
vi.mock("@/lib/config", () => ({ config: { app: { cookieSecure: false, language: "de" } } }));
vi.mock("@/lib/clientAddress", () => ({ forwardedFor: async () => ({}) }));
const client = vi.hoisted(() => ({ ip: "192.0.2.1" }));
vi.mock("@/lib/api-helpers", () => ({ getClientIp: () => client.ip }));

beforeEach(() => {
  redeem.ok = true;
  redeem.throws = false;
});

describe("les compteurs bornés", () => {
  it("createRateLimiter ne garde pas plus d'entrées que sa borne", async () => {
    const { createRateLimiter } = await import("@/lib/rateLimiter");
    const limit = createRateLimiter(3, 60_000, 100);
    for (let i = 0; i < 1000; i++) limit(`clé-${i}`);
    expect(limit.size).toBeLessThanOrEqual(100);
    // Une clé vivante, mais récente, garde son compte.
    for (let i = 0; i < 3; i++) limit("récente");
    expect(limit("récente")).toBe(false);
  });

  it("createRateLimiter rend la place d'un succès", async () => {
    const { createRateLimiter } = await import("@/lib/rateLimiter");
    const limit = createRateLimiter(2, 60_000);
    for (let i = 0; i < 10; i++) {
      expect(limit("lien")).toBe(true);
      limit.refund("lien");
    }
  });

  it("le compteur par adresse de la connexion est borné", async () => {
    const { checkRateLimit, addressCounterSizeForTests, MAX_COUNTER_ENTRIES } = await import("@/lib/rateLimiter");
    for (let i = 0; i < MAX_COUNTER_ENTRIES + 500; i++) checkRateLimit(`2001:db8:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}::1`);
    expect(addressCounterSizeForTests()).toBeLessThanOrEqual(MAX_COUNTER_ENTRIES);
  });

  it("le compteur par compte est borné, et une inondation de noms ne rend pas ses essais à un compte attaqué", async () => {
    const { checkAccountRateLimit, accountCounterSizeForTests, MAX_COUNTER_ENTRIES } = await import("@/lib/rateLimiter");
    const now = Date.now();
    for (let i = 0; i < 20; i++) checkAccountRateLimit("admin", now);
    expect(checkAccountRateLimit("admin", now)).toBe(false);
    // 256 × « İ » : 512 unités une fois en minuscules — la plus grosse clé qu'un anonyme puisse poser.
    for (let i = 0; i < MAX_COUNTER_ENTRIES + 500; i++) checkAccountRateLimit(`${"İ".repeat(250)}${i}`, now);
    expect(accountCounterSizeForTests()).toBeLessThanOrEqual(MAX_COUNTER_ENTRIES + 1);
    expect(checkAccountRateLimit("admin", now)).toBe(false);
  });

  it("une clé démesurée est remplacée par son condensé", async () => {
    const { boundedKey } = await import("@/lib/rateLimiter");
    expect(boundedKey("x".repeat(16_000)).length).toBeLessThanOrEqual(64);
    expect(boundedKey("192.0.2.7")).toBe("192.0.2.7");
  });
});

describe("POST /api/share/redeem", () => {
  const req = (body: unknown) =>
    ({ json: async () => body, headers: new Headers({ "user-agent": "Mozilla/5.0" }), cookies: { get: () => undefined } }) as unknown as NextRequest;

  it("une IPv6 qui change d'adresse dans son /64 partage les dix essais de son préfixe", async () => {
    redeem.ok = false;
    const { POST } = await import("@/app/api/share/redeem/route");
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      client.ip = `2001:db8:77:1::${(i + 1).toString(16)}`;
      statuses.push((await POST(req({ code: `abcdefgh${"23456789abcd"[i]}2`, password: "faux" }))).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  it("seuls les échecs comptent par lien : les appareils d'un même invité ne s'épuisent pas", async () => {
    const { POST } = await import("@/app/api/share/redeem/route");
    for (let i = 0; i < 25; i++) {
      client.ip = `198.51.100.${i + 1}`;
      expect((await POST(req({ code: "invite2345", password: "bon" }))).status, `entrée ${i + 1}`).toBe(200);
    }
  });

  it("l'entrée pose la langue de l'installation : le titre traduit suit l'interface (24/12/2026)", async () => {
    const { POST } = await import("@/app/api/share/redeem/route");
    client.ip = "198.51.100.230";
    const res = (await POST(req({ code: "langue2345", password: "bon" }))) as import("next/server").NextResponse;
    expect(res.cookies.get("cine-lang")?.value).toBe("de");
  });

  it("vingt échecs par heure et par lien restent la limite", async () => {
    redeem.ok = false;
    const { POST } = await import("@/app/api/share/redeem/route");
    let refused = 0;
    for (let i = 0; i < 25; i++) {
      client.ip = `203.0.113.${i + 1}`;
      if ((await POST(req({ code: "brute23456", password: "faux" }))).status === 429) refused++;
    }
    expect(refused).toBe(5);
  });

  // Revue R3, §6 : par /48 comme le passage (F78) — chacun des 65 536 /64 d'un abonné avait ses dix essais.
  it("les /64 d'un même /48 partagent les dix essais", async () => {
    redeem.ok = false;
    const { POST } = await import("@/app/api/share/redeem/route");
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      client.ip = `2001:db8:78:${(i + 1).toString(16)}::1`;
      statuses.push((await POST(req({ code: `bcdefghj${"23456789abcd"[i]}3`, password: "faux" }))).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });

  // Revue R3, §6 : `redeemShare` ne lève qu'après un mot de passe juste — l'invité garde ses places.
  it("une panne du serveur média (502) ne coûte pas de place à l'invité", async () => {
    redeem.throws = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/share/redeem/route");
    client.ip = "198.51.100.200";
    for (let i = 0; i < 15; i++) expect((await POST(req({ code: "panne23456", password: "bon" }))).status).toBe(502);
    redeem.throws = false;
    expect((await POST(req({ code: "panne23456", password: "bon" }))).status).toBe(200);
    error.mockRestore();
  });
});
