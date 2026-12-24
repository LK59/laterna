import { describe, it, expect, vi, afterEach } from "vitest";

// Le module importe les clients et la base : on ne teste ici que sa mécanique en mémoire.
const disk = new Map<string, { value: unknown; fetchedAt: number }>();
vi.mock("@/lib/db", () => ({
  kvCacheDb: {
    get: (key: string) => disk.get(key),
    set: (key: string, value: unknown, fetchedAt: number) => disk.set(key, { value, fetchedAt }),
  },
}));
vi.mock("@/lib/clients/radarr", () => ({ radarr: {} }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: {} }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: {} }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: {} }));

import { withCache, withCacheSafe, withPersistentCache, invalidateKey, invalidateByPrefix } from "@/lib/server-cache";

/** Une réponse qu'on libère à la main, pour placer l'invalidation pendant le trajet. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("invalidation pendant une requête en vol", () => {
  it("l'appel d'après repart d'une requête neuve, et l'ancienne réponse n'est pas gardée", async () => {
    const old = deferred<string>();
    const first = withCache("t:a", 60_000, () => old.promise);
    invalidateKey("t:a");
    // Avant le correctif : cet appel se joignait à la requête d'avant l'invalidation.
    const second = withCache("t:a", 60_000, async () => "neuf");
    expect(await second).toBe("neuf");
    old.resolve("ancien");
    // Qui attendait la première la reçoit — mais elle n'écrase pas la valeur neuve.
    expect(await first).toBe("ancien");
    expect(await withCache("t:a", 60_000, async () => "jamais appelé")).toBe("neuf");
  });

  it("par préfixe aussi, même quand la clé n'a encore rien en cache", async () => {
    const old = deferred<number>();
    const first = withCache("jf:items", 60_000, () => old.promise);
    invalidateByPrefix("jf:");
    old.resolve(1);
    await first;
    expect(await withCache("jf:items", 60_000, async () => 2)).toBe(2);
  });

  it("une requête en vol qui finit ne retire pas celle, plus récente, qui l'a remplacée", async () => {
    const old = deferred<string>();
    const fresh = deferred<string>();
    const first = withCache("t:b", 60_000, () => old.promise);
    invalidateKey("t:b");
    const second = withCache("t:b", 60_000, () => fresh.promise);
    old.resolve("ancien");
    await first;
    // Un troisième appel se joint à la requête neuve, toujours en vol.
    let calls = 0;
    const third = withCache("t:b", 60_000, async () => {
      calls += 1;
      return "autre";
    });
    fresh.resolve("neuf");
    expect(await second).toBe("neuf");
    expect(await third).toBe("neuf");
    expect(calls).toBe(0);
  });

  it("le cache persistant suit la même règle", async () => {
    const old = deferred<string>();
    const first = withPersistentCache("p:a", 60_000, () => old.promise);
    invalidateKey("p:a");
    const second = withPersistentCache("p:a", 60_000, async () => "neuf");
    expect(await second).toBe("neuf");
    old.resolve("ancien");
    expect(await first).toBe("ancien");
    expect(disk.get("p:a")?.value).toBe("neuf");
    expect(await withPersistentCache("p:a", 60_000, async () => "jamais appelé")).toBe("neuf");
  });
});

// 18/11/2026 (chasse de nuit) : le catalogue attend le visuel de chacun de ses titres (`getTitleArt`), et
// une entrée expirée sur disque faisait attendre TMDB — jusqu'à son délai de 8 s pendant une panne — alors
// que la valeur d'hier était là. `serveStale` la rend tout de suite et recalcule derrière.
describe("withPersistentCache — serveStale", () => {
  it("rend la valeur expirée sans attendre l'amont, puis garde la fraîche", async () => {
    disk.set("s:a", { value: "hier", fetchedAt: Date.now() - 30 * 24 * 3600_000 });
    const upstream = deferred<string>();
    let calls = 0;
    const served = await withPersistentCache("s:a", 60_000, () => {
      calls += 1;
      return upstream.promise;
    }, { serveStale: true });
    expect(served).toBe("hier");
    expect(calls).toBe(1);
    // Pendant le recalcul : la même valeur, sans second appel.
    expect(await withPersistentCache("s:a", 60_000, async () => "jamais appelé", { serveStale: true })).toBe("hier");
    upstream.resolve("aujourd'hui");
    await upstream.promise;
    await Promise.resolve();
    expect(disk.get("s:a")?.value).toBe("aujourd'hui");
    expect(await withPersistentCache("s:a", 60_000, async () => "jamais appelé", { serveStale: true })).toBe("aujourd'hui");
  });

  it("sans l'option, l'appelant attend toujours l'amont", async () => {
    disk.set("s:b", { value: "hier", fetchedAt: Date.now() - 30 * 24 * 3600_000 });
    expect(await withPersistentCache("s:b", 60_000, async () => "frais")).toBe("frais");
  });

  it("un recalcul en échec laisse la valeur d'avant", async () => {
    disk.set("s:c", { value: "hier", fetchedAt: Date.now() - 30 * 24 * 3600_000 });
    expect(await withPersistentCache("s:c", 60_000, () => Promise.reject(new Error("TMDB en panne")), { serveStale: true })).toBe("hier");
    await new Promise((r) => setTimeout(r, 0));
    expect(disk.get("s:c")?.value).toBe("hier");
  });
});

// 24/12/2026 : la source en panne, la dernière valeur connue passait pour sa réponse du moment.
describe("une valeur resservie faute de réponse", () => {
  const down = () => Promise.reject(new Error("panne"));
  afterEach(() => vi.useRealTimers());

  it("`noFallback` lève, que l'échec soit le sien, celui d'une requête partagée, ou déjà resservi", async () => {
    await withCache("n:a", 0, async () => "ancien");
    await expect(withCache("n:a", 60_000, down, { noFallback: true })).rejects.toThrow("panne");
    // Une requête en vol partie d'un écran, qui se replie : chacun le sien.
    let fail!: (e: Error) => void;
    const shown = withCache("n:a", 60_000, () => new Promise<string>((_, reject) => (fail = reject)));
    const strict = withCache("n:a", 60_000, async () => "jamais appelé", { noFallback: true });
    fail(new Error("panne"));
    await expect(strict).rejects.toThrow("panne");
    expect(await shown).toBe("ancien");
    // La valeur resservie est en mémoire : bonne à montrer, pas à décider.
    expect(await withCache("n:a", 60_000, async () => "jamais appelé")).toBe("ancien");
    expect(await withCache("n:a", 60_000, async () => "neuf", { noFallback: true })).toBe("neuf");
  });

  it("`withCacheSafe` la dit périmée, sans clignoter pour un échec isolé", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = Date.now();
    expect(await withCacheSafe("n:b", 5_000, async () => 1)).toMatchObject({ data: 1, stale: false });
    vi.setSystemTime(at + 6_000);
    expect(await withCacheSafe("n:b", 5_000, down)).toMatchObject({ data: 1, available: true, stale: false, updatedAt: at });
    vi.setSystemTime(at + 60_000);
    expect(await withCacheSafe("n:b", 5_000, down)).toMatchObject({ data: 1, available: true, stale: true, updatedAt: at });
  });
});
