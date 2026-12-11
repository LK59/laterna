import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Revue adverse R3 du 11/12/2026, §3 : les budgets de journal ne s'effacent plus par éviction.
 *
 * Une seule table de 5 000 clés retirait, pleine, les états les plus anciens — un budget épuisé
 * compris. Un compte qui avait vidé son budget de `player.log` produisait 5 000 `login-failed`
 * anonymes depuis son /64 (une clé par adresse) et repartait avec un budget neuf (F9 rouvert).
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/securite-revue-r3-quota-`);
});

const { appendJsonLine, LOG_DIR, resetLogQuotas, logQuotaSizesForTests } = await import("@/lib/logFile");

const player = path.join(LOG_DIR, "player.log");
const auth = path.join(LOG_DIR, "auth.log");
const size = (f: string) => (fs.existsSync(f) ? fs.statSync(f).size : 0);

/** Combien de lignes passent sur `tries` essais. */
function written(file: string, tries: number, write: (i: number) => void): number {
  let n = 0;
  for (let i = 0; i < tries; i++) {
    const before = size(file);
    write(i);
    if (size(file) > before) n++;
  }
  return n;
}

const big = { kind: "start", user: "malin", pad: "x".repeat(1000) };
const asMalin = () => appendJsonLine(player, big, { quota: { user: "malin", bytesPerDay: 20_000 } });
const anonymous = (ip: string, bytesPerDay = 1024 * 1024) =>
  appendJsonLine(auth, { kind: "login-failed", user: "x", ip }, { quota: { ip, bytesPerDay } });

beforeEach(() => {
  resetLogQuotas();
  for (const f of [player, auth]) fs.rmSync(f, { force: true });
});

describe("R3 §3 : un budget épuisé ne revient pas par des clés neuves", () => {
  it("5 000 adresses anonymes d'un même /64 ne rendent pas son budget à un compte", () => {
    expect(written(player, 100, asMalin)).toBe(19);
    for (let i = 0; i < 5000; i++) anonymous(`2001:db8:1:1::${i.toString(16)}`);
    expect(written(player, 100, asMalin)).toBe(0);
  });

  it("5 000 IPv4 distinctes non plus — la table des adresses pleine, elles partagent une case", () => {
    expect(written(player, 100, asMalin)).toBe(19);
    for (let i = 0; i < 5000; i++) anonymous(`198.18.${i >> 8}.${i & 0xff}`);
    expect(written(player, 100, asMalin)).toBe(0);
    expect(logQuotaSizesForTests().anonymous).toBeLessThanOrEqual(2001);
  });

  it("les adresses d'un même /48 partagent un budget", () => {
    const line = JSON.stringify({ kind: "login-failed", user: "x", ip: "2001:db8:1:ffff::ffff" }).length + 1;
    const lines = written(auth, 400, (i) => anonymous(`2001:db8:1:${(i + 1).toString(16)}::1`, 50 * line));
    expect(size(auth)).toBeLessThanOrEqual(50 * line);
    expect(lines).toBeGreaterThan(40);
    expect(lines).toBeLessThan(60);
  });

  it("un compte légitime écrit toujours, pendant qu'une rafale anonyme remplit sa table", () => {
    for (let i = 0; i < 5000; i++) anonymous(`198.18.${i >> 8}.${i & 0xff}`);
    const start = () => appendJsonLine(player, { kind: "start", user: "voisin" }, { quota: { user: "voisin", bytesPerDay: 16 * 1024 * 1024 } });
    expect(written(player, 50, start)).toBe(50);
  });

  it("la case commune des adresses a son budget : la rafale ne remplit pas le journal sans fin", () => {
    // Table pleine de 2 000 adresses, puis 5 000 nouvelles : elles partagent le budget d'une seule.
    for (let i = 0; i < 2000; i++) anonymous(`198.18.${i >> 8}.${i & 0xff}`, 200);
    const extra = written(auth, 5000, (i) => anonymous(`198.19.${i >> 8}.${i & 0xff}`, 200));
    expect(extra).toBeLessThanOrEqual(3);
  });
});
