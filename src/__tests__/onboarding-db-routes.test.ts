import { describe, it, expect, vi, afterAll, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";

// L'écran d'accueil, côté serveur : un marqueur par compte, seul `victor` au départ, éteint par la
// fin de l'accueil, rallumé par l'administrateur.

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cine-onboarding-"));
vi.mock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
const verify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => verify(...a) }));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: { getUsers: async () => [{ Id: "1", Name: "victor" }, { Id: "2", Name: "simon" }] },
}));
// Le compte local tel que l'application le connaît : celui de l'assistant, ou celui de `.env`.
const localAdmin = vi.hoisted(() => vi.fn((): { user: string } | null => ({ user: "maison" })));
vi.mock("@/lib/settings/setup", () => ({ localAdmin }));

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const req = (body?: unknown) =>
  ({ cookies: { get: () => ({ value: "t" }) }, json: async () => body }) as unknown as NextRequest;

beforeEach(() => verify.mockReset());

describe("onboardingDb", () => {
  it("propose l'accueil à tout compte qui ne l'a pas encore fait, nouveaux comptes compris", async () => {
    // Ouvert à tous le 21/09/2026. Un compte absent de la table — tous sauf celui de Victor, et
    // tout compte Jellyfin créé plus tard — le voit ; celui qui l'a fini ne le revoit plus.
    const { onboardingDb } = await import("@/lib/db");
    expect(onboardingDb.isPending("victor")).toBe(true);
    expect(onboardingDb.isPending("simon")).toBe(true);
    expect(onboardingDb.isPending("un-compte-cree-demain")).toBe(true);
    onboardingDb.setPending("simon", false);
    expect(onboardingDb.isPending("simon")).toBe(false);
    onboardingDb.setPending("simon", true);
  });
});

describe("/api/onboarding", () => {
  it("dit au compte connecté s'il a l'accueil à faire, et la fin l'éteint", async () => {
    verify.mockResolvedValue({ u: "victor", role: "admin" });
    const { GET, POST } = await import("@/app/api/onboarding/route");
    expect(await (await GET(req())).json()).toEqual({ pending: true });
    await POST(req());
    expect(await (await GET(req())).json()).toEqual({ pending: false });
  });

  it("refuse un visiteur sans session", async () => {
    verify.mockResolvedValue(null);
    const { GET, POST } = await import("@/app/api/onboarding/route");
    expect((await GET(req())).status).toBe(401);
    expect((await POST(req())).status).toBe(401);
  });
});

describe("/api/admin/onboarding", () => {
  it("est réservée à l'administrateur, lecture comprise", async () => {
    verify.mockResolvedValue({ u: "simon", role: "user" });
    const { GET, PUT } = await import("@/app/api/admin/onboarding/route");
    expect((await GET(req())).status).toBe(403);
    expect((await PUT(req({ all: true, pending: true }))).status).toBe(403);
  });

  it("rallume un compte, puis tous, sur la liste de Jellyfin et le compte local", async () => {
    verify.mockResolvedValue({ u: "victor", role: "admin" });
    const { GET, PUT } = await import("@/app/api/admin/onboarding/route");
    await PUT(req({ user: "simon", pending: true }));
    const one = await (await GET(req())).json();
    expect(one.accounts).toContainEqual({ name: "simon", pending: true });
    expect(one.accounts.map((a: { name: string }) => a.name)).toEqual(["maison", "simon", "victor"]);

    const all = await (await PUT(req({ all: true, pending: true }))).json();
    expect(all.accounts.every((a: { pending: boolean }) => a.pending)).toBe(true);

    // Et l'inverse : éteint pour tous, plus personne — la gestion dit la même chose que la table.
    const none = await (await PUT(req({ all: true, pending: false }))).json();
    expect(none.accounts.every((a: { pending: boolean }) => !a.pending)).toBe(true);
  });

  // 24/12/2026 : la liste ajoutait `config.app.adminUser`, « admin » par défaut — un compte que personne n'est.
  it("atteint le compte créé par l'assistant, et n'invente personne sans compte local", async () => {
    verify.mockResolvedValue({ u: "maison", role: "admin" });
    const { GET, PUT } = await import("@/app/api/admin/onboarding/route");
    expect((await PUT(req({ user: "maison", pending: false }))).status).toBe(200);
    expect((await PUT(req({ user: "admin", pending: true }))).status).toBe(400);
    localAdmin.mockReturnValueOnce(null);
    expect((await (await GET(req())).json()).accounts.map((a: { name: string }) => a.name)).toEqual(["simon", "victor"]);
  });

  it("refuse un compte inconnu et une requête sans état", async () => {
    verify.mockResolvedValue({ u: "victor", role: "admin" });
    const { PUT } = await import("@/app/api/admin/onboarding/route");
    expect((await PUT(req({ user: "personne", pending: true }))).status).toBe(400);
    expect((await PUT(req({ user: "simon" }))).status).toBe(400);
  });
});
