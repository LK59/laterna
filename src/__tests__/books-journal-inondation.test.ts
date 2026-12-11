import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import type { NextRequest } from "next/server";

/**
 * F37 et F38 (revue de sécurité du 10/12/2026) : « Marquer comme lu / non lu » et « Retirer de Continuer la
 * lecture » écrivaient une ligne dans `lectures.log` à chaque requête, sans limite et même quand rien ne
 * changeait — de quoi faire tourner les vingt archives et sortir de l'activité les séances des autres comptes.
 *
 * Désormais : une ligne seulement pour un vrai changement d'état (répéter le geste n'écrit rien), et une limite
 * par compte (`writeLimits.ts`, D12) au-dessus de tout usage à la main. Le reste — Jellyfin, la position, le
 * retrait — se comporte comme avant.
 */
await vi.hoisted(async () => {
  const f = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  process.env.DATA_DIR = f.mkdtempSync(p.join(os.tmpdir(), "laterna-books-journal-"));
});
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
const verify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => verify(...a) }));
const cfg = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/config", () => ({
  config: {
    jellyfin: { url: "http://jf", apiKey: "server-key-0123456789" },
    books: {
      get enabled() {
        return cfg.on;
      },
    },
  },
}));
const upstream = vi.fn();
vi.mock("@/lib/jellyfinBreaker", () => ({
  jellyfinFetch: (...a: unknown[]) => upstream(...a),
  passJellyfinFetch: (...a: unknown[]) => upstream(...a),
}));
const blocked = vi.hoisted(() => ({ tags: [] as string[] }));
vi.mock("@/lib/blockedTags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/blockedTags")>();
  return { ...actual, blockedTagsOf: async () => blocked.tags };
});
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { markPlayed: async () => undefined, markUnplayed: async () => undefined } }));


import { POST as readPOST, DELETE as readDELETE } from "@/app/api/books/[id]/read/route";
import { POST as progressPOST, DELETE as progressDELETE } from "@/app/api/books/[id]/progress/route";
import { __testing as indexTesting } from "@/lib/books/bookIndex";
import { __testing as rightsTesting } from "@/lib/books/rights";
import { getDb } from "@/lib/db";
import { READINGS_LOG } from "@/lib/eventLogs";
import { WRITE_LIMITS } from "@/lib/writeLimits";

const BOOK = "a".repeat(32);
const HIDDEN = "d".repeat(32);
const JF = "c".repeat(32);
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const req = (body?: string, url = "http://l/api/books", ua = IPHONE) =>
  ({
    cookies: { get: () => ({ value: "t" }) },
    headers: new Headers({ "user-agent": ua }),
    nextUrl: new URL(url),
    signal: new AbortController().signal,
    text: async () => body ?? "",
  }) as unknown as NextRequest;
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const item = (id: string, name: string, tags: string[] = []) => ({
  Id: id,
  Name: name,
  Type: "Book",
  ImageTags: {},
  Tags: tags,
  Genres: [],
  People: [{ Name: "Autrice Imaginaire", Type: "Author" }],
  UserData: { Played: false },
});

beforeEach(() => {
  vi.clearAllMocks();
  cfg.on = true;
  blocked.tags = ["prive"];
  verify.mockResolvedValue({ u: "lecteur", jfUser: "lecteur", role: "user", jfId: JF, jti: "j" });
  rightsTesting.reset();
  indexTesting.reset();
  for (const table of ["book_progress", "book_reader_prefs", "book_list"]) getDb().prepare(`DELETE FROM ${table}`).run();
  fs.rmSync(READINGS_LOG(), { force: true });
  const items = [item(BOOK, "Livre d’essai"), item(HIDDEN, "Livre caché", ["prive"])];
  upstream.mockImplementation(async (url: string) => {
    if (url.endsWith("/Library/VirtualFolders")) return json([{ ItemId: "1".repeat(32), CollectionType: "books" }]);
    if (url.endsWith(`/Users/${JF}`)) return json({ Policy: { EnableAllFolders: true } });
    const one = /\/Items\/([0-9a-f]{32})\?/.exec(url)?.[1];
    if (one) {
      const found = items.find((i) => i.Id === one);
      return found ? json(found) : json({}, 404);
    }
    if (new URL(url).searchParams.get("IsPlayed") === "true") return json({ Items: [] });
    return json({ Items: items, TotalRecordCount: items.length });
  });
});

