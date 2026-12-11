import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Les lignes qu'un compte peut écrire dans `cine.db` sont bornées et leur débit limité (audit F49,
 * F50, 11/12/2026).
 *
 * `POST /api/watchlist` insérait une ligne par identifiant TMDB inventé, sans borne ni débit : un
 * script faisait grossir `cine.db` sur le volume partagé, et la vérification de disponibilité lit toute
 * la table d'un coup. Les signets d'un livre étaient bornés à 500 par livre, mais ni par compte ni en
 * débit : 500 × chaque livre visible, ~2,4 Ko la ligne. Mesuré le 11/12/2026 sur une copie de la base :
 * 95 titres au plus dans une liste, aucun signet — les bornes sont des dizaines de fois au-dessus.
 */

// Une base à soi : ce fichier écrit et vide des tables entières.
await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "laterna-listes-bornees-"));
});

vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
const verify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => verify(...a) }));
vi.mock("@/lib/books/guard", () => ({
  booksCaller: async () => ({ u: "lecteur", role: "user", jfId: "jf-lecteur" }),
  bookIdOf: (raw: string | undefined) => (raw && /^[0-9a-f]{32}$/.test(raw) ? raw : null),
}));
vi.mock("@/lib/books/library", () => ({ bookFor: async () => ({ id: "x" }) }));

import { POST as watchlistPOST } from "@/app/api/watchlist/route";
import { POST as bookmarkPOST } from "@/app/api/books/[id]/bookmarks/route";
import { addBookmark, MAX_ACCOUNT_BOOKMARKS, MAX_BOOKMARKS } from "@/lib/books/bookmarks";
import { WATCHLIST_MAX_ROWS, WATCHLIST_WRITES_PER_MINUTE, BOOKMARK_WRITES_PER_MINUTE } from "@/lib/listLimits";
import { getDb } from "@/lib/db";

const wreq = (body: unknown) =>
  ({
    cookies: { get: (n: string) => (n === "cine_session" ? { value: "t" } : undefined) },
    nextUrl: new URL("http://l/api/watchlist"),
    json: async () => body,
  }) as unknown as NextRequest;
const breq = (body: unknown) => ({ cookies: { get: () => ({ value: "t" }) }, headers: new Headers(), text: async () => JSON.stringify(body) }) as unknown as NextRequest;
const book = (n: number) => n.toString(16).padStart(32, "0");
const film = (tmdbId: number) => ({ mediaType: "movie", tmdbId, title: `Film ${tmdbId}` });

function fillWatchlist(userId: string, n: number) {
  const db = getDb();
  const insert = db.prepare(
    "INSERT INTO watchlist (user_id, media_type, tmdb_id, title, status, created_at, updated_at) VALUES (?, 'movie', ?, ?, 'to_watch', 0, 0)"
  );
  db.transaction(() => {
    for (let i = 1; i <= n; i++) insert.run(userId, i, `Film ${i}`);
  })();
}

beforeEach(() => {
  verify.mockReset();
  const db = getDb();
  db.exec("DELETE FROM watchlist; DELETE FROM book_bookmarks;");
});

