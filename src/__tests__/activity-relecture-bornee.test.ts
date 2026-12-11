import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * F88 (revue de sécurité du 10/12/2026) : `readRecords` s'arrêtait à la première archive plus ancienne que
 * la période, en lisant sa date. Un journal inondé n'a que des archives récentes : chaque vue d'ensemble, chaque
 * signalement, chaque fiche de compte (qui lit tout l'historique) relisait alors les 121 générations de
 * `player.log` — ~600 Mo, quand le cache n'en garde que vingt —, la boucle d'événements tenue des secondes.
 *
 * Borné en nombre de générations, comme `findSeance` (40) et la route des journaux (8 par page) : bien au-delà
 * de ce que relit l'usage réel (≈ 6 générations pour 61 jours au 11/12/2026), si bien que la page d'activité
 * montre exactement ce qu'elle montrait. Le dépassement se dit dans `server.log` (une alarme de l'activité).
 */

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cine-relecture-"));
  vi.resetModules();
  vi.doMock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.activityLogCache")];
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.activityReadCapped")];
});

afterEach(() => {
  vi.doUnmock("@/lib/dataDir");
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const DAY = 24 * 3600_000;

/** `count` générations de `player.log`, la plus récente en dernier, datées toutes les `stepMs` jusqu'à maintenant. */
function writeGenerations(count: number, stepMs: number, now = Date.now()): void {
  const logs = path.join(dir, "logs");
  fs.mkdirSync(logs, { recursive: true });
  for (let g = count - 1; g >= 0; g--) {
    const at = now - g * stepMs;
    const file = path.join(logs, g === 0 ? "player.log" : `player.log.${g}`);
    const line = { timestamp: new Date(at).toISOString(), kind: "start", user: "victor", session: `s${g}`, itemId: "a" };
    fs.writeFileSync(file, `${JSON.stringify(line)}\n`);
    fs.utimesSync(file, at / 1000, at / 1000);
  }
}

const sessionsOf = (records: Record<string, unknown>[]) => new Set(records.map((r) => r.session));

describe("F88 — une relecture bornée en générations", () => {
  it("un journal inondé (121 générations récentes) ne fait plus relire tout l'historique", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Toutes écrites dans la dernière heure : l'inondation rend chaque archive « récente ».
    writeGenerations(121, 20_000);
    const { readRecords, MAX_READ_GENERATIONS } = await import("@/lib/activity/logReader");
    const read = vi.spyOn(fs, "readFileSync");
    const records = readRecords("player", Date.now() - 61 * DAY);
    expect(sessionsOf(records).size).toBe(MAX_READ_GENERATIONS);
    expect(read.mock.calls.filter(([f]) => String(f).includes("player.log")).length).toBeLessThanOrEqual(MAX_READ_GENERATIONS);
    // Les plus récentes, dans l'ordre.
    expect(records.at(-1)?.session).toBe("s0");
    // Dit une fois, pas à chaque relecture.
    readRecords("player", Date.now() - 61 * DAY);
    const server = fs.readFileSync(path.join(dir, "logs", "server.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(server).toHaveLength(1);
    expect(server[0]).toMatchObject({ scope: "journal", source: "player" });
  });

  it("« tout l'historique » (fiche d'un compte) est borné aussi, plus largement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    writeGenerations(121, 20_000);
    const { readRecords, MAX_READ_GENERATIONS_ALL } = await import("@/lib/activity/logReader");
    expect(sessionsOf(readRecords("player", 0)).size).toBe(MAX_READ_GENERATIONS_ALL);
    // Le décompte des jours clos (`freezeClosedDays`) le demande explicitement, une fois.
    expect(sessionsOf(readRecords("player", 0, { everything: true })).size).toBe(121);
  });

  it("l'usage réel est inchangé : une génération tous les douze jours, la période s'arrête à sa date", async () => {
    writeGenerations(30, 12 * DAY);
    const { readRecords } = await import("@/lib/activity/logReader");
    // 61 jours : les six générations écrites depuis (la septième, plus ancienne, n'est pas ouverte) — comme avant.
    expect(sessionsOf(readRecords("player", Date.now() - 61 * DAY)).size).toBe(6);
    // 90 jours : de même, huit.
    expect(sessionsOf(readRecords("player", Date.now() - 90 * DAY)).size).toBe(8);
    // Tout l'historique, trente générations : toutes.
    expect(sessionsOf(readRecords("player", 0)).size).toBe(30);
    expect(fs.existsSync(path.join(dir, "logs", "server.log"))).toBe(false);
  });
});
