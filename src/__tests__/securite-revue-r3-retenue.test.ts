import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Revue adverse R3 du 11/12/2026, §2 : un compte « retenu » (le compteur de Jellyfin à la moitié de son
 * seuil) rendait à chaque refus la place de l'adresse et celle du compte — plus rien ne bornait une
 * boucle anonyme : une lecture de `/Users` et une ligne d'`auth.log` par requête, sans fin, depuis une
 * seule /64 (500 requêtes, 500 lectures, 500 lignes, mesuré sur la branche).
 *
 * Jellyfin est simulé avec son vrai comportement de verrouillage : chaque échec incrémente
 * `InvalidLoginAttemptCount`, le compte est désactivé quand il atteint `LoginAttemptsBeforeLockout`, et
 * une connexion réussie le remet à zéro. Une base à lui : ce fichier écrit des sessions et des adresses.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-revue-r3-retenue-`);
});

vi.mock("@/lib/config", () => ({
  config: {
    jellyfin: { url: "http://jellyfin.local" },
    jellyseerr: { url: "http://jellyseerr.local", apiKey: "" },
    app: { cookieSecure: false, language: "fr", adminUser: "gerant", adminPassword: "mot-de-passe-local" },
    network: { trustedProxies: "" },
  },
}));
vi.mock("@/lib/auth", () => ({
  createSessionToken: async () => ({ token: "jeton", jti: `jti-${Math.random()}` }),
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 3600,
}));
const client = vi.hoisted(() => ({ ip: "192.0.2.1" }));
vi.mock("@/lib/api-helpers", async (orig) => ({ ...(await orig<typeof import("@/lib/api-helpers")>()), getClientIp: () => client.ip }));
const authLog = vi.hoisted(() => ({ lines: [] as { kind: string; ip: unknown }[] }));
vi.mock("@/lib/eventLogs", () => ({ logAuthEvent: (kind: string, f: { ip?: unknown }) => { authLog.lines.push({ kind, ip: f.ip }); } }));

/** Le Jellyfin simulé : un compte, son mot de passe, son verrouillage. */
const jf = vi.hoisted(() => ({
  user: { Id: "0123456789abcdef0123456789abcdef", Name: "victor", password: "le-bon", lockout: 10, count: 0, disabled: false, admin: false },
  authCalls: 0,
  reads: 0 as number | undefined,
}));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => { jf.reads = (jf.reads ?? 0) + 1; return [
      {
        Id: jf.user.Id,
        Name: jf.user.Name,
        Policy: { IsAdministrator: jf.user.admin, IsDisabled: jf.user.disabled, InvalidLoginAttemptCount: jf.user.count, LoginAttemptsBeforeLockout: jf.user.lockout },
      },
    ]; },
    changePassword: async () => undefined,
    deleteDevice: async () => undefined,
  },
}));

function jellyfinFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!String(url).endsWith("/Users/AuthenticateByName")) return Promise.resolve(new Response("{}", { status: 404 }));
  jf.authCalls++;
  const { Username, Pw } = JSON.parse(String(init?.body)) as { Username: string; Pw: string };
  const u = jf.user;
  if (Username.toLowerCase() !== u.Name.toLowerCase() || u.disabled) return Promise.resolve(new Response("", { status: 401 }));
  if (Pw !== u.password) {
    u.count++;
    const limit = u.lockout === 0 ? (u.admin ? 5 : 3) : u.lockout;
    if (limit > 0 && u.count >= limit) u.disabled = true;
    return Promise.resolve(new Response("", { status: 401 }));
  }
  u.count = 0;
  return Promise.resolve(
    new Response(JSON.stringify({ User: { Name: u.Name, Id: u.Id, Policy: { IsAdministrator: u.admin } }, AccessToken: "jf-token" }), { status: 200 })
  );
}

const req = (body: unknown) =>
  ({ json: async () => body, headers: new Headers({ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0" }), cookies: { get: () => undefined } }) as unknown as NextRequest;

let n = 0;
/** Une adresse jamais vue : l'attaquant tourne, et le freinage par adresse ne l'arrête pas. */
const freshAttackerIp = () => `203.0.${113 + (++n >> 8)}.${n & 0xff}`;

beforeEach(async () => {
  // Des compteurs neufs à chaque cas : ils vivent dans le module, une heure durant.
  vi.resetModules();
  vi.stubGlobal("fetch", vi.fn(jellyfinFetch));
  Object.assign(jf.user, { Name: "victor", password: "le-bon", lockout: 10, count: 0, disabled: false, admin: false });
  jf.authCalls = 0;
  jf.reads = 0;
  await import("@/lib/loginGuard").then((m) => m.resetLoginGuardForTests());
});
afterEach(() => vi.unstubAllGlobals());

/** Les cinq échecs qui mettent le compte « retenu » (la moitié de son seuil de dix). */
async function holdBackAccount(POST: (r: NextRequest) => Promise<Response>) {
  for (let i = 0; i < 5; i++) {
    client.ip = freshAttackerIp();
    await POST(req({ username: "victor", password: `essai-${i}` }));
  }
  expect(jf.user.count).toBe(5);
  jf.reads = 0;
  authLog.lines.length = 0;
}

describe("R3 §2 : un compte retenu n'ouvre pas de boucle anonyme illimitée", () => {
  afterEach(() => vi.useRealTimers());

  it("une seule /64 : dix refus, puis le freinage par adresse — ni lecture ni ligne de plus", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    await holdBackAccount(POST);
    const statuses = new Map<number, number>();
    for (let i = 0; i < 500; i++) {
      client.ip = `2001:db8:77:1::${(i + 1).toString(16)}`; // une seule /64
      const r = await POST(req({ username: "victor", password: `x-${i}` }));
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    }
    expect([...statuses]).toEqual([[429, 500]]);
    // Chaque refus « retenu » garde la place de l'adresse : dix par quart d'heure et par /64.
    expect(authLog.lines).toHaveLength(10);
    expect(jf.reads).toBeLessThanOrEqual(1);
    expect(jf.user.count).toBe(5);
    expect(jf.authCalls).toBe(5);
  });

  it("des /64 tournantes pendant une minute : une lecture de Jellyfin toutes les cinq secondes au plus", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    await holdBackAccount(POST);
    for (let i = 0; i < 600; i++) {
      vi.setSystemTime(Date.now() + 100);
      client.ip = `2001:db8:77:${(i + 2).toString(16)}::1`;
      expect((await POST(req({ username: "victor", password: `x-${i}` }))).status).toBe(429);
    }
    // 60 s de rafale : douze fenêtres de cinq secondes.
    expect(jf.reads).toBeLessThanOrEqual(13);
    expect(jf.authCalls).toBe(5);
  });

  it("le propriétaire chez lui entre toujours, et sa connexion rouvre les adresses inconnues", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.40";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    await holdBackAccount(POST);
    client.ip = "198.51.100.40";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    expect(jf.user.count).toBe(0);
    client.ip = "100.64.9.9";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
  });
});
