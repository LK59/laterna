import { beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";

/** Les demandes « regardées » de l'Activité (24/12/2026) : par leur auteur, après la demande, et la saison demandée. */
const { DIR } = vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const DIR = mkdtempSync(`${tmpdir()}/cine-activity-requests-`);
  process.env.DATA_DIR = DIR;
  return { DIR };
});
const m = vi.hoisted(() => ({ requests: [] as unknown[] }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: {} }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: { getRecentRequests: async () => ({ results: m.requests }) } }));
vi.mock("@/lib/jellyseerr-enrich", () => ({ enrichRequests: async (r: unknown) => r }));
vi.mock("@/lib/server-cache", () => ({
  cachedJellyfinMoviesAdmin: async () => [{ Id: "heat", ProviderIds: { Tmdb: "949" } }],
  cachedJellyfinSeriesAdmin: async () => [{ Id: "lost", Name: "Lost", ProviderIds: { Tmdb: "4607" } }],
}));

import { requestStats } from "@/lib/activity/dashboard";

const NOW = Date.now();
const DAY = 24 * 3600_000;
const watch = (daysAgo: number, itemId: string, title: string) => ({ timestamp: new Date(NOW - daysAgo * DAY).toISOString(), kind: "start", session: `${itemId}-${title}-${daysAgo}`, user: "Anna", itemId, title });
const request = (mediaType: string, tmdbId: number, seasons?: number[]) => ({
  id: 1, status: 2, type: mediaType, createdAt: new Date(NOW - 5 * DAY).toISOString(), requestedBy: { displayName: "Anna" },
  media: { mediaType, tmdbId, status: 5 }, ...(seasons ? { seasons: seasons.map((seasonNumber) => ({ seasonNumber })) } : {}),
});
const watchedDaysAgo = async (req: unknown, ...lines: object[]) => {
  m.requests = [req];
  (await import("@/lib/activity/logReader")).__testing.reset();
  fs.writeFileSync(`${DIR}/logs/player.log`, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const at = (await requestStats(NOW)).all[0].watchedAt;
  return at === null ? null : Math.round((NOW - at) / DAY);
};

beforeEach(() => fs.mkdirSync(`${DIR}/logs`, { recursive: true }));

it("un film déjà lancé avant sa demande compte à la séance d'après", async () => {
  expect(await watchedDaysAgo(request("movie", 949), watch(20, "heat", "Heat"), watch(3, "heat", "Heat"), watch(1, "heat", "Heat"))).toBe(3);
  expect(await watchedDaysAgo(request("movie", 949), watch(20, "heat", "Heat"))).toBeNull();
});

it("d'une série, seule la saison demandée compte ; toutes quand Seerr ne les dit pas", async () => {
  const lines = [watch(20, "e1", "Lost — S01E01 · Pilot"), watch(4, "e2", "Lost — S01E02 · Suite"), watch(2, "e3", "Lost — S02E01 · Homme")];
  expect(await watchedDaysAgo(request("tv", 4607, [2]), ...lines)).toBe(2);
  expect(await watchedDaysAgo(request("tv", 4607), ...lines)).toBe(4);
  expect(await watchedDaysAgo(request("tv", 4607, [3]), ...lines)).toBeNull();
});
