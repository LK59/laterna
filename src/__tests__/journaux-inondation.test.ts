import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * L'inondation des journaux (revue de sécurité du 10/12/2026, F9, F52, F88 ; F11 et F44 par la même
 * cause) : un compte — ou une adresse anonyme — pouvait, à lui seul, faire tourner un journal borné
 * jusqu'à en chasser l'historique des autres. Les lignes étaient comptées en lignes ou en caractères,
 * jamais en octets : un champ de 500 `U+0001` s'écrit `\u0001` 500 fois, 3 000 octets, et une ligne
 * du lecteur pouvait peser ~360 Ko. Les lignes « essentielles » échappaient à tout budget horaire.
 *
 * Ce qui est garanti ici, à la source commune (`appendJsonLine`) :
 *  - une ligne est bornée en **octets écrits** — coupée (jamais jetée), et marquée `cutBytes` ;
 *  - ce qu'un compte (ou une adresse anonyme) écrit dans un journal est borné **par jour, en octets**,
 *    lignes essentielles comprises — très au-dessus de l'usage mesuré, et sans toucher aux autres comptes ;
 *  - le dépassement se dit une fois dans `server.log` (`scope: "journal"`, une alarme de l'activité) ;
 *  - une ligne honnête sous le plafond est écrite à l'identique.
 */

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cine-inondation-"));
  vi.resetModules();
  vi.doMock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.logQuota")];
});

