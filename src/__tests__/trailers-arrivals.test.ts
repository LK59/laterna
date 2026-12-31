import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  trailers: { enabled: true, onArrival: true },
  titles: [] as { type: "movie" | "series"; tmdbId: number | null }[],
  complete: true,
  key: vi.fn(),
  fetch: vi.fn(),
  gone: false,
  subtitles: vi.fn(),
  on: true,
  users: [] as object[],
}));
vi.mock("@/lib/dataDir", async () => {
  const [fs, os, path] = [await import("node:fs"), await import("node:os"), await import("node:path")];
  return { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "arrivees-")) };
});
vi.mock("@/lib/config", () => ({ config: { trailers: m.trailers, app: { language: "fr" } } }));
vi.mock("@/lib/db", () => ({ userPrefsDb: { langsInUse: () => ["en", "xx"], getLang: (id: string, other: string) => (id === "anglais" ? "en" : other) } }));
vi.mock("@/lib/catalogueMembers", () => ({
  catalogueMembers: async () => ({ complete: m.complete, byJellyfinId: new Map(m.titles.map((t, i) => [String(i), t])) }),
}));
vi.mock("@/lib/trailers/resolve", () => ({ trailerKeyOf: m.key }));
vi.mock("@/lib/trailers/download", () => ({ ensureTrailer: m.fetch, trailerGone: () => m.gone }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { getUsers: async () => m.users } }));
vi.mock("@/lib/trailers/subtitles", () => ({ trailerSubtitles: m.subtitles, trailerSubtitlesOn: () => m.on }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

const { ARRIVALS_FILE, MAX_ARRIVALS, checkArrivals } = await import("@/lib/trailers/arrivals");
const film = (tmdbId: number) => ({ type: "movie" as const, tmdbId });
const asked = () => m.fetch.mock.calls.map(([key]) => key);
const HOUR = 3_600_000;

beforeEach(async () => {
  m.trailers.enabled = false;
  await checkArrivals(0);
  Object.assign(m, { titles: [film(1), film(2)], complete: true, gone: false, on: true, users: [] });
  m.subtitles.mockReset().mockResolvedValue([]);
  Object.assign(m.trailers, { enabled: true, onArrival: true });
  m.key.mockReset().mockImplementation(async (id: number, type: string, locale: string) => `${type}-${id}-${locale}`);
  m.fetch.mockReset().mockResolvedValue({ start: 0, bars: 0 });
  await checkArrivals(0);
});

describe("la bande-annonce d'un titre qui arrive", () => {
  it("ne demande rien pour ce qui était déjà là, puis prend celle du nouveau, dans les langues du foyer", async () => {
    expect(asked()).toEqual([]);
    m.titles = [film(1), film(2), film(3), { type: "series", tmdbId: 1 }, { type: "movie", tmdbId: null }];
    await checkArrivals(1);
    expect(asked()).toEqual(["movie-3-fr", "movie-3-en", "series-1-fr", "series-1-en"]);
    await checkArrivals(2);
    expect(m.fetch).toHaveBeenCalledTimes(4);
  });

  it("une même vidéo pour deux langues ne se demande qu'une fois", async () => {
    m.key.mockResolvedValue("la-meme");
    m.titles.push(film(3));
    await checkArrivals(1);
    expect(asked()).toEqual(["la-meme"]);
  });

  it("ses sous-titres se préparent aussitôt, une fois par langue que quelqu'un lirait", async () => {
    m.key.mockResolvedValue("la-meme");
    m.users = [
      { Id: "anglais", Configuration: { SubtitleLanguagePreference: "" } },
      { Id: "allemand", Configuration: { SubtitleLanguagePreference: "ger", SubtitleMode: "Default" } },
      { Id: "anglais-aussi", Configuration: { SubtitleLanguagePreference: "eng" } },
      { Id: "jamais", Configuration: { SubtitleLanguagePreference: "spa", SubtitleMode: "None" } },
      { Id: "ferme", Configuration: { SubtitleLanguagePreference: "ita" }, Policy: { IsDisabled: true } },
    ];
    m.titles.push(film(3));
    await checkArrivals(1);
    expect(m.subtitles.mock.calls).toEqual([["la-meme", "en"], ["la-meme", "de"]]);
    // Coupés, rien ne part ; la vidéo, elle, arrive toujours.
    m.on = false;
    m.titles.push(film(4));
    m.key.mockResolvedValue("une-autre");
    await checkArrivals(2);
    expect(asked()).toEqual(["la-meme", "une-autre"]);
    expect(m.subtitles).toHaveBeenCalledTimes(2);
  });

  it("un service en panne ne fait passer aucun titre pour parti puis arrivé", async () => {
    m.complete = false;
    m.titles = [];
    await checkArrivals(1);
    Object.assign(m, { complete: true, titles: [film(1), film(2)] });
    await checkArrivals(2);
    expect(asked()).toEqual([]);
  });

  it("une bibliothèque entière qui apparaît n'est pas téléchargée", async () => {
    m.titles = Array.from({ length: MAX_ARRIVALS + 3 }, (_, i) => film(i + 1));
    await checkArrivals(1);
    await checkArrivals(HOUR);
    expect(asked()).toEqual([]);
  });

  it("un échec, ou pas encore de bande-annonce : trois autres essais espacés, puis plus rien", async () => {
    m.key.mockImplementation(async (_id: number, _type: string, locale: string) => (locale === "fr" ? "une-video" : null));
    m.fetch.mockResolvedValue(null);
    m.titles.push(film(3));
    for (const at of [1, 60_000, HOUR, 2 * HOUR, 5 * HOUR, 30 * HOUR, 300 * HOUR]) await checkArrivals(at);
    expect(m.fetch).toHaveBeenCalledTimes(4);
    expect(JSON.parse(readFileSync(ARRIVALS_FILE, "utf8")).pending).toEqual([]);
  });

  it("une vidéo supprimée de YouTube n'est pas redemandée", async () => {
    m.fetch.mockResolvedValue(null);
    m.gone = true;
    m.titles.push(film(3));
    await checkArrivals(1);
    await checkArrivals(HOUR);
    expect(m.fetch).toHaveBeenCalledTimes(2);
  });

  it("coupée, elle oublie ; rallumée, elle repart de ce qui est là", async () => {
    m.trailers.onArrival = false;
    await checkArrivals(1);
    expect(existsSync(ARRIVALS_FILE)).toBe(false);
    m.titles.push(film(3));
    m.trailers.onArrival = true;
    await checkArrivals(2);
    expect(asked()).toEqual([]);
  });
});
