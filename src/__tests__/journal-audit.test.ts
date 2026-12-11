import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * La piste d'audit (remédiation P1 de l'audit de sécurité du 10/12/2026, `auditLog.ts`) : les téléchargements
 * de fichiers d'origine, les gestes de l'administrateur et `passage-freed` quittent `server.log` — que les
 * navigateurs font écrire et tourner — pour `audit.log`, où n'écrit que le serveur, chaque auteur dans son
 * budget du jour.
 *
 * Ce qui est garanti ici :
 *  - ces trois sortes de lignes s'écrivent dans `audit.log`, plus dans `server.log` ;
 *  - aucune erreur de navigateur ni ligne du lecteur n'entre dans `audit.log`, si nombreuses soient-elles ;
 *  - un auteur qui boucle sur un geste est borné par jour, par sorte de ligne ; les autres auteurs, et ses
 *    autres sortes de lignes, s'écrivent toujours ; le trou se dit dans `server.log` et dans la piste ;
 *  - l'activité lit les deux : la vue Téléchargements fond les anciennes lignes de `server.log` et les
 *    nouvelles, la vue Journaux propose la piste, un signalement fige les deux.
 */

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cine-audit-"));
  vi.resetModules();
  vi.doMock("@/lib/dataDir", () => ({ DATA_DIR: dir }));
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.logQuota.v2")];
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.activityLogCache")];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.doUnmock("@/lib/dataDir");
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
const write = (name: string, lines: Record<string, unknown>[]) => {
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  fs.writeFileSync(logFile(name), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
};
const ITEM = "a".repeat(32);

describe("l'écriture", () => {
  it("un téléchargement et un geste de l'administrateur s'écrivent dans audit.log, plus dans server.log", async () => {
    const { logDownload, logAdminAction } = await import("@/lib/logger");
    logDownload("victor", { itemId: ITEM, title: "Film", sizeBytes: 12 });
    logAdminAction("admin", "sessions fermées", { account: "victor", count: 2 });
    expect(rows("audit.log")).toMatchObject([
      { level: "info", scope: "download", user: "victor", message: "fichier téléchargé", itemId: ITEM, title: "Film", sizeBytes: 12 },
      { level: "info", scope: "admin", user: "admin", message: "sessions fermées", account: "victor", count: 2 },
    ]);
    expect(rows("server.log")).toEqual([]);
  });

  it("le contexte d'un geste de l'administrateur ne remplace ni l'auteur ni la sorte de la ligne", async () => {
    const { logAdminAction } = await import("@/lib/logger");
    logAdminAction("admin", "réglage", { user: "quelqu'un d'autre", scope: "client", message: "autre chose" });
    expect(rows("audit.log")).toMatchObject([{ scope: "admin", user: "admin", message: "réglage" }]);
  });

  it("une erreur de navigateur et une ligne du lecteur, même par centaines, n'entrent jamais dans audit.log", async () => {
    const { logDownload, logClientError } = await import("@/lib/logger");
    const { logPlaybackEvent } = await import("@/lib/playerLog");
    logDownload("victor", { itemId: ITEM, title: "Film", sizeBytes: 12 });
    const before = fs.readFileSync(logFile("audit.log"));
    for (let i = 0; i < 400; i++) {
      logClientError("intrus", { message: "x".repeat(500), stack: "y".repeat(4000) });
      logPlaybackEvent("intrus", "start", { itemId: ITEM, steps: "z".repeat(4000) });
    }
    // Le budget des erreurs d'un compte est atteint (avis dans server.log), la piste n'a pas bougé d'un octet.
    expect(rows("server.log").some((l) => l.scope === "journal")).toBe(true);
    expect(fs.readFileSync(logFile("audit.log"))).toEqual(before);
  });

  it("un auteur qui boucle est borné par jour et par sorte de ligne ; les autres auteurs et ses autres gestes s'écrivent ; le trou se dit deux fois", async () => {
    const { logDownload, logAdminAction } = await import("@/lib/logger");
    const { AUDIT_DAILY_BYTES } = await import("@/lib/auditLog");
    // Une plage `bytes=0-0` redemandée en boucle : une ligne « fichier téléchargé » à chaque fois.
    const n = Math.ceil(AUDIT_DAILY_BYTES / 150) + 200;
    for (let i = 0; i < n; i++) logDownload("intrus", { itemId: ITEM, title: "Film", sizeBytes: 1 });
    const mine = rows("audit.log").filter((l) => l.scope === "download" && l.user === "intrus");
    const mineBytes = mine.reduce((s, l) => s + Buffer.byteLength(JSON.stringify(l)) + 1, 0);
    expect(mineBytes).toBeLessThanOrEqual(AUDIT_DAILY_BYTES);
    expect(mine.length).toBeGreaterThan(500);
    expect(mine.length).toBeLessThan(n);
    // Une fois dans server.log (une alarme de l'activité), une fois dans la piste, à la place des lignes tues.
    expect(rows("server.log").filter((l) => l.scope === "journal")).toMatchObject([{ file: "audit.log", user: "intrus", bucket: "download" }]);
    expect(rows("audit.log").filter((l) => l.scope === "journal")).toMatchObject([{ file: "audit.log", user: "intrus", bucket: "download" }]);
    // Les autres comptes, et l'administrateur, écrivent toujours.
    logDownload("victor", { itemId: ITEM, title: "Film", sizeBytes: 1 });
    logAdminAction("intrus", "réglage", { setting: "x" });
    const after = rows("audit.log");
    expect(after.at(-2)).toMatchObject({ scope: "download", user: "victor" });
    expect(after.at(-1)).toMatchObject({ scope: "admin", user: "intrus" });
  });

  it("une journée réelle s'écrit en entier, sans avis", async () => {
    const { logDownload, logAdminAction } = await import("@/lib/logger");
    // Bien au-delà de la pire journée mesurée (2 lignes par auteur) : 50 téléchargements et 100 réglages.
    for (let i = 0; i < 50; i++) logDownload("victor", { itemId: ITEM, title: `Série — S01E${String(i).padStart(2, "0")} · Un titre d'épisode assez long`, sizeBytes: 1_100_000_000 });
    for (let i = 0; i < 100; i++) logAdminAction("admin", "adresse d'un service changée", { setting: "JELLYFIN_URL", from: "http://a", to: "http://b" });
    expect(rows("audit.log")).toHaveLength(150);
    expect(rows("server.log")).toEqual([]);
  });
});

describe("la lecture", () => {
  it("la vue Téléchargements fond les anciennes lignes de server.log et les nouvelles de audit.log, par l'instant", async () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const at = (h: number) => new Date(now - h * 3600_000).toISOString();
    write("server.log", [
      { timestamp: at(30), level: "info", scope: "download", user: "victor", message: "fichier téléchargé", itemId: ITEM },
      { timestamp: at(20), level: "info", scope: "offline", event: "requested", user: "simon", itemId: ITEM },
      { timestamp: at(15), level: "error", scope: "jellyfin", message: "panne" },
      { timestamp: at(5), level: "info", scope: "offline", event: "ready", accounts: ["simon"], itemId: ITEM },
    ]);
    write("audit.log", [
      { timestamp: at(10), level: "info", scope: "download", user: "nadia", message: "fichier téléchargé", itemId: ITEM },
      { timestamp: at(1), level: "info", scope: "offline", event: "passage-freed", user: "simon", items: [ITEM] },
      { timestamp: at(0.5), level: "info", scope: "admin", user: "admin", message: "réglage" },
    ]);
    const { recentDownloadEvents } = await import("@/lib/activity/offlineDownloads");
    const events = recentDownloadEvents(now);
    expect(events.map((r) => [r.user ?? null, r.event ?? r.scope])).toEqual([
      ["simon", "passage-freed"],
      [null, "ready"],
      ["nadia", "download"],
      ["simon", "requested"],
      ["victor", "download"],
    ]);
  });

  it("la vue Journaux propose la piste, dans la même liste que l'écran", async () => {
    const { LOG_SOURCES } = await import("@/lib/activity/logReader");
    expect(LOG_SOURCES).toContain("audit");
    // La liste de l'écran est écrite à part (un composant client) : elle doit suivre celle du serveur.
    const view = fs.readFileSync(path.join(process.cwd(), "src/components/activity/views/ActivityLogs.tsx"), "utf8");
    const listed = JSON.parse(`[${/const SOURCES = \[([^\]]*)\]/.exec(view)![1]}]`) as string[];
    expect(listed).toEqual(LOG_SOURCES);
    for (const lang of ["fr", "en", "es", "de"]) {
      const dict = JSON.parse(fs.readFileSync(path.join(process.cwd(), `src/locales/${lang}.json`), "utf8"));
      for (const source of LOG_SOURCES) expect(dict.activity.logs.sources[source], `${lang} ${source}`).toBeTruthy();
    }
  });

  it("la route des journaux lit audit.log, ses archives comprises, et en rend une ligne entière", async () => {
    write("audit.log.1", [{ timestamp: "2026-12-10T10:00:00Z", level: "info", scope: "admin", user: "admin", message: "ancien" }]);
    write("audit.log", [{ timestamp: "2026-12-11T10:00:00Z", level: "info", scope: "download", user: "victor", message: "fichier téléchargé" }]);
    vi.doMock("@/lib/activity/adminOnly", () => ({ adminOnly: async () => ({ u: "admin", role: "admin" }) }));
    const { GET } = await import("@/app/api/admin/activity/logs/route");
    const { NextRequest } = await import("next/server");
    const res = await GET(new NextRequest("http://x/api/admin/activity/logs?source=audit&days=0"));
    const body = (await res.json()) as { source: string; generations: number; items: { message: string; _file: string; _line: number }[] };
    expect(body.source).toBe("audit");
    expect(body.items.map((i) => i.message)).toEqual(["fichier téléchargé", "ancien"]);
    const { readFullLine } = await import("@/lib/activity/logReader");
    expect(readFullLine("audit", "audit.log.1", 0)).toMatchObject({ message: "ancien" });
    vi.doUnmock("@/lib/activity/adminOnly");
  });

  it("un signalement fige les lignes de son auteur des deux journaux, sans l'avis de budget en double", async () => {
    const now = Date.now();
    const at = (h: number) => new Date(now - h * 3600_000).toISOString();
    write("server.log", [
      { timestamp: at(30), level: "info", scope: "download", user: "victor", message: "ancien téléchargement" },
      { timestamp: at(3), level: "error", scope: "journal", user: "victor", file: "audit.log", message: "budget" },
      { timestamp: at(2), level: "error", scope: "client", user: "victor", message: "TypeError" },
    ]);
    write("audit.log", [
      { timestamp: at(3), level: "error", scope: "journal", user: "victor", file: "audit.log", message: "budget" },
      { timestamp: at(1), level: "info", scope: "download", user: "victor", message: "nouveau téléchargement" },
      { timestamp: at(1), level: "info", scope: "download", user: "simon", message: "pas le sien" },
    ]);
    const { captureReportLogs } = await import("@/lib/reportLogs");
    const logs = captureReportLogs("victor", { id: null, title: null }, now);
    expect(logs.errors.map((r) => r.message)).toEqual(["ancien téléchargement", "budget", "TypeError", "nouveau téléchargement"]);
  });
});
