import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { OfflineDownload } from "@/lib/offline/downloads";

/**
 * Ce qui faisait perdre ou tourner en rond un téléchargement hors ligne (chasse du 24/12/2026, §109) :
 * l'appareil plein, « Réessayer » refusé, un autre onglet passé devant, un retrait relu trop tôt.
 */

const metas = new Map<string, OfflineDownload>();
const sizes = new Map<string, number>();
let writeError: string | null = null;
const writes = vi.fn();
const reset = vi.fn();

const kept = () => [...new Set([...metas.keys(), ...sizes.keys()])];
vi.mock("@/lib/persistentCache", () => ({ persistedCacheAccount: () => "acc" }));
vi.mock("@/lib/reportClientError", () => ({ reportClientError: vi.fn() }));
vi.mock("@/lib/offline/deviceStore", () => ({
  deviceStoreSupported: () => true,
  isDeviceStoreError: (e: { deviceStore?: boolean }) => e?.deviceStore === true,
  resetDeviceStore: () => reset(),
  deviceStore: {
    list: async () => kept(),
    files: async (_a: string, id: string) => [...(metas.has(id) ? ["meta.json"] : []), ...(sizes.has(id) ? ["video.mp4"] : [])],
    readMeta: async (_a: string, id: string) => (metas.has(id) ? structuredClone(metas.get(id)) : null),
    videoSize: async (_a: string, id: string) => sizes.get(id) ?? 0,
    writeMeta: async (_a: string, id: string, meta: OfflineDownload) => void metas.set(id, structuredClone(meta)),
    remove: async (_a: string, id: string) => {
      metas.delete(id);
      sizes.delete(id);
    },
    truncateVideo: async (_a: string, id: string) => void sizes.set(id, 0),
    writeVideo: async (_a: string, id: string, at: number, chunk: Uint8Array) => {
      writes();
      if (writeError) throw Object.assign(new Error(writeError), { deviceStore: true });
      sizes.set(id, at + chunk.byteLength);
    },
    writePoster: async () => {},
  },
}));

const film = (change: Partial<OfflineDownload> = {}): OfflineDownload =>
  ({
    id: "f1",
    itemId: "item-f1",
    radarrId: 1,
    title: "Un film",
    year: null,
    runtimeSeconds: 6000,
    quality: "high",
    codec: "hevc",
    audioIndex: 2,
    audioLabel: "Français",
    audioTracks: [],
    generation: 1,
    expectedBytes: 100,
    serverBytes: 100,
    serverDone: true,
    bytes: 0,
    state: "downloading",
    error: null,
    createdAt: 1,
    positionSeconds: 1234,
    hasPoster: false,
    trickplay: null,
    artwork: null,
    ...change,
  }) as OfflineDownload;

/** Le serveur : une version finie de cent octets, sauf ce que le test remplace. */
const job = (id = "f1", change = {}) => ({ id, status: "done", bytes: 100, expectedBytes: 100, generation: 1, runtimeSeconds: 6000, error: null, ...change });
let status: () => Response | Promise<Response>;
let post: () => Response | Promise<Response>;
let del: () => Response | Promise<Response>;
const ranges = vi.fn();
const posted = vi.fn();
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });

