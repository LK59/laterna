import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * La connexion face à un inconnu qui essaie un compte (remédiation du 11/12/2026, F7/F83, F20).
 *
 * Jellyfin est simulé avec son vrai comportement de verrouillage : chaque échec incrémente
 * `InvalidLoginAttemptCount`, le compte est désactivé quand il atteint `LoginAttemptsBeforeLockout`, et
 * une connexion réussie le remet à zéro. Une base à lui : ce fichier écrit des sessions et des adresses.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-l3-connexion-`);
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
}));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: async () => [
      {
        Id: jf.user.Id,
        Name: jf.user.Name,
        Policy: { IsAdministrator: jf.user.admin, IsDisabled: jf.user.disabled, InvalidLoginAttemptCount: jf.user.count, LoginAttemptsBeforeLockout: jf.user.lockout },
      },
    ],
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
  // Optionnel : la preuve « rouge avant » tourne sur le code d'avant, où ce module n'existait pas.
  await import("@/lib/loginGuard").then((m) => m.resetLoginGuardForTests()).catch(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe("un inconnu ne fait pas désactiver un compte chez Jellyfin (F20)", () => {
  it("les essais d'adresses inconnues s'arrêtent à la moitié du seuil de verrouillage", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    for (let i = 0; i < 40; i++) {
      client.ip = freshAttackerIp();
      await POST(req({ username: "victor", password: `essai-${i}` }));
    }
    expect(jf.user.disabled).toBe(false);
    expect(jf.user.count).toBeLessThanOrEqual(5);
  });

  it("la forme sans espace finale compte comme un essai de plus", async () => {
    jf.user.lockout = 3;
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    for (let i = 0; i < 10; i++) {
      client.ip = freshAttackerIp();
      await POST(req({ username: "victor", password: `essai-${i}   ` }));
    }
    expect(jf.user.disabled).toBe(false);
    // Deux depuis la revue R3 (§5) : au seuil de trois, la moitié (un) fermait toute adresse inconnue
    // après une seule faute du propriétaire (`unknownAddressCeiling`). Le troisième reste le sien.
    expect(jf.user.count).toBeLessThanOrEqual(2);
  });

  it("un seuil laissé à 0 vaut le défaut de Jellyfin : trois essais, cinq pour un administrateur", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    for (const admin of [false, true]) {
      Object.assign(jf.user, { lockout: 0, count: 0, disabled: false, admin });
      // Le compteur remis à zéro chez Jellyfin par la main du test : la lecture gardée cinq secondes
      // (revue R3, §2) ne le verrait pas encore — un redémarrage, comme entre deux scénarios.
      (await import("@/lib/loginGuard")).resetLoginGuardForTests();
      for (let i = 0; i < 10; i++) {
        client.ip = freshAttackerIp();
        await POST(req({ username: "victor", password: `essai-${admin}-${i}` }));
      }
      // Deux dans les deux cas depuis la revue R3 (§5, `unknownAddressCeiling`) : la moitié de trois
      // valait un, et une seule faute fermait toute adresse jamais vue.
      expect(jf.user.count).toBe(2);
    }
  });

  it("le propriétaire, depuis une adresse d'où il s'est déjà connecté, garde l'autre moitié et entre", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.10";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    for (let i = 0; i < 40; i++) {
      client.ip = freshAttackerIp();
      await POST(req({ username: "victor", password: `essai-${i}` }));
    }
    client.ip = "198.51.100.10";
    // Une faute de frappe chez lui passe encore chez Jellyfin…
    expect((await POST(req({ username: "victor", password: "faute" }))).status).toBe(401);
    // …et le bon mot de passe ouvre, remettant le compteur de Jellyfin à zéro.
    expect((await POST(req({ username: "Victor", password: "le-bon" }))).status).toBe(200);
    expect(jf.user.count).toBe(0);
    expect(jf.user.disabled).toBe(false);
  });

  // Revue R3, §1 : depuis une adresse inconnue, le compteur de Jellyfin est désormais toujours lu
  // (`getUsers`, hors de `fetch` ici) — une mémoire d'ici repartait de zéro à chaque déploiement. Reste
  // vrai : un essai ne fait qu'un appel d'authentification.
  it("le premier essai d'un compte sans échec ne fait qu'un appel d'authentification", async () => {
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = freshAttackerIp();
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    const fetchMock = vi.mocked(globalThis.fetch);
    expect(fetchMock.mock.calls).toHaveLength(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/Users/AuthenticateByName");
  });
});

describe("un inconnu ne ferme pas la porte au propriétaire (F7/F83)", () => {
  it("Jellyfin sans verrouillage : vingt échecs d'inconnus, le propriétaire chez lui entre encore", async () => {
    jf.user.lockout = -1;
    const { POST } = await import("@/app/api/auth/jellyfin/route");
    client.ip = "198.51.100.20";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      client.ip = freshAttackerIp();
      statuses.push((await POST(req({ username: "victor", password: `essai-${i}` }))).status);
    }
    // Le compteur par compte freine toujours les inconnus…
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    // …mais plus le propriétaire, depuis son adresse.
    client.ip = "198.51.100.20";
    expect((await POST(req({ username: "victor", password: "le-bon" }))).status).toBe(200);
  });

  it("le compte local : vingt échecs d'inconnus, l'administrateur chez lui entre encore", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    client.ip = "2001:db8:5:6::1";
    expect((await POST(req({ username: "gerant", password: "mot-de-passe-local" }))).status).toBe(200);
    for (let i = 0; i < 25; i++) {
      client.ip = freshAttackerIp();
      await POST(req({ username: "gerant", password: `essai-${i}` }));
    }
    client.ip = "203.0.200.1";
    expect((await POST(req({ username: "gerant", password: "mot-de-passe-local" }))).status).toBe(429);
    // Le même /64 que sa connexion réussie : son adresse connue.
    client.ip = "2001:db8:5:6::abcd";
    expect((await POST(req({ username: "gerant", password: "mot-de-passe-local" }))).status).toBe(200);
  });
});
