import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { subtitleMatroska } from "./helpers/subtitleMatroska";

/**
 * Un film dont la lecture fait tomber le processus n'est plus relu sans fin (défense en profondeur, audit du
 * 10/12/2026, F25/F26 — arbitrage A11 du 11/12/2026, `MAX_INTERRUPTIONS`, engine.ts). Le processus qui tombe
 * ne se simule pas : la trace qu'il laisse (`noteIndexAttempt` sans fiche écrite) est posée à la main, comme
 * la laisseraient deux démarrages morts pendant ce fichier.
 */

const dataDir = vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const dir = mkdtempSync(`${tmpdir()}/repliques-interruptions-`);
  process.env.DATA_DIR = dir;
  return dir;
});

const mocks = vi.hoisted(() => ({
  films: [] as { itemId: string; radarrId: number; title: string; file: string; originalLanguage: string | null }[],
  mount: { ok: true, problem: null as string | null, moviesPath: "/films", rootFolders: [], sample: { checked: 1, found: 1 } },
  watching: false,
}));

vi.mock("@/lib/repliques/library", () => ({
  libraryFilms: async () => mocks.films,
  checkMoviesMount: async () => mocks.mount,
}));
vi.mock("@/lib/repliques/playbackActivity", () => ({
  mustWaitForPlayback: async () => ({ wait: mocks.watching, signal: { playing: mocks.watching, by: mocks.watching ? "jellyfin" : null, lastSeenAt: 0 } }),
}));
vi.mock("@/lib/repliques/disks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/repliques/disks")>()),
  diskOf: async () => null,
}));

import { INTERRUPTED_ERROR, pauseIndexing, rebuildIndex, repliquesStatus, startIndexing, filmSignature, __testing } from "@/lib/repliques/engine";
import { closeRepliquesDb, filmRecords, indexAttempts, noteIndexAttempt, repliquesDb, writeLines } from "@/lib/repliques/store";
import { languagesForFilm } from "@/lib/repliques/languages";
import { config } from "@/lib/config";

function film(n: number, text: string) {
  const folder = path.join(dataDir, "films", `Film ${n}`);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `Film ${n}.mkv`);
  fs.writeFileSync(file, subtitleMatroska(6, [{ number: 2, codec: "S_TEXT/UTF8", language: "fre", lines: [[1, 1000, text]] }]));
  return { itemId: String(n).repeat(32).slice(0, 32), radarrId: n, title: `Film ${n}`, file, originalLanguage: "French" };
}

/** La signature que la passe calculera pour ce film (aucun sous-titre posé à côté). */
function signatureOf(f: (typeof mocks.films)[number]): string {
  const stat = fs.statSync(f.file);
  return filmSignature(stat.size, stat.mtimeMs, [], languagesForFilm(config.repliques.languages, f.originalLanguage));
}

const lineCount = (itemId: string) => (repliquesDb().prepare("SELECT COUNT(*) AS n FROM lines WHERE item_id = ?").get(itemId) as { n: number }).n;

beforeAll(() => {
  process.env.REPLIQUES_ENABLED = "true";
  mocks.films = [film(1, "premier film"), film(2, "second film")];
});

beforeEach(async () => {
  __testing.reset();
  __testing.live.pollMs = 5;
  mocks.watching = false;
  process.env.REPLIQUES_ENABLED = "true";
  closeRepliquesDb();
  __testing.wipe();
});

afterEach(async () => {
  await __testing.waitIdle();
});

describe("un film qui interrompt l'indexation", () => {
  it("interrompu une fois (un redéploiement) : relu comme avant, et la trace effacée une fois lu", async () => {
    const [one] = mocks.films;
    expect(noteIndexAttempt(one.itemId, signatureOf(one))).toBe(1);
    await startIndexing();
    await __testing.waitIdle();
    expect(filmRecords().get(one.itemId)).toMatchObject({ status: "ok" });
    expect(lineCount(one.itemId)).toBe(1);
    expect(indexAttempts().size).toBe(0);
  });

  it("interrompu deux fois de suite à la même signature : écarté, noté en erreur, ses restes retirés ; les autres lus", async () => {
    const [one, two] = mocks.films;
    const signature = signatureOf(one);
    // Deux démarrages morts pendant ce fichier, le second ayant déjà écrit une réplique.
    noteIndexAttempt(one.itemId, signature);
    noteIndexAttempt(one.itemId, signature);
    await writeLines([{ itemId: one.itemId, radarrId: 1, lang: "fre", startMs: 1, endMs: 2, text: "reste coupé", norm: "reste coupe" }]);
    expect(lineCount(one.itemId)).toBe(1);

    await startIndexing();
    await __testing.waitIdle();
    expect(filmRecords().get(one.itemId)).toMatchObject({ status: "error", error: INTERRUPTED_ERROR, signature, lines: 0 });
    expect(lineCount(one.itemId)).toBe(0);
    expect(filmRecords().get(two.itemId)).toMatchObject({ status: "ok" });
    const status = await repliquesStatus();
    expect(status.errors.map((e) => e.title)).toEqual(["Film 1"]);
    // Le compte reste : la passe suivante ne le relit pas davantage (une erreur ordinaire, elle, est réessayée).
    await startIndexing();
    await __testing.waitIdle();
    expect(lineCount(one.itemId)).toBe(0);
    expect(indexAttempts().get(one.itemId)?.n).toBe(2);
  });

  it("relu dès que son fichier change", async () => {
    const one = mocks.films[0];
    const signature = signatureOf(one);
    noteIndexAttempt(one.itemId, signature);
    noteIndexAttempt(one.itemId, signature);
    await startIndexing();
    await __testing.waitIdle();
    expect(filmRecords().get(one.itemId)?.status).toBe("error");
    // Réencodé : une autre signature, une lecture neuve.
    const original = fs.readFileSync(one.file);
    try {
      fs.writeFileSync(one.file, subtitleMatroska(8, [{ number: 2, codec: "S_TEXT/UTF8", language: "fre", lines: [[1, 900, "nouvelle version"]] }]));
      await startIndexing();
      await __testing.waitIdle();
      expect(filmRecords().get(one.itemId)).toMatchObject({ status: "ok", lines: 1 });
      expect(indexAttempts().size).toBe(0);
    } finally {
      fs.writeFileSync(one.file, original);
    }
  });

  it("« Reconstruire » le relit", async () => {
    const one = mocks.films[0];
    noteIndexAttempt(one.itemId, signatureOf(one));
    noteIndexAttempt(one.itemId, signatureOf(one));
    expect(await rebuildIndex()).toBeNull();
    await __testing.waitIdle();
    expect(filmRecords().get(one.itemId)?.status).toBe("ok");
  });

  it("une pause demandée pendant la lecture d'un film n'est pas une interruption", async () => {
    // Quelqu'un regarde : la passe attend dans la lecture du premier film, déjà commencée.
    mocks.watching = true;
    await startIndexing();
    await vi.waitFor(() => expect(__testing.live.phase).toBe("waiting-playback"));
    expect([...indexAttempts().values()].map((a) => a.n)).toEqual([1]);
    await pauseIndexing();
    await __testing.waitIdle();
    expect(indexAttempts().size).toBe(0);
  });
});
