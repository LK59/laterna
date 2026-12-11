import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Revue adverse R3 du 11/12/2026, §1 et §5 : le verrouillage de Jellyfin face à une rafale **parallèle**,
 * et le seuil par défaut de Jellyfin (trois essais).
 *
 * Le test du lot n'envoyait que des requêtes l'une après l'autre : il passait sans le comptage en vol.
 * Dix `POST` simultanés d'une seule adresse partaient pourtant tous chez Jellyfin — le contrôle se
 * faisait dans `unknownAddressMayTry`, l'incrément une micro-tâche plus tard dans l'appelant — et le
 * compte était désactivé. Ici les requêtes partent ensemble (`Promise.all`), et le Jellyfin simulé
 * répond après un détour par la boucle, comme un vrai serveur : toutes sont en vol en même temps.
 *
 * Jellyfin est simulé avec son vrai verrouillage : chaque échec incrémente `InvalidLoginAttemptCount`,
 * le compte est désactivé quand il atteint `LoginAttemptsBeforeLockout` (0 → 3, 5 pour un
 * administrateur), une connexion réussie le remet à zéro — et ce compteur survit aux redémarrages.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-revue-r3-rafale-`);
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
vi.mock("@/lib/eventLogs", () => ({ logAuthEvent: () => {} }));

/** Le Jellyfin simulé : un compte, son mot de passe, son verrouillage. */
const jf = vi.hoisted(() => ({
  user: { Id: "0123456789abcdef0123456789abcdef", Name: "victor", password: "le-bon", lockout: 10, count: 0, disabled: false, admin: false },
  authCalls: 0,
  reads: 0,
}));
/** Un vrai serveur répond plus tard : sans ce détour, chaque requête finirait avant que la suivante parte. */
const later = () => new Promise((r) => setTimeout(r, 5));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => {
      jf.reads++;
      const snapshot = { ...jf.user };
      await later();
      return [
        {
          Id: snapshot.Id,
          Name: snapshot.Name,
          Policy: { IsAdministrator: snapshot.admin, IsDisabled: snapshot.disabled, InvalidLoginAttemptCount: snapshot.count, LoginAttemptsBeforeLockout: snapshot.lockout },
        },
      ];
    },
    changePassword: async () => undefined,
    deleteDevice: async () => undefined,
  },
}));

async function jellyfinFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!String(url).endsWith("/Users/AuthenticateByName")) return new Response("{}", { status: 404 });
  jf.authCalls++;
  await later();
  const { Username, Pw } = JSON.parse(String(init?.body)) as { Username: string; Pw: string };
  const u = jf.user;
  if (Username.toLowerCase() !== u.Name.toLowerCase() || u.disabled) return new Response("", { status: 401 });
  if (Pw !== u.password) {
    u.count++;
    const limit = u.lockout === 0 ? (u.admin ? 5 : 3) : u.lockout;
    if (limit > 0 && u.count >= limit) u.disabled = true;
    return new Response("", { status: 401 });
  }
  u.count = 0;
  return new Response(JSON.stringify({ User: { Name: u.Name, Id: u.Id, Policy: { IsAdministrator: u.admin } }, AccessToken: "jf-token" }), { status: 200 });
}

const req = (body: unknown) =>
  ({ json: async () => body, headers: new Headers({ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0" }), cookies: { get: () => undefined } }) as unknown as NextRequest;

let n = 0;
/** Une adresse jamais vue : l'attaquant tourne, et le freinage par adresse ne l'arrête pas. */
const freshAttackerIp = () => `203.0.${113 + (++n >> 8)}.${n & 0xff}`;

/** Un redémarrage : tout ce qui vit en mémoire repart de zéro, la base et Jellyfin restent. */
async function restart() {
  vi.resetModules();
  await import("@/lib/loginGuard").then((m) => m.resetLoginGuardForTests());
}

beforeEach(async () => {
  await restart();
  vi.stubGlobal("fetch", vi.fn(jellyfinFetch));
  Object.assign(jf.user, { Name: "victor", password: "le-bon", lockout: 10, count: 0, disabled: false, admin: false });
  jf.authCalls = 0;
  jf.reads = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("R3 §1 : une rafale parallèle ne fait pas désactiver un compte (F20)", () => {
  it("compte sans échec préalable : 20 requêtes simultanées d'une seule adresse", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "203.0.113.7";
    const st = await Promise.all(Array.from({ length: 20 }, (_, i) => POST(req({ username: "victor", password: `essai-${i}` }))));
    expect(jf.user.disabled).toBe(false);
    // La moitié du seuil de dix, et pas un essai de plus.
    expect(jf.user.count).toBe(5);
    expect(jf.authCalls).toBe(5);
    expect(st.filter((r) => r.status === 401)).toHaveLength(5);
    expect(st.filter((r) => r.status === 429)).toHaveLength(15);
  });

  it("après un premier échec : 18 requêtes simultanées depuis deux adresses", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = freshAttackerIp();
    await POST(req({ username: "victor", password: "premier" }));
    const reqs: Promise<Response>[] = [];
    for (let i = 0; i < 18; i++) {
      client.ip = i < 9 ? "203.0.113.9" : "203.0.113.10";
      reqs.push(POST(req({ username: "victor", password: `essai-${i}` })));
    }
    await Promise.all(reqs);
    expect(jf.user.disabled).toBe(false);
    expect(jf.user.count).toBe(5);
  });

  it("les deux formes d'un mot de passe à espace finale sont réservées ensemble, sous rafale", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    const reqs: Promise<Response>[] = [];
    for (let i = 0; i < 20; i++) {
      client.ip = freshAttackerIp();
      reqs.push(POST(req({ username: "victor", password: `essai-${i}  ` })));
    }
    await Promise.all(reqs);
    expect(jf.user.disabled).toBe(false);
    expect(jf.user.count).toBe(5);
  });

  it("un redémarrage ne rouvre rien : le compteur est relu chez Jellyfin, qui le garde", async () => {
    let { POST } = await import("@/app/api/auth/jellyfin/route");
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 4; i++) {
        client.ip = freshAttackerIp();
        await POST(req({ username: "victor", password: `essai-${round}-${i}` }));
      }
      await restart();
      ({ POST } = await import("@/app/api/auth/jellyfin/route"));
    }
    expect(jf.user.disabled).toBe(false);
    expect(jf.user.count).toBe(5);
  });

  it("le propriétaire chez lui, pendant la rafale, entre encore", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.10";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    const reqs: Promise<Response>[] = [];
    for (let i = 0; i < 30; i++) {
      client.ip = freshAttackerIp();
      reqs.push(POST(req({ username: "victor", password: `essai-${i}` })));
    }
    client.ip = "198.51.100.10";
    reqs.push(POST(req({ username: "victor", password: "le-bon" })));
    const st = await Promise.all(reqs);
    expect(st.at(-1)!.status).toBe(200);
    expect(jf.user.disabled).toBe(false);
  });
});

describe("R3 §2 : la lecture du compteur de Jellyfin sert quelques secondes", () => {
  it("une rafale sur un compte ne lit sa liste qu'une fois", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    const reqs: Promise<Response>[] = [];
    for (let i = 0; i < 30; i++) {
      client.ip = freshAttackerIp();
      reqs.push(POST(req({ username: "victor", password: `essai-${i}` })));
    }
    await Promise.all(reqs);
    expect(jf.reads).toBe(1);
  });

  it("depuis une adresse connue, aucune lecture", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.30";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    jf.reads = 0;
    expect((await POST(req({ username: "victor", password: "faute" }))).status).toBe(401);
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    expect(jf.reads).toBe(0);
  });

  it("les échecs réglés entre deux lectures sont comptés sans relire", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    for (let i = 0; i < 12; i++) {
      client.ip = freshAttackerIp();
      await POST(req({ username: "victor", password: `essai-${i}` }));
    }
    expect(jf.user.count).toBe(5);
    expect(jf.reads).toBe(1);
  });
});

describe("R3 §5 : au seuil par défaut, une faute ne ferme pas toutes les adresses", () => {
  it("premier essai sur un nouvel appareil, bon mot de passe suivi d'une espace", async () => {
    jf.user.lockout = 0;
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.77";
    const r = await POST(req({ username: "victor", password: "le-bon " }));
    expect(r.status).toBe(200);
    expect(jf.user.count).toBe(0);
  });

  it("une faute de frappe à la maison, puis le téléphone depuis une adresse jamais vue", async () => {
    jf.user.lockout = 0;
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.20";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    expect((await POST(req({ username: "victor", password: "faute" }))).status).toBe(401);
    client.ip = "100.64.1.2";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
  });

  it("au seuil par défaut, une rafale d'inconnus laisse toujours un essai au propriétaire", async () => {
    for (const admin of [false, true]) {
      await restart();
      const { POST } = await import("@/app/api/auth/jellyfin/route");
      Object.assign(jf.user, { lockout: 0, count: 0, disabled: false, admin });
      const reqs: Promise<Response>[] = [];
      for (let i = 0; i < 20; i++) {
        client.ip = freshAttackerIp();
        reqs.push(POST(req({ username: "victor", password: `essai-${admin}-${i}  ` })));
      }
      await Promise.all(reqs);
      expect(jf.user.disabled).toBe(false);
      expect(jf.user.count).toBe(2);
    }
  });

  it("le plafond des adresses inconnues selon le seuil", async () => {
    const { unknownAddressCeiling } = await import("@/lib/loginGuard");
    expect([1, 2, 3, 4, 5, 6, 10, 11, 20].map(unknownAddressCeiling)).toEqual([0, 1, 2, 2, 2, 3, 5, 5, 10]);
  });
});
