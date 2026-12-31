import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

/** Le tri emporte la bande-annonce gardée d'un titre (DECISIONS.md §198, §218) — une fois le titre parti, pas avant. */
const m = vi.hoisted(() => ({ dir: "", radarr: vi.fn(), sonarr: vi.fn(), tmdbId: 27205 as number | null, seasons: null as number[] | null }));
vi.mock("@/lib/dataDir", async () => {
  const [fs, os, path] = [await import("node:fs"), await import("node:os"), await import("node:path")];
  m.dir = fs.mkdtempSync(path.join(os.tmpdir(), "tri-annonce-"));
  return { DATA_DIR: m.dir };
});
vi.mock("@/lib/seriesRequest", () => ({ unfollowSeasons: async () => {} }));
vi.mock("@/lib/titleNames", () => ({
  getTitleExtras: (id: number | null, type: string) =>
    id === 27205 && type === "movie" ? { trailers: { fr: "francais_01", en: "english__01", es: null, de: "english__01" } } : id === 8 ? { trailers: { fr: "autrefilm01" } } : null,
}));
vi.mock("@/lib/clients/radarr", () => ({ radarr: { deleteMovieWithFiles: m.radarr } }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: { deleteSeriesWithFiles: m.sonarr, deleteEpisodeFiles: async () => {}, getEpisodes: async () => [] } }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: {} }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: {} }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { refreshLibrary: async () => {} } }));
vi.mock("@/lib/server-cache", () => ({ invalidateLibrary: () => {}, invalidateJellyfinLibrary: () => {}, invalidateByPrefix: () => {} }));
vi.mock("@/lib/tri/plan", () => ({
  forgetDiskIndex: () => {},
  planRemoval: async () => ({ fingerprint: "f", title: "Film", torrents: [], seasons: m.seasons, libraryFiles: [], episodeFileIds: [1], downloading: [], jellyseerrRequestIds: [], jellyseerrMediaId: null, freedBytesEstimate: 0, tmdbId: m.tmdbId }),
}));
vi.mock("@/lib/tri/collect", () => ({ forgetTriPayload: () => {} }));
vi.mock("@/lib/tri/removals", () => ({ recordRemoval: () => {} }));
vi.mock("@/lib/diskUsage", () => ({ dfStatsAsync: async () => ({ total: -1, used: -1, free: -1 }) }));
vi.mock("@/lib/taskLog", () => ({ taskLog: () => {} }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

const { executeRemoval } = await import("@/lib/tri/execute");
const remove = (kind: "movie" | "series" = "movie") =>
  executeRemoval({ kind, id: 1, fingerprint: "f", jellyseerrMediaId: null, requests: 0, year: null, requestedBy: [], sizeBytes: 0, by: "admin" });
const kept = () => readdirSync(join(m.dir, "trailers")).sort();
const ALL = ["autrefilm01.mp4", "english__01.json", "english__01.mp4", "francais_01.json", "francais_01.mp4"];

beforeEach(() => {
  m.radarr.mockReset().mockResolvedValue(undefined);
  m.sonarr.mockReset().mockResolvedValue(undefined);
  m.tmdbId = 27205;
  m.seasons = null;
  mkdirSync(join(m.dir, "trailers"), { recursive: true });
  for (const name of ALL) writeFileSync(join(m.dir, "trailers", name), "x");
});

it("part avec le titre, dans toutes les langues, sans toucher à celle d'un autre", async () => {
  expect((await remove()).steps.every((s) => s.ok)).toBe(true);
  expect(kept()).toEqual(["autrefilm01.mp4"]);
});

it("reste si Radarr n'a pas supprimé le titre", async () => {
  m.radarr.mockRejectedValue(new Error("injoignable"));
  expect((await remove()).steps[0]).toMatchObject({ step: "radarr", ok: false });
  expect(kept()).toEqual(ALL);
});

it("ne prend pas une série pour le film du même numéro, ni un titre sans numéro", async () => {
  await remove("series");
  m.tmdbId = null;
  await remove();
  expect(kept()).toEqual(ALL);
});

it("part avec la série entière, reste quand seules des saisons partent", async () => {
  m.tmdbId = 8;
  m.seasons = [1];
  expect((await remove("series")).steps.find((s) => s.step === "sonarr")).toMatchObject({ ok: true });
  expect(kept()).toEqual(ALL);
  m.seasons = null;
  await remove("series");
  expect(kept()).toEqual(ALL.filter((name) => !name.startsWith("autrefilm01")));
});
