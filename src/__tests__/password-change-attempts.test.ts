import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { HttpError } from "@/lib/http";

/**
 * Le mot de passe actuel ne s'essaie pas sans fin (audit de sécurité du 22/12/2026) : avec une session volée, on
 * pouvait le deviner, ou faire désactiver le compte par Jellyfin, qui compte chaque refus.
 */
vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/password-change-attempts-`);
});

const who = vi.hoisted(() => ({ id: "", name: "" }));
const count = vi.hoisted(() => ({ value: 0 }));
const changePassword = vi.hoisted(() => vi.fn());
const logged = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    changePassword: (...a: unknown[]) => changePassword(...a),
    deleteDevice: async () => undefined,
    getUsers: async () => [{ Name: who.name, Policy: { InvalidLoginAttemptCount: count.value, LoginAttemptsBeforeLockout: 10 } }],
  },
}));
vi.mock("@/lib/eventLogs", () => ({ logAuthEvent: (...a: unknown[]) => logged(...a) }));
vi.mock("@/lib/session", () => ({
  verifySessionFull: async () => ({ u: who.name, role: "user", jti: "moi", jfId: who.id, jfToken: "jf-token", jfUser: who.name, exp: Date.now() + 1e9 }),
}));

const { POST, PASSWORD_ATTEMPTS } = await import("@/app/api/player/account/password/route");
const send = () =>
  POST({
    json: async () => ({ currentPassword: "essai", newPassword: "un-nouveau-mot" }),
    headers: new Headers(),
    cookies: { get: () => ({ value: "t" }) },
  } as unknown as NextRequest);

let n = 0;
beforeEach(() => {
  n++;
  who.id = String(n).padStart(32, "0");
  who.name = `compte-${n}`;
  count.value = 0;
  changePassword.mockReset();
  logged.mockReset();
});
const refuse = () => changePassword.mockImplementation(async () => { throw new HttpError("Forbidden", 403); });

describe("changer son mot de passe : des essais bornés", () => {
  it("cinq refus, puis 429 sans rien demander à Jellyfin ; chaque refus est journalisé", async () => {
    refuse();
    for (let i = 0; i < PASSWORD_ATTEMPTS; i++) expect((await send()).status).toBe(403);
    const res = await send();
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("password_attempts");
    expect(changePassword).toHaveBeenCalledTimes(PASSWORD_ATTEMPTS);
    expect(logged.mock.calls.map((c) => c[0])).toEqual(Array(PASSWORD_ATTEMPTS).fill("password-refused"));
  });

  it("une rafale simultanée ne passe pas la borne", async () => {
    refuse();
    const statuses = await Promise.all(Array.from({ length: 20 }, async () => (await send()).status));
    expect(changePassword.mock.calls.length).toBeLessThanOrEqual(PASSWORD_ATTEMPTS);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(15);
  });

  it("à mi-chemin du verrouillage de Jellyfin, plus aucun essai ne part", async () => {
    count.value = 5;
    refuse();
    expect((await send()).status).toBe(429);
    expect(changePassword).not.toHaveBeenCalled();
  });

  it("une réussite ou une panne de Jellyfin ne coûte pas d'essai", async () => {
    changePassword.mockResolvedValue(undefined);
    for (let i = 0; i < PASSWORD_ATTEMPTS + 2; i++) expect((await send()).status).toBe(200);
    // Une panne n'épuise pas le compteur du compte : le bon mot de passe passe encore ensuite.
    changePassword.mockRejectedValueOnce(new HttpError("Bad gateway", 502));
    expect((await send()).status).not.toBe(429);
    expect((await send()).status).toBe(200);
  });
});