describe("POST /api/watchlist — bornes par compte", () => {
  it("refuse un titre de plus quand la liste est pleine, mais met à jour un titre déjà là", async () => {
    verify.mockResolvedValue({ u: "plein", jfId: "jf-plein", role: "user" });
    fillWatchlist("jf-plein", WATCHLIST_MAX_ROWS);
    const refused = await watchlistPOST(wreq(film(WATCHLIST_MAX_ROWS + 1)));
    expect(refused.status).toBe(409);
    const count = (getDb().prepare("SELECT COUNT(*) AS n FROM watchlist WHERE user_id = 'jf-plein'").get() as { n: number }).n;
    expect(count).toBe(WATCHLIST_MAX_ROWS);
    // Un titre déjà dans la liste se met à jour comme avant.
    const updated = await watchlistPOST(wreq({ ...film(7), title: "Film 7 (titre corrigé)" }));
    expect(updated.status).toBe(200);
    expect((await updated.json()).item.title).toBe("Film 7 (titre corrigé)");
  });

  it("la borne est celle du compte : un autre compte ajoute normalement", async () => {
    fillWatchlist("jf-plein", WATCHLIST_MAX_ROWS);
    verify.mockResolvedValue({ u: "autre", jfId: "jf-autre", role: "user" });
    expect((await watchlistPOST(wreq(film(1)))).status).toBe(200);
  });

  it("limite le débit d'écriture d'un compte, très au-dessus d'un ajout de saga entière", async () => {
    verify.mockResolvedValue({ u: "boucle", jfId: "jf-boucle", role: "user" });
    // Une saga ajoutée d'un geste (`CollectionModal`) envoie un POST par film : quelques dizaines.
    expect(WATCHLIST_WRITES_PER_MINUTE).toBeGreaterThanOrEqual(100);
    const statuses: number[] = [];
    for (let i = 1; i <= WATCHLIST_WRITES_PER_MINUTE + 1; i++) statuses.push((await watchlistPOST(wreq(film(i)))).status);
    expect(statuses.slice(0, WATCHLIST_WRITES_PER_MINUTE).every((s) => s === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Un autre compte n'en pâtit pas.
    verify.mockResolvedValue({ u: "voisin", jfId: "jf-voisin", role: "user" });
    expect((await watchlistPOST(wreq(film(1)))).status).toBe(200);
  });
});

describe("signets — bornes par compte", () => {
  const mark = (i: number) => ({ cfi: `epubcfi(/6/4!/4/2/${i})`, fraction: 0.5, chapter: "Un", excerpt: "…" });

  it("au-delà de la borne du compte, tous livres confondus, le plus ancien laisse sa place", () => {
    const perBook = Math.min(MAX_BOOKMARKS, 400);
    const books = Math.ceil((MAX_ACCOUNT_BOOKMARKS + 10) / perBook);
    let t = 1;
    for (let b = 0; b < books; b++) for (let i = 0; i < perBook; i++) addBookmark("compte", book(b), mark(i), t++);
    const db = getDb();
    const n = (db.prepare("SELECT COUNT(*) AS n FROM book_bookmarks WHERE account = 'compte'").get() as { n: number }).n;
    expect(n).toBe(MAX_ACCOUNT_BOOKMARKS);
    // Les plus anciens (le premier livre) sont partis ; le dernier posé est là.
    const oldest = db.prepare("SELECT MIN(created_at) AS t FROM book_bookmarks WHERE account = 'compte'").get() as { t: number };
    expect(oldest.t).toBe(t - MAX_ACCOUNT_BOOKMARKS);
    // Un autre compte n'est pas touché.
    addBookmark("autre", book(0), mark(0), 1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM book_bookmarks WHERE account = 'autre'").get() as { n: number }).n).toBe(1);
  });

  it("la borne par livre reste celle d'avant", () => {
    for (let i = 0; i < MAX_BOOKMARKS + 3; i++) addBookmark("compte", book(1), mark(i), i + 1);
    const n = (getDb().prepare("SELECT COUNT(*) AS n FROM book_bookmarks WHERE account = 'compte'").get() as { n: number }).n;
    expect(n).toBe(MAX_BOOKMARKS);
  });

  it("limite le débit d'écriture d'un compte, au-dessus d'une file hors ligne entière", async () => {
    // `bookSync.ts` garde au plus 300 écritures hors ligne et les renvoie d'un trait au retour du réseau.
    expect(BOOKMARK_WRITES_PER_MINUTE).toBeGreaterThanOrEqual(300);
    const statuses: number[] = [];
    for (let i = 0; i <= BOOKMARK_WRITES_PER_MINUTE; i++) {
      statuses.push((await bookmarkPOST(breq(mark(i)), { params: Promise.resolve({ id: book(2) }) })).status);
    }
    expect(statuses.slice(0, BOOKMARK_WRITES_PER_MINUTE).every((s) => s === 200)).toBe(true);
    // 429 : la file du lecteur la garde et la renverra (`deliver`), rien n'est perdu.
    expect(statuses.at(-1)).toBe(429);
  });
});
