import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Le quota quotidien de MDBList, partagé par toute la maison, ne peut plus être vidé par un compte
 * (audit F72, 11/12/2026).
 *
 * Chaque identifiant IMDb pas encore en cache coûte un appel sur la clé du foyer (~1 000 par jour). La
 * seule borne était 60 demandes par minute et par adresse — brute, sans le regroupement IPv6 de
 * `rateKey` : un compte qui bouclait sur tt0000001, tt0000002… vidait la journée en ~17 minutes, et
 * plus aucune fiche non encore en cache n'avait ses notes jusqu'au lendemain. Mesuré le 11/12/2026 sur
 * une copie de la base : 7 notes en cache, au plus une demandée par jour.
 */

const ACCOUNT_DAILY = 100;
const GLOBAL_DAILY = 800;

const session = vi.hoisted(() => ({ u: "lea" as string | null }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/session", () => ({
  verifySessionFull: async () => (session.u ? { u: session.u, role: "user", jfId: `jf-${session.u}` } : null),
}));
const ip = vi.hoisted(() => ({ value: "10.0.0.1" }));
vi.mock("@/lib/api-helpers", () => ({ getClientIp: () => ip.value }));
// Un cache qui garde les réussites et jamais les échecs, comme `withPersistentCache`.
const cache = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/lib/server-cache", () => ({
  withPersistentCache: async (key: string, _ttl: number, fn: () => Promise<unknown>) => {
    if (cache.has(key)) return cache.get(key);
    const v = await fn();
    cache.set(key, v);
    return v;
  },
}));
const kv = vi.hoisted(() => new Map<string, { value: unknown; fetchedAt: number }>());
vi.mock("@/lib/db", () => ({
  kvCacheDb: {
    get: (k: string) => kv.get(k) ?? null,
    set: (k: string, value: unknown, fetchedAt: number) => kv.set(k, { value, fetchedAt }),
  },
}));

import { GET } from "@/app/api/mdblist/[imdbId]/route";

const req = () => ({ cookies: { get: () => ({ value: "t" }) } }) as unknown as NextRequest;
const get = (imdbId: string) => GET(req(), { params: Promise.resolve({ imdbId }) });
const tt = (n: number) => `tt${String(n).padStart(7, "0")}`;
let ipCounter = 0;
/** Une adresse IPv4 différente à chaque demande, pour ne mesurer que les bornes par compte. */
const freshIp = () => {
  ipCounter++;
  ip.value = `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

const ok = { ok: true, status: 200, json: async () => ({ response: true, ratings: [{ source: "imdb", score: 80 }] }) };
const originalFetch = global.fetch;
const originalKey = process.env.MDBLIST_API_KEY;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  cache.clear();
  kv.clear();
  session.u = "lea";
  freshIp();
  process.env.MDBLIST_API_KEY = "test-key";
  fetchMock = vi.fn().mockResolvedValue(ok);
  global.fetch = fetchMock as unknown as typeof fetch;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  global.fetch = originalFetch;
  process.env.MDBLIST_API_KEY = originalKey;
});

describe("GET /api/mdblist/[imdbId] — format", () => {
  it("accepte les identifiants IMDb réels (sept chiffres et plus), refuse les autres sans appel", async () => {
    for (const id of ["tt0000001", "tt1234567", "tt12345678", "tt123456789"]) {
      freshIp();
      expect((await get(id)).status, id).toBe(200);
    }
    for (const id of ["tt123456", "tt1", "nm1234567", "tt1234567x", `tt${"1".repeat(40)}`]) {
      freshIp();
      expect((await get(id)).status, id).toBe(400);
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("GET /api/mdblist/[imdbId] — budget par compte", () => {
  it("un compte n'obtient qu'un nombre borné d'appels non cachés par jour ; les autres comptes non touchés", async () => {
    for (let i = 1; i <= ACCOUNT_DAILY; i++) {
      freshIp();
      expect((await get(tt(i))).status).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(ACCOUNT_DAILY);
    freshIp();
    const refused = await get(tt(ACCOUNT_DAILY + 1));
    expect(refused.status).toBe(429);
    expect((await refused.json()).ratings).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(ACCOUNT_DAILY);
    // Un titre déjà en cache reste servi : le budget ne compte que les appels à MDBList.
    freshIp();
    expect((await (await get(tt(1))).json()).ratings).toMatchObject({ imdb: 80 });
    // Un autre compte de la maison garde son budget.
    session.u = "noe";
    freshIp();
    expect((await get(tt(ACCOUNT_DAILY + 1))).status).toBe(200);
    // Le lendemain, le compte retrouve le sien.
    session.u = "lea";
    vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
    freshIp();
    expect((await get(tt(ACCOUNT_DAILY + 2))).status).toBe(200);
  });

  it("le budget du foyer, sous le quota du fournisseur, borne la somme des comptes", async () => {
    let n = 0;
    for (let a = 0; n < GLOBAL_DAILY; a++) {
      session.u = `compte${a}`;
      for (let i = 0; i < ACCOUNT_DAILY && n < GLOBAL_DAILY; i++, n++) {
        freshIp();
        expect((await get(tt(1_000_000 + n))).status).toBe(200);
      }
    }
    expect(fetchMock).toHaveBeenCalledTimes(GLOBAL_DAILY);
    session.u = "neuf";
    freshIp();
    const res = await get(tt(5_000_000));
    // Une condition du service, pas une faute du compte : pas de notes, comme une panne de MDBList.
    expect(res.status).toBe(200);
    expect((await res.json()).ratings).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(GLOBAL_DAILY);
  });
});

describe("GET /api/mdblist/[imdbId] — réponses de MDBList", () => {
  it("un quota épuisé, même en 200, n'est jamais gardé en cache", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ response: false, error: "API Limit Reached!" }) });
    expect((await (await get(tt(42))).json()).ratings).toBeNull();
    fetchMock.mockResolvedValue({ ok: false, status: 429, json: async () => ({}) });
    freshIp();
    expect((await (await get(tt(42))).json()).ratings).toBeNull();
    fetchMock.mockResolvedValue(ok);
    freshIp();
    expect((await (await get(tt(42))).json()).ratings).toMatchObject({ imdb: 80 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("un identifiant que MDBList ne connaît pas est gardé (sans notes) : il n'est pas redemandé", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ response: false, error: "Movie not found!" }) });
    expect((await (await get(tt(43))).json()).ratings).toMatchObject({ imdb: null, tomatoes: null });
    freshIp();
    await get(tt(43));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("une réponse sans forme connue n'est pas gardée", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ unexpected: true }) });
    expect((await (await get(tt(44))).json()).ratings).toBeNull();
    freshIp();
    await get(tt(44));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/mdblist/[imdbId] — limite par adresse", () => {
  it("regroupe les adresses IPv6 d'un même /64 (`rateKey`)", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      ip.value = `2001:db8:1:2::${(i + 1).toString(16)}`;
      statuses.push((await get(tt(7_000_000 + (i % 3)))).status);
    }
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});
