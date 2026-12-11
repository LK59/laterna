import { describe, it, expect, vi, beforeEach } from "vitest";
import { deflateRawSync } from "node:zlib";
import { randomBytes } from "node:crypto";

/**
 * La lecture d'un EPUB par plages ne garde jamais plus que ce qu'elle a demandé (audit de sécurité du
 * 10/12/2026, F68) : la position et la taille du répertoire central viennent du fichier, et une réponse
 * entière (200) — à une plage invalide, ou d'un serveur qui ignore `Range` — était gardée en mémoire
 * en entier, quelle que soit la taille du livre.
 */
await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "laterna-books-plages-"));
});
vi.mock("@/lib/config", () => ({ config: { jellyfin: { url: "http://jf", apiKey: "k" } } }));
const upstream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jellyfinBreaker", () => ({ passJellyfinFetch: (...a: unknown[]) => upstream(...a), jellyfinFetch: (...a: unknown[]) => upstream(...a) }));

import { EpubDefectError, readEpubMeta } from "@/lib/books/epubMeta";

/** Un petit zip écrit à la main (même forme que `books-metadata.test.ts`). */
function zip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(text.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(text.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const OPF = `<package><metadata><meta name="calibre:series" content="Cherub"/><meta name="calibre:series_index" content="3"/></metadata></package>`;
const EPUB = zip({
  mimetype: "application/epub+zip",
  "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
  "OEBPS/content.opf": OPF,
  // Incompressible et plus grand que la fin lue (64 Kio) : le répertoire central est hors de la fin.
  "OEBPS/chapitre.xhtml": randomBytes(300_000).toString("base64"),
});

/** Le corps d'une réponse en morceaux de 16 Kio, en comptant ce que le lecteur en a tiré. */
function counted(bytes: Buffer): { body: ReadableStream<Uint8Array>; pulled: () => number } {
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      const next = Math.min(bytes.length, at + 16 * 1024);
      controller.enqueue(new Uint8Array(bytes.subarray(at, next)));
      at = next;
    },
  });
  return { body, pulled: () => at };
}

const ranges: string[] = [];
let pulled: (() => number)[] = [];

/** Un serveur qui ignore `Range` : le fichier entier, toujours, en 200. */
function serveWhole(file: Buffer) {
  ranges.length = 0;
  pulled = [];
  upstream.mockImplementation(async (_url: string, init: RequestInit) => {
    ranges.push(new Headers(init.headers).get("range") ?? "");
    const stream = counted(file);
    pulled.push(stream.pulled);
    return new Response(stream.body, { status: 200 });
  });
}

/** Un serveur qui honore `Range` comme Jellyfin. */
function servePartial(file: Buffer) {
  ranges.length = 0;
  upstream.mockImplementation(async (_url: string, init: RequestInit) => {
    const header = new Headers(init.headers).get("range") ?? "";
    ranges.push(header);
    const r = /bytes=(-?\d+)-?(\d*)/.exec(header);
    let start = Number(r?.[1] ?? 0);
    let end = r?.[2] ? Number(r[2]) : file.length - 1;
    if (start < 0) {
      start = Math.max(0, file.length + start);
      end = file.length - 1;
    }
    end = Math.min(end, file.length - 1);
    // Une plage invalide (fin avant le début) : le fichier entier, comme ASP.NET Core.
    if (end < start) return new Response(new Uint8Array(file), { status: 200 });
    return new Response(new Uint8Array(file.subarray(start, end + 1)), { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${file.length}` } });
  });
}

/** Le même EPUB dont la fin annonce un autre répertoire central. */
function withDirectory(file: Buffer, cdSize: number, cdOffset: number): Buffer {
  const copy = Buffer.from(file);
  copy.writeUInt32LE(cdSize, copy.length - 22 + 12);
  copy.writeUInt32LE(cdOffset, copy.length - 22 + 16);
  return copy;
}

const sizeOf = (header: string) => {
  const r = /bytes=(\d+)-(\d+)/.exec(header);
  return r ? Number(r[2]) - Number(r[1]) + 1 : 0;
};

describe("la lecture d'un EPUB par plages, bornée (F68)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lit toujours un EPUB ordinaire, par plages", async () => {
    servePartial(EPUB);
    expect(await readEpubMeta("a".repeat(32))).toMatchObject({ series: "Cherub", seriesIndex: 3 });
  });

  it("d'un serveur qui ignore `Range`, lit quand même — sans garder ni tirer le livre au-delà de ce qu'il faut", async () => {
    serveWhole(EPUB);
    expect(await readEpubMeta("b".repeat(32))).toMatchObject({ series: "Cherub", seriesIndex: 3 });
    // La fin du fichier se lit en entier (il faut atteindre la fin) ; container.xml et l'OPF, au début,
    // s'arrêtent dès leur fenêtre passée.
    expect(pulled.slice(1).every((p) => p() < EPUB.length / 2)).toBe(true);
  });

  it("ne demande pas un répertoire central démesuré", async () => {
    servePartial(withDirectory(EPUB, 0xfffffff0, 10));
    await expect(readEpubMeta("c".repeat(32))).rejects.toThrow(/répertoire central inutilisable/);
    expect(ranges.map(sizeOf).every((n) => n <= 64 * 1024 + 2048)).toBe(true);
  });

  it("ne demande pas un répertoire central vide (plage invalide, servie en entier)", async () => {
    servePartial(withDirectory(EPUB, 0, 10));
    await expect(readEpubMeta("d".repeat(32))).rejects.toThrow(/répertoire central inutilisable/);
    expect(ranges).toHaveLength(1);
  });

  it("un répertoire central qui déborde du fichier est un échec ordinaire, pas un défaut qui masquerait le livre", async () => {
    // Un ZIP64 met ses positions ailleurs : ce lecteur ne le sait pas lire, celui du livre peut-être.
    servePartial(withDirectory(EPUB, EPUB.length, 20));
    const error = await readEpubMeta("e".repeat(32)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EpubDefectError);
    expect(ranges).toHaveLength(1);
  });
});
