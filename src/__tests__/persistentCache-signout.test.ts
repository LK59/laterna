import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * Une réponse arrivée pendant la déconnexion ne se réécrit pas sur l'appareil (13/10/2026).
 *
 * `signOut` efface le cache, puis attend `/api/auth/logout` avant de recharger la page — plus d'une
 * seconde sur un réseau lent. Une requête déjà en vol (« Reprendre » au retour sur l'onglet, Ma
 * liste) qui répondait dans cet intervalle était réécrite une seconde plus tard sous le compte qui
 * partait : sa reprise restait sur un iPad partagé après « Se déconnecter ».
 */
afterEach(() => vi.unstubAllGlobals());

describe("cache du catalogue et déconnexion", () => {
  it("rien n'est réécrit après l'effacement de la déconnexion", async () => {
    const { fakeIndexedDb } = await import("./helpers/fakeIndexedDb");
    const cache = await import("@/lib/persistentCache");
    cache.resetPersistentCacheForTests();
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
    await cache.hydrateFromDisk("victor", { has: () => false, set: () => {} });

    await cache.clearPersistedCache();
    // La réponse d'une requête partie avant la déconnexion.
    cache.noteResponse("/api/jellyfin/resume", { items: [{ id: "film" }] });
    await new Promise((r) => setTimeout(r, 1300));

    expect(await cache.readAccountCache("victor")).toEqual([]);
    cache.resetPersistentCacheForTests();
  });

  // 24/12/2026 : le bouton du panneau Compte oubliait aussi qui est connecté, jusqu'au rechargement.
  it("« Vider le cache » efface tout, et la page garde son compte", async () => {
    const { fakeIndexedDb } = await import("./helpers/fakeIndexedDb");
    const cache = await import("@/lib/persistentCache");
    const { clearDeviceCache } = await import("@/lib/resumeCache/clearDeviceCache");
    cache.resetPersistentCacheForTests();
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    await cache.hydrateFromDisk("victor", { has: () => false, set: () => {} });
    cache.noteResponse("/api/jellyfin/resume", { items: [] });
    cache.flushPersistentWritesForTests();
    await vi.waitFor(async () => expect(await cache.readAccountCache("victor")).toHaveLength(1));

    await clearDeviceCache();
    expect(await cache.readAccountCache("victor")).toEqual([]);
    expect(cache.persistedCacheAccount()).toBe("victor");
    // Et la déconnexion, elle, l'oublie toujours.
    await cache.clearPersistedCache();
    expect(cache.persistedCacheAccount()).toBeNull();
    cache.resetPersistentCacheForTests();
  });

  // WebKit coupe la connexion d'une application laissée en arrière-plan, avec ou sans le dire.
  it("une connexion coupée est rouverte : la déconnexion efface quand même", async () => {
    const { fakeIndexedDb } = await import("./helpers/fakeIndexedDb");
    const cache = await import("@/lib/persistentCache");
    cache.resetPersistentCacheForTests();
    const idb = fakeIndexedDb();
    vi.stubGlobal("indexedDB", idb);
    const entry = { account: "victor", key: "/api/jellyfin/resume", savedAt: Date.now(), schema: cache.PERSISTED_CACHE_SCHEMA, data: { items: [] } };
    expect(await cache.writeEntries([entry])).toBe(true);

    // La connexion tenue ne vaut plus rien ; une nouvelle ouverture en donne une bonne.
    const db = idb.databases.get("cine-cache")!;
    const alive = db.transaction.bind(db);
    const realOpen = idb.open;
    const open = vi.spyOn(idb, "open").mockImplementationOnce((name: string) => {
      db.transaction = alive;
      return realOpen(name);
    });
    db.transaction = () => {
      throw new Error("InvalidStateError");
    };
    await cache.clearPersistedCache();
    expect(open).toHaveBeenCalledTimes(1);
    expect(await cache.readAccountCache("victor")).toEqual([]);
    cache.resetPersistentCacheForTests();
  });
});
