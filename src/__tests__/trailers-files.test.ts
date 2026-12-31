import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Son propre dossier : le ménage efface tout ce qu'il trouve dans `data/trailers`.
const dir = vi.hoisted(() => ({ data: "", keep: true, free: 50 * 1024 ** 3 }));
vi.mock("@/lib/dataDir", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  dir.data = fs.mkdtempSync(path.join(os.tmpdir(), "trailers-"));
  return { DATA_DIR: dir.data };
});
vi.mock("@/lib/config", () => ({ config: { trailers: { get keep() { return dir.keep; } } } }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, statfs: async () => ({ bavail: dir.free, bsize: 1 }) };
});

const { MIN_FREE_BYTES, TRAILERS_DIR, clearTrailers, makeRoom, readCues, readFacts, removeTrailer, serveTrailer, trailerStorage, trailerStored, writeCues, writeFacts } =
  await import("@/lib/trailers/files");

const put = async (key: string, bytes: number, seenAt: number) => {
  await mkdir(TRAILERS_DIR, { recursive: true });
  const path = join(TRAILERS_DIR, `${key}.mp4`);
  await writeFile(path, Buffer.from(Array.from({ length: bytes }, (_, i) => i % 256)));
  await utimes(path, seenAt, seenAt);
};
const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";

beforeEach(async () => {
  dir.keep = true;
  dir.free = 50 * 1024 ** 3;
  await clearTrailers();
});

describe("leurs sous-titres", () => {
  it("se gardent par langue, et partent avec la vidéo", async () => {
    const cues = [{ start: 1, end: 2, text: "Bonjour." }];
    await put(A, 10, 1000);
    await writeCues(A, "fr", cues);
    await writeCues(A, "en", []);
    expect(await readCues(A, "fr")).toEqual(cues);
    expect(await readCues(A, "en")).toEqual([]);
    expect(await readCues(A, "de")).toBeNull();
    await removeTrailer(A);
    expect(await readdir(TRAILERS_DIR)).toEqual([]);
  });
});

describe("les bandes-annonces gardées", () => {
  it("n'en efface jamais une seule quand elles sont réglées « gardées », même le disque plein", async () => {
    await put(A, 10, 1000);
    dir.free = MIN_FREE_BYTES - 1;
    expect(await makeRoom(B)).toBe(false);
    expect((await trailerStorage()).count).toBe(1);
  });
  it("fait de la place sinon, la moins récemment vue d'abord", async () => {
    dir.keep = false;
    await put(A, 10, 1000);
    await put(B, 10, 2000);
    dir.free = MIN_FREE_BYTES - 5;
    expect(await makeRoom("ccccccccccc")).toBe(true);
    expect(await trailerStored(A)).toBe(false);
    expect(await trailerStored(B)).toBe(true);
  });
  it("n'efface pas celle qu'on vient de ranger", async () => {
    dir.keep = false;
    await put(A, 10, 1000);
    dir.free = MIN_FREE_BYTES - 5;
    expect(await makeRoom(A)).toBe(false);
    expect(await trailerStored(A)).toBe(true);
  });
  it("les efface toutes, avec ce que l'analyse en a lu", async () => {
    await put(A, 10, 1000);
    await writeFacts(A, { start: 6, bars: 0.13 });
    expect(await readFacts(A)).toEqual({ start: 6, bars: 0.13 });
    expect(await clearTrailers()).toBe(1);
    expect(await readdir(TRAILERS_DIR)).toEqual([]);
    expect(await readFacts(A)).toBeNull();
  });
});

describe("servir le fichier par plages", () => {
  const bytes = async (range: string | null, head = false) => {
    const res = await serveTrailer(A, range, head);
    return { status: res.status, range: res.headers.get("content-range"), length: res.headers.get("content-length"), body: [...new Uint8Array(await res.arrayBuffer())] };
  };
  beforeEach(() => put(A, 100, 1000));

  it("rend tout, une plage, la fin", async () => {
    expect((await bytes(null)).body).toHaveLength(100);
    expect(await bytes("bytes=10-12")).toMatchObject({ status: 206, range: "bytes 10-12/100", body: [10, 11, 12] });
    expect(await bytes("bytes=-2")).toMatchObject({ status: 206, range: "bytes 98-99/100", body: [98, 99] });
    expect(await bytes("bytes=95-500")).toMatchObject({ range: "bytes 95-99/100" });
  });
  it("refuse une plage hors du fichier, et ne rend aucun octet à HEAD", async () => {
    expect(await bytes("bytes=200-")).toMatchObject({ status: 416, range: "bytes */100" });
    expect(await bytes("lignes=1-2")).toMatchObject({ status: 416 });
    expect(await bytes(null, true)).toMatchObject({ status: 200, body: [] });
  });
  it("n'écrit jamais Content-Length lui-même (§131)", async () => {
    expect((await bytes(null)).length).toBeNull();
  });
  it("répond 204 à une absente ou à une clé qui n'en est pas une, jamais 404", async () => {
    expect((await serveTrailer(B, null, false)).status).toBe(204);
    expect((await serveTrailer("../../cine.db", null, false)).status).toBe(204);
  });
});