const readLines = () =>
  fs.existsSync(READINGS_LOG())
    ? fs
        .readFileSync(READINGS_LOG(), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];

describe("F37 — « Marquer comme lu / non lu » : une ligne par vrai changement", () => {
  it("répété, le geste n'écrit qu'une ligne ; l'aller-retour en écrit deux", async () => {
    verify.mockResolvedValue({ u: "lecteur-37a", jfUser: "lecteur-37a", role: "user", jfId: JF, jti: "j" });
    for (let i = 0; i < 5; i++) expect((await readPOST(req(), params(BOOK))).status).toBe(200);
    expect(readLines().map((l) => l.kind)).toEqual(["marqué lu"]);
    for (let i = 0; i < 5; i++) expect((await readDELETE(req(), params(BOOK))).status).toBe(200);
    expect(readLines().map((l) => l.kind)).toEqual(["marqué lu", "marqué non lu"]);
    await readPOST(req(), params(BOOK));
    expect(readLines().map((l) => l.kind)).toEqual(["marqué lu", "marqué non lu", "marqué lu"]);
  });

  it("une boucle d'allers-retours est arrêtée par compte (429), sans toucher aux autres comptes", async () => {
    verify.mockResolvedValue({ u: "lecteur-37b", jfUser: "lecteur-37b", role: "user", jfId: JF, jti: "j" });
    const statuses: number[] = [];
    for (let i = 0; i < WRITE_LIMITS.bookMarks.max + 10; i++) statuses.push((await (i % 2 ? readDELETE : readPOST)(req(), params(BOOK))).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(WRITE_LIMITS.bookMarks.max);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
    expect(readLines()).toHaveLength(WRITE_LIMITS.bookMarks.max);
    verify.mockResolvedValue({ u: "lecteur-37c", jfUser: "lecteur-37c", role: "user", jfId: JF, jti: "j" });
    expect((await readPOST(req(), params(BOOK))).status).toBe(200);
  });
});

describe("F38 — « Retirer de Continuer la lecture » : une ligne au premier retrait", () => {
  it("répété, le retrait n'écrit qu'une ligne ; relu puis retiré, une seconde", async () => {
    verify.mockResolvedValue({ u: "lecteur-38a", jfUser: "lecteur-38a", role: "user", jfId: JF, jti: "j" });
    const pos = (fraction: number) => progressPOST(req(JSON.stringify({ cfi: "epubcfi(/6/4!/4/2)", fraction })), params(BOOK));
    expect((await pos(0.4)).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await progressDELETE(req(), params(BOOK))).status).toBe(200);
    expect(readLines().map((l) => l.kind)).toEqual(["retiré"]);
    // Le retrait reste un retrait : daté, la position gardée.
    const row = getDb().prepare("SELECT dismissed_at, fraction FROM book_progress WHERE account = ?").get("lecteur-38a") as { dismissed_at: number | null; fraction: number };
    expect(row.dismissed_at).not.toBeNull();
    expect(row.fraction).toBeCloseTo(0.4);
    // Une page lue le remet dans la rangée ; un nouveau retrait est un nouveau fait.
    await new Promise((r) => setTimeout(r, 5));
    expect((await pos(0.5)).status).toBe(200);
    expect((await progressDELETE(req(), params(BOOK))).status).toBe(200);
    expect(readLines().map((l) => l.kind)).toEqual(["retiré", "retiré"]);
  });

  it("une boucle de retraits est arrêtée par compte (429)", async () => {
    verify.mockResolvedValue({ u: "lecteur-38b", jfUser: "lecteur-38b", role: "user", jfId: JF, jti: "j" });
    const statuses: number[] = [];
    for (let i = 0; i < WRITE_LIMITS.bookMarks.max + 5; i++) statuses.push((await progressDELETE(req(), params(BOOK))).status);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
  });
});
