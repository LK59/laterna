import { afterAll, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Son propre dossier : la base est fermée puis rouverte pour rejouer la migration.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cine-meta-hexa-"));
const before = process.env.DATA_DIR;
afterAll(() => {
  process.env.DATA_DIR = before;
  fs.rmSync(DIR, { recursive: true, force: true });
});

it("les EPUB lus avant le décodage des références hexadécimales sont relus une fois, et eux seuls (24/12/2026)", async () => {
  process.env.DATA_DIR = DIR;
  const open = async () => {
    vi.resetModules();
    return (await import("@/lib/db")).getDb();
  };
  const etags = (db: Awaited<ReturnType<typeof open>>) =>
    Object.fromEntries((db.prepare("SELECT item_id, etag FROM book_meta").all() as { item_id: string; etag: string }[]).map((r) => [r.item_id, r.etag]));

  let db = await open();
  const add = db.prepare("INSERT INTO book_meta (item_id, etag, series, series_index, subjects, creators, checked_at) VALUES (?, 'e', ?, NULL, ?, ?, 1)");
  add.run("serie", "L&#x27;Assassin royal", "[]", "[]");
  add.run("auteur", null, "[]", '["Conan O&#X27;Brien"]');
  add.run("genre", null, '["&#xC9;pouvante"]', "[]");
  add.run("propre", "L'Assassin royal", '["Fantasy & co"]', '["Robin Hobb"]');
  db.prepare("DELETE FROM migrations_done WHERE name = 'book-meta-hexa'").run();
  db.close();

  db = await open();
  expect(etags(db)).toEqual({ serie: "", auteur: "", genre: "", propre: "e" });
  db.prepare("UPDATE book_meta SET etag = 'e'").run();
  db.close();

  db = await open();
  expect(new Set(Object.values(etags(db)))).toEqual(new Set(["e"]));
  db.close();
});