async function load() {
  const m = await import("@/lib/offline/downloads");
  await m.initOfflineDownloads();
  return m;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  metas.clear();
  sizes.clear();
  writeError = null;
  for (const spy of [writes, reset, ranges, posted]) spy.mockClear();
  status = () => json({ job: job() });
  post = () => json({ job: job() });
  del = () => new Response(null, { status: 204 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") return del();
      if (init?.method === "POST") {
        posted(JSON.parse(String(init.body)));
        return post();
      }
      if (url.endsWith("/file")) {
        ranges();
        const [from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("Range")!)!.slice(1).map(Number);
        return new Response(new Uint8Array(to - from + 1), { status: 206, headers: { "X-Offline-Generation": "1" } });
      }
      if (url.startsWith("/api/offline/jobs/")) return status();
      return new Response(null, { status: 204 });
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("l'appareil ne peut plus enregistrer", () => {
  it("plein : en pause, dit, et le morceau n'est pas redemandé sans fin", async () => {
    metas.set("f1", film());
    writeError = "QuotaExceededError: plus de place";
    const m = await load();
    await vi.waitFor(() => expect(m.offlineDownloadById("f1")?.state).toBe("paused"));
    expect(m.offlineDownloadById("f1")?.deviceFull).toBe(true);
    expect(metas.get("f1")).toMatchObject({ state: "paused", deviceFull: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ranges).toHaveBeenCalledTimes(1);
    // Le stockage n'est pas relancé : un film lu hors ligne au même moment échouerait avec lui.
    expect(reset).not.toHaveBeenCalled();

    // La place faite, « Reprendre » finit le téléchargement et efface l'avis.
    writeError = null;
    await m.resumeOfflineDownload("f1");
    await vi.waitFor(() => expect(m.offlineDownloadById("f1")?.state).toBe("done"));
    expect(m.offlineDownloadById("f1")?.deviceFull).toBe(false);
  });

  it("une autre erreur d'écriture : le stockage est relancé, puis la pause après six essais sans rien écrire", async () => {
    metas.set("f1", film());
    writeError = "InvalidStateError: verrouillé";
    const m = await load();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(m.offlineDownloadById("f1")?.state).toBe("downloading");
    expect(reset).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(m.offlineDownloadById("f1")).toMatchObject({ state: "paused", deviceFull: true });
    expect(writes).toHaveBeenCalledTimes(6);
  });
});

describe("« Réessayer » un échec", () => {
  it("refusé ou sans réseau : l'échec reste, avec ses choix et sa position, et l'erreur est rendue", async () => {
    metas.set("f1", film({ state: "failed", error: "La préparation a échoué" }));
    const m = await load();
    post = () => json({ error: "Déjà 50 téléchargements", code: "offline-limit" }, 429);
    await expect(m.retryOfflineDownload("f1")).rejects.toMatchObject({ code: "offline-limit" });
    post = () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(m.retryOfflineDownload("f1")).rejects.toThrow();
    expect(m.offlineDownloadById("f1")).toMatchObject({ state: "failed", quality: "high", audioIndex: 2, positionSeconds: 1234 });
    expect(metas.get("f1")?.state).toBe("failed");
  });

  it("accepté : les mêmes choix, et le téléchargement repart — même version ou nouvelle", async () => {
    metas.set("f1", film({ state: "failed", bytes: 40 }));
    sizes.set("f1", 40);
    const m = await load();
    await m.retryOfflineDownload("f1");
    expect(posted).toHaveBeenCalledWith({ itemId: "item-f1", audioIndex: 2, quality: "high", codec: "hevc", origin: "retry" });
    await vi.waitFor(() => expect(m.offlineDownloadById("f1")?.state).toBe("done"));
    expect(sizes.get("f1")).toBe(100);
  });

  it("un épisode redemandé avec d'autres choix sous la même version : les nouveaux choix comptent", async () => {
    const episode = { seriesId: "s", seriesTitle: "Une série", season: 1, episode: 1, autoNext: true, audioLanguage: "fr" } as unknown as NonNullable<OfflineDownload["episode"]>;
    metas.set("f1", film({ state: "failed", episode }));
    const m = await load();
    const { itemId, radarrId, title, year, runtimeSeconds, audioIndex, audioLabel, audioTracks, quality, codec } = film();
    await m.startOfflineDownload({ itemId, radarrId, title, year, runtimeSeconds, audioIndex, audioLabel, audioTracks, quality, codec, episode: { ...episode, autoNext: false } });
    expect(m.offlineDownloadById("f1")?.episode).toEqual({ ...episode, autoNext: false });
    expect(metas.get("f1")?.episode?.autoNext).toBe(false);
    await vi.waitFor(() => expect(m.offlineDownloadById("f1")?.state).toBe("done"));
  });

  it("une version neuve remplace l'échec : une seule ligne", async () => {
    metas.set("f1", film({ state: "failed" }));
    const m = await load();
    post = () => json({ job: job("f2") });
    status = () => json({ job: job("f2") });
    await m.retryOfflineDownload("f1");
    expect(m.offlineDownloadById("f1")).toBeNull();
    expect(m.offlineDownloadById("f2")?.audioIndex).toBe(2);
    expect(kept()).not.toContain("f1");
  });
});

describe("deux onglets", () => {
  /** Une page qui attend la réponse du serveur, pendant que l'autre avance. */
  async function stale() {
    metas.set("f1", film({ bytes: 10, serverDone: false }));
    sizes.set("f1", 10);
    let first = true;
    status = () => {
      if (!first) return new Response("", { status: 404 });
      first = false;
      return new Response("", { status: 502 });
    };
    const m = await load();
    await vi.advanceTimersByTimeAsync(100);
    return m;
  }

  it("l'autre a tout fini et le serveur a libéré sa copie : « téléchargé », jamais « échec »", async () => {
    const m = await stale();
    metas.set("f1", film({ bytes: 100, state: "done" }));
    sizes.set("f1", 100);
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.offlineDownloadById("f1")).toMatchObject({ state: "done", bytes: 100 });
    expect(metas.get("f1")?.state).toBe("done");
  });

  it("l'autre l'a supprimé : la ligne s'en va, sans recréer son dossier", async () => {
    const m = await stale();
    metas.delete("f1");
    sizes.delete("f1");
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.offlineDownloadById("f1")).toBeNull();
    expect(kept()).toEqual([]);
  });

  it("la version effacée du serveur reste un échec quand le dossier est là", async () => {
    const m = await stale();
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.offlineDownloadById("f1")?.state).toBe("failed");
  });
});

it("le seul téléchargement, supprimé sur un réseau lent, ne revient pas quand la liste est relue", async () => {
  metas.set("f1", film({ state: "done", bytes: 100 }));
  sizes.set("f1", 100);
  const m = await load();
  let answer = () => {};
  del = () => new Promise<Response>((resolve) => (answer = () => resolve(new Response(null, { status: 204 }))));
  const removal = m.removeOfflineDownload("f1");
  // Une fiche s'ouvre pendant que le serveur tarde : le dossier est encore là.
  await m.initOfflineDownloads();
  expect(m.offlineDownloadById("f1")).toBeNull();
  answer();
  await removal;
  await m.initOfflineDownloads();
  expect(m.offlineDownloadById("f1")).toBeNull();
  expect(kept()).toEqual([]);
});
