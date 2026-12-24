import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * L'heure donnée avec la liste des torrents est celle où qBittorrent l'a vraiment envoyée (24/12/2026).
 * `withCache` ressert la dernière liste quand il ne répond plus : datée de l'instant, elle ferait passer
 * pour frais un état vieux de plusieurs heures, et la surveillance annoncerait n'importe quoi au
 * démarrage suivant (`restoreTorrentWatch`).
 */
const { getTorrents } = vi.hoisted(() => ({ getTorrents: vi.fn() }));
vi.mock("@/lib/db", () => ({ kvCacheDb: { get: () => undefined, set: () => {} } }));
vi.mock("@/lib/clients/radarr", () => ({ radarr: {} }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: {} }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: {} }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: {} }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: { getTorrents } }));

import { cachedTorrentsSeen, TTL } from "@/lib/server-cache";

const T0 = new Date("2026-12-24T12:00:00Z").getTime();
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("cachedTorrentsSeen", () => {
  it("la date n'avance que quand qBittorrent répond, jamais quand la dernière liste est resservie", async () => {
    const list = [{ hash: "h1", name: "Film", state: "downloading" }];
    getTorrents.mockResolvedValueOnce(list);
    expect(await cachedTorrentsSeen()).toEqual({ torrents: list, seenAt: T0 });

    // Muet : la même liste, à la même date, au premier échec comme bien plus tard.
    getTorrents.mockRejectedValue(new Error("ECONNREFUSED"));
    for (const after of [TTL.VERY_SHORT + 1, 2 * 3600_000]) {
      const calls = getTorrents.mock.calls.length;
      vi.setSystemTime(T0 + after);
      expect(await cachedTorrentsSeen()).toEqual({ torrents: list, seenAt: T0 });
      expect(getTorrents.mock.calls.length).toBe(calls + 1);
    }

    // Revenu : la date suit de nouveau.
    getTorrents.mockResolvedValue([]);
    vi.setSystemTime(T0 + 3 * 3600_000);
    expect(await cachedTorrentsSeen()).toEqual({ torrents: [], seenAt: T0 + 3 * 3600_000 });
  });
});
