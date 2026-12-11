import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * P2 (remédiation de l'audit, 11/12/2026) : chaque entrée réussie par un lien de partage ouvrait une
 * session et un appareil Jellyfin, sans limite — les succès ne comptent plus au limiteur par lien (F32).
 * Qui a le code et le mot de passe remplissait `sessions` et la liste des appareils de Jellyfin.
 */

// Sa propre base : le test vide `shares` et `sessions`.
await vi.hoisted(async () => {
  const fsp = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  process.env.DATA_DIR = fsp.mkdtempSync(p.join(os.tmpdir(), "laterna-l9b-share-"));
});

const account = vi.hoisted(() => ({ created: [] as string[], signIns: 0 }));
vi.mock("@/lib/share/jellyfinAccount", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/share/jellyfinAccount")>();
  return {
    ...real,
    describeItem: async () => ({ type: "Movie", name: "Interstellar" }),
    createShareAccount: async () => {
      const id = `${account.created.length}`.padStart(32, "f");
      account.created.push(id);
      return { id, name: `partage-${id.slice(-8)}`, password: "secret-du-compte" };
    },
    signInShareAccount: async () => {
      account.signIns += 1;
      return { userId: account.created.at(-1)!, token: "jeton-jellyfin", deviceId: `cine-app-${account.signIns}` };
    },
    setShareAccountDisabled: async () => undefined,
    deleteShareAccount: async () => undefined,
  };
});
const revoked = vi.hoisted(() => [] as (string | null)[]);
vi.mock("@/lib/jellyfinRevoke", () => ({
  revokeJellyfinDevices: vi.fn(async (devices: (string | null)[]) => void revoked.push(...devices)),
}));

const MOVIE = "a".repeat(32);

beforeEach(async () => {
  account.created = [];
  account.signIns = 0;
  revoked.length = 0;
  const { getDb } = await import("@/lib/db");
  getDb().prepare("DELETE FROM shares").run();
  getDb().prepare("DELETE FROM sessions").run();
});

async function create() {
  const { createShare } = await import("@/lib/share/service");
  return createShare({ kind: "movie", itemId: MOVIE, radarrId: 12, sonarrId: null, label: "Paul", days: 7, createdBy: "victor", creatorJfId: null });
}

describe("P2 — un lien de partage garde un nombre borné de sessions vivantes", () => {
  it("au-delà du plafond, la session vue le moins récemment ferme, et son appareil est révoqué", async () => {
    const { share, password } = await create();
    const { redeemShare, SHARE_MAX_LIVE_SESSIONS } = await import("@/lib/share/service");
    const { getDb, sessionDb } = await import("@/lib/db");
    const { verifySessionFull } = await import("@/lib/session");
    const ctx = { ip: "1.2.3.4", device: "iPhone · Safari" };
    const t0 = Date.now();
    const first = await redeemShare(share.code, password, ctx, t0);
    // La première est la plus ancienne vue : elle partira la première.
    getDb().prepare("UPDATE sessions SET last_seen_at = ?").run(t0 - 3_600_000);
    const tokens = [first!.token];
    for (let i = 1; i < SHARE_MAX_LIVE_SESSIONS; i += 1) tokens.push((await redeemShare(share.code, password, ctx, t0))!.token);
    expect(sessionDb.listForUser(share.jfUserId!)).toHaveLength(SHARE_MAX_LIVE_SESSIONS);
    expect(revoked).toEqual([]);

    const extra = await redeemShare(share.code, password, ctx, t0);
    expect(extra).not.toBeNull();
    expect(sessionDb.listForUser(share.jfUserId!)).toHaveLength(SHARE_MAX_LIVE_SESSIONS);
    expect(await verifySessionFull(tokens[0])).toBeNull();
    expect(await verifySessionFull(tokens[1])).not.toBeNull();
    expect(await verifySessionFull(extra!.token)).not.toBeNull();
    expect(revoked).toEqual(["cine-app-1"]);
  });

  it("un usage ordinaire (quelques appareils, quelques retours) ne ferme rien", async () => {
    const { share, password } = await create();
    const { redeemShare } = await import("@/lib/share/service");
    const { verifySessionFull } = await import("@/lib/session");
    const tokens = [];
    for (let i = 0; i < 12; i += 1) tokens.push((await redeemShare(share.code, password, { ip: null, device: null }))!.token);
    for (const token of tokens) expect(await verifySessionFull(token)).not.toBeNull();
    expect(revoked).toEqual([]);
  });

  it("le plafond est par lien : un autre lien et un compte du foyer ne sont pas touchés", async () => {
    const a = await create();
    const b = await create();
    const { redeemShare, SHARE_MAX_LIVE_SESSIONS } = await import("@/lib/share/service");
    const { sessionDb } = await import("@/lib/db");
    sessionDb.create("foyer-1", "0123456789abcdef0123456789abcdef", null, "cine-app-foyer");
    // `signInShareAccount` (doublé) rend l'identifiant du dernier compte créé : b.
    for (let i = 0; i < SHARE_MAX_LIVE_SESSIONS + 3; i += 1) await redeemShare(b.share.code, b.password, { ip: null, device: null });
    expect(sessionDb.listForUser(b.share.jfUserId!)).toHaveLength(SHARE_MAX_LIVE_SESSIONS);
    expect(sessionDb.exists("foyer-1")).toBe(true);
    expect(a.share.jfUserId).not.toBe(b.share.jfUserId);
  });
});