afterEach(() => {
  vi.doUnmock("@/lib/dataDir");
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const logFile = (name: string) => path.join(dir, "logs", name);
const rows = (name: string): Record<string, unknown>[] =>
  fs.existsSync(logFile(name))
    ? fs
        .readFileSync(logFile(name), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];
/** Tous les octets d'un journal, archives comprises. */
const bytesOf = (name: string) =>
  (fs.existsSync(path.join(dir, "logs")) ? fs.readdirSync(path.join(dir, "logs")) : [])
    .filter((f) => f === name || f.startsWith(`${name}.`))
    .reduce((sum, f) => sum + fs.statSync(path.join(dir, "logs", f)).size, 0);

/**
 * La ligne la plus lourde qu'un navigateur pouvait faire écrire : 40 + 70 champs de 500 caractères. En
 * `U+0001`, ~360 Ko sur disque ; en ASCII, ~60 Ko (assez pour éprouver le budget sans écrire des centaines de
 * mégaoctets dans le dossier temporaire quand le test tourne sur le code d'avant).
 */
function floodFields(char = "x"): Record<string, unknown> {
  const junk = char.repeat(500);
  const fields: Record<string, unknown> = { steps: char.repeat(4000), timeline: char.repeat(1000) };
  for (let i = 0; i < 40; i++) fields[`f${i}`] = junk;
  const diag: Record<string, unknown> = {};
  for (let i = 0; i < 70; i++) diag[`d${i}`] = junk;
  fields.diag = diag;
  return fields;
}

describe("F9 — player.log : un compte ne fait plus tourner l'historique des autres", () => {
  it("une ligne forgée est bornée en octets écrits, coupée mais écrite", async () => {
    const { logPlaybackEvent, PLAYER_LINE_MAX_BYTES } = await import("@/lib/playerLog");
    logPlaybackEvent("intrus", "start", { itemId: "a", ...floodFields("\u0001") });
    const text = fs.readFileSync(logFile("player.log"), "utf8");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(PLAYER_LINE_MAX_BYTES + 1);
    const [line] = rows("player.log");
    // Le serveur a toujours le dernier mot sur qui, quoi et quand.
    expect(line).toMatchObject({ kind: "start", user: "intrus", itemId: "a" });
    expect(Number(line.cutBytes)).toBeGreaterThan(PLAYER_LINE_MAX_BYTES);
  });

  it("les lignes « essentielles » d'un compte sont bornées par jour, en octets, et les autres comptes écrivent toujours", async () => {
    const { logPlaybackEvent, PLAYER_LOG_DAILY_BYTES } = await import("@/lib/playerLog");
    // Bien plus que le budget : sans borne, ~360 Ko par ligne, 600 Mo d'historique tournés en un quart d'heure.
    for (let i = 0; i < 600; i++) logPlaybackEvent("intrus", "start", { itemId: "a", ...floodFields() });
    const written = bytesOf("player.log");
    expect(written).toBeLessThanOrEqual(PLAYER_LOG_DAILY_BYTES);
    // Un autre compte n'en paie rien.
    logPlaybackEvent("voisine", "stop", { itemId: "b", why: "close" });
    const all = fs.readdirSync(path.join(dir, "logs")).filter((f) => f.startsWith("player.log"));
    const lines = all.flatMap((f) => rows(f));
    expect(lines.some((l) => l.user === "voisine" && l.kind === "stop")).toBe(true);
    // Le dépassement est dit, une fois, dans le journal du serveur — une alarme de l'activité.
    const notices = rows("server.log").filter((l) => l.scope === "journal");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ level: "error", user: "intrus", file: "player.log" });
  });

  it("le budget revient le lendemain, et le bilan dit combien de lignes ont été tues", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T08:00:00Z"));
    const { logPlaybackEvent, PLAYER_LOG_DAILY_BYTES } = await import("@/lib/playerLog");
    let n = 0;
    while (bytesOf("player.log") < PLAYER_LOG_DAILY_BYTES - 64 * 1024 && n < 5000) {
      logPlaybackEvent("intrus", "start", { itemId: "a", ...floodFields() });
      n++;
    }
    for (let i = 0; i < 20; i++) logPlaybackEvent("intrus", "start", { itemId: "a", ...floodFields() });
    const before = bytesOf("player.log");
    logPlaybackEvent("intrus", "stop", { itemId: "a" });
    expect(bytesOf("player.log")).toBe(before);
    vi.setSystemTime(new Date("2026-12-11T08:00:01Z"));
    logPlaybackEvent("intrus", "stop", { itemId: "a", why: "close" });
    expect(bytesOf("player.log")).toBeGreaterThan(before);
    const notices = rows("server.log").filter((l) => l.scope === "journal");
    expect(notices.at(-1)).toMatchObject({ user: "intrus", file: "player.log" });
    expect(Number(notices.at(-1)?.dropped)).toBeGreaterThan(0);
  });

  it("une séance réelle chargée — et bien davantage — s'écrit en entier, à l'octet près", async () => {
    // Mesuré le 11/12/2026 : au plus 308 lignes et 250 Ko par compte et par heure, 583 Ko par jour, 5,6 Ko par
    // ligne. Ici : une journée de vingt fois la plus lourde heure relevée.
    const { logPlaybackEvent } = await import("@/lib/playerLog");
    const steps = "+0.1 s ouverture · remux · « vidage fait » ".repeat(80).slice(0, 3500);
    const kinds = ["start", "seek", "stall", "audio", "rebuild", "stop", "error", "fallback", "network"] as const;
    let expectedEssentials = 0;
    for (let i = 0; i < 6000; i++) {
      const kind = kinds[i % kinds.length];
      if (["start", "stop", "error", "fallback"].includes(kind)) expectedEssentials++;
      logPlaybackEvent("cinephile", kind, { session: `s${i % 40}`, itemId: "f".repeat(32), steps, resent: i % 7 === 0, lateByMs: 1200 });
    }
    const lines = fs
      .readdirSync(path.join(dir, "logs"))
      .filter((f) => f.startsWith("player.log"))
      .flatMap((f) => rows(f))
      .filter((l) => l.user === "cinephile");
    // Le budget horaire de détail (400) s'applique comme avant ; les essentielles passent toutes.
    const essentials = lines.filter((l) => ["start", "stop", "error", "fallback"].includes(String(l.kind)));
    expect(essentials).toHaveLength(expectedEssentials);
    expect(lines.length - essentials.length).toBe(400);
    expect(lines.every((l) => l.cutBytes === undefined && l.steps === steps)).toBe(true);
    expect(rows("server.log").filter((l) => l.scope === "journal")).toHaveLength(0);
  });

  it("le banc d'un administrateur et le serveur de développement ne sont pas comptés", async () => {
    const { logPlaybackEvent, PLAYER_LOG_DAILY_BYTES } = await import("@/lib/playerLog");
    const big = { steps: "s".repeat(4000) };
    const n = Math.ceil(PLAYER_LOG_DAILY_BYTES / 4000) + 50;
    for (let i = 0; i < n; i++) logPlaybackEvent("admin", "seek", { bench: "banc-1", ...big });
    expect(bytesOf("bench-player.log")).toBeGreaterThan(PLAYER_LOG_DAILY_BYTES);
  });
});

