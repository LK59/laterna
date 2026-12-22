import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Changer son mot de passe évince les autres sessions du compte (remédiation du 11/12/2026, F43).
 * Une base à lui : ce fichier écrit des sessions.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-l3-sessions-`);
});

vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { changePassword: async () => undefined, deleteDevice: async () => undefined } }));
vi.mock("@/lib/eventLogs", () => ({ logAuthEvent: () => {} }));
const USER_ID = "abababababababababababababababab";
vi.mock("@/lib/session", () => ({
  verifySessionFull: async () => ({ u: "victor", role: "user", jti: "moi", jfId: USER_ID, jfToken: "jf-token", jfUser: "victor", exp: Date.now() + 1e9 }),
}));
const revoked = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/jellyfinRevoke", () => ({ revokeJellyfinDevices: (...a: unknown[]) => revoked(...a) }));

const req = (body: unknown) => ({ json: async () => body, headers: new Headers(), cookies: { get: () => ({ value: "t" }) } }) as unknown as NextRequest;

describe("changer son mot de passe évince les autres sessions (F43)", () => {
  it("ferme les autres sessions du compte, garde la sienne et ses jumelles du passage d'adresse", async () => {
    const { sessionDb } = await import("@/lib/db");
    sessionDb.create("moi", USER_ID, "iPhone", "cine-app-appareil-1");
    sessionDb.create("jumelle", USER_ID, "iPhone", "cine-app-appareil-1");
    sessionDb.create("voleur", USER_ID, "Linux", "cine-app-appareil-2");
    sessionDb.create("ancienne", USER_ID, "Mac", null);
    sessionDb.create("autre-compte", "ffffffffffffffffffffffffffffffff", "iPad", "cine-app-appareil-3");
    const { POST } = await import("@/app/api/player/account/password/route");
    const res = await POST(req({ currentPassword: "le-bon", newPassword: "un-nouveau-mot" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, closedSessions: 2 });
    expect(sessionDb.exists("moi")).toBe(true);
    expect(sessionDb.exists("jumelle")).toBe(true);
    expect(sessionDb.exists("voleur")).toBe(false);
    expect(sessionDb.exists("ancienne")).toBe(false);
    expect(sessionDb.exists("autre-compte")).toBe(true);
    expect(revoked).toHaveBeenCalledTimes(1);
    expect(revoked.mock.calls[0][1]).toBe("mot de passe changé");
    expect((revoked.mock.calls[0][0] as (string | null)[]).filter(Boolean)).toEqual(["cine-app-appareil-2"]);
  });

  it("un mot de passe actuel faux ne ferme rien", async () => {
    const { sessionDb } = await import("@/lib/db");
    sessionDb.create("moi-2", USER_ID, "iPhone", "cine-app-appareil-9");
    sessionDb.create("autre-2", USER_ID, "Linux", "cine-app-appareil-8");
    const { jellyfin } = await import("@/lib/clients/jellyfin");
    const { HttpError } = await import("@/lib/http");
    const spy = vi.spyOn(jellyfin, "changePassword").mockRejectedValueOnce(new HttpError("Forbidden", 403));
    const { POST } = await import("@/app/api/player/account/password/route");
    const res = await POST(req({ currentPassword: "faux", newPassword: "un-nouveau-mot" }));
    expect(res.status).toBe(403);
    expect(sessionDb.exists("autre-2")).toBe(true);
    spy.mockRestore();
  });
});