describe("F52 — server.log : les erreurs d'un navigateur ne chassent plus les lignes d'audit", () => {
  const forged = () => ({
    message: "\u0001".repeat(3000),
    source: "\u0001".repeat(300),
    name: "\u0001".repeat(300),
    url: "\u0001".repeat(300),
    digest: "\u0001".repeat(300),
    stack: "\u0001".repeat(4000),
    agent: "\u0001".repeat(300),
  });

  it("une erreur forgée est bornée en octets écrits", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { logClientError, CLIENT_ERROR_LINE_MAX_BYTES } = await import("@/lib/logger");
    logClientError("intrus", forged());
    expect(fs.statSync(logFile("server.log")).size).toBeLessThanOrEqual(CLIENT_ERROR_LINE_MAX_BYTES + 1);
    expect(rows("server.log")[0]).toMatchObject({ scope: "client", user: "intrus" });
  });

  it("les erreurs d'un compte sont bornées par jour ; ses téléchargements et les actions de l'administrateur s'écrivent toujours", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { logClientError, logDownload, logAdminAction, CLIENT_ERROR_DAILY_BYTES } = await import("@/lib/logger");
    for (let i = 0; i < 400; i++) logClientError("intrus", forged());
    const client = rows("server.log").filter((l) => l.scope === "client");
    const clientBytes = client.reduce((s, l) => s + Buffer.byteLength(JSON.stringify(l)) + 1, 0);
    expect(clientBytes).toBeLessThanOrEqual(CLIENT_ERROR_DAILY_BYTES);
    // Le compte qui a épuisé son budget d'erreurs ne peut pas, par là, effacer ou taire ses téléchargements —
    // écrits depuis le 11/12/2026 dans la piste d'audit (`audit.log`, remédiation P1), où ses erreurs n'entrent pas.
    logDownload("intrus", { itemId: "a".repeat(32), title: "Film", sizeBytes: 1 });
    logAdminAction("admin", "sessions fermées", { target: "intrus" });
    const audit = rows("audit.log");
    expect(audit.some((l) => l.scope === "download" && l.user === "intrus")).toBe(true);
    expect(audit.some((l) => l.scope === "admin")).toBe(true);
    expect(audit.some((l) => l.scope === "client")).toBe(false);
    expect(rows("server.log").filter((l) => l.scope === "journal")).toHaveLength(1);
  });

  it("une erreur honnête s'écrit comme avant", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { logClientError } = await import("@/lib/logger");
    logClientError("victor", { message: "TypeError: x is undefined", stack: "a\nb\nc", source: "boundary" });
    const [line] = rows("server.log");
    expect(line).toMatchObject({ scope: "client", user: "victor", message: "TypeError: x is undefined", stack: "a | b | c", source: "boundary" });
    expect(line.cutBytes).toBeUndefined();
  });
});

describe("F44 (cause commune) — auth.log : une adresse anonyme ne le fait plus tourner", () => {
  it("les refus anonymes d'une adresse sont bornés par jour ; une connexion réussie s'écrit toujours", async () => {
    const { logAuthEvent, AUTH_ANONYMOUS_DAILY_BYTES } = await import("@/lib/eventLogs");
    const n = Math.ceil(AUTH_ANONYMOUS_DAILY_BYTES / 100) + 500;
    for (let i = 0; i < n; i++) logAuthEvent("passage-blocked", { user: "?", ip: "203.0.113.9", device: "curl", via: "code" });
    expect(bytesOf("auth.log")).toBeLessThanOrEqual(AUTH_ANONYMOUS_DAILY_BYTES);
    // Une autre adresse, et une connexion réussie depuis la même : l'audit reste complet.
    logAuthEvent("login-failed", { user: "victor", ip: "198.51.100.7", device: "iPhone" });
    logAuthEvent("login", { user: "victor", ip: "203.0.113.9", device: "iPhone" });
    const lines = rows("auth.log");
    expect(lines.some((l) => l.kind === "login-failed" && l.ip === "198.51.100.7")).toBe(true);
    expect(lines.some((l) => l.kind === "login" && l.user === "victor")).toBe(true);
    expect(rows("server.log").filter((l) => l.scope === "journal")).toMatchObject([{ ip: "203.0.113.9", file: "auth.log" }]);
  });
});

describe("startup.log et lectures.log : la même borne par compte", () => {
  it("un compte qui boucle sur les relevés de l'appareil est borné par jour, et seul", async () => {
    const { logViewportDiag, logStartupTiming, STARTUP_DAILY_BYTES } = await import("@/lib/eventLogs");
    const junk: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) junk[`k${i}`] = "x".repeat(500);
    for (let i = 0; i < 400; i++) logViewportDiag({ user: "intrus", device: "x", ...junk }, "hauteur");
    expect(bytesOf("startup.log")).toBeLessThanOrEqual(STARTUP_DAILY_BYTES);
    logStartupTiming({ user: "voisine", device: "Mac", build: "b", version: "1", cacheUsed: true, cacheAgeMs: 1, cacheMs: 1, networkMs: 2, standalone: false });
    expect(rows("startup.log").some((l) => l.user === "voisine")).toBe(true);
  });
});

describe("appendJsonLine — la borne d'une ligne", () => {
  it("coupe les chaînes les plus longues d'abord, garde les champs courts et les objets imbriqués", async () => {
    const { boundedJsonLine } = await import("@/lib/logFile");
    const entry = { timestamp: "2026-12-11T00:00:00.000Z", user: "u", kind: "k", short: "court", nested: { a: 1, list: ["x", "\u0001".repeat(2000)] }, long: "é".repeat(20_000) };
    const text = boundedJsonLine(entry, 4096);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
    const back = JSON.parse(text) as Record<string, unknown>;
    expect(back).toMatchObject({ timestamp: entry.timestamp, user: "u", kind: "k", short: "court", nested: { a: 1 } });
    expect(String(back.long).endsWith("…")).toBe(true);
    expect(back.cutBytes).toBe(Buffer.byteLength(JSON.stringify(entry)));
  });

  it("une ligne sous la borne est rendue telle que JSON.stringify l'écrit", async () => {
    const { boundedJsonLine } = await import("@/lib/logFile");
    const entry = { a: "b", n: 1, deep: { x: [1, 2] } };
    expect(boundedJsonLine(entry, 4096)).toBe(JSON.stringify(entry));
  });

  it("sans chaîne à couper (des milliers de clés), une ligne minimale qui dit qui et quand", async () => {
    const { boundedJsonLine } = await import("@/lib/logFile");
    const entry: Record<string, unknown> = { timestamp: "t", user: "u", kind: "k" };
    for (let i = 0; i < 3000; i++) entry[`clé-${i}`] = i;
    const back = JSON.parse(boundedJsonLine(entry, 2048)) as Record<string, unknown>;
    expect(back).toMatchObject({ timestamp: "t", user: "u", kind: "k", cut: "ligne trop longue" });
    expect(Number(back.cutBytes)).toBeGreaterThan(2048);
  });
});
