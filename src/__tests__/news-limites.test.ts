import { describe, it, expect, vi, afterAll } from "vitest";
import fs from "node:fs";

/**
 * Nos propres pages tiennent dans les bornes (`NEWS_LIMITS`), corrections du registre comprises
 * (24/12/2026). `sanitizeContent` coupe sans rien dire à chaque lecture : la page 10.60, onze groupes pour
 * dix permis, n'a jamais montré « Interface », et une phrase de la 9.1 s'arrêtait en plein mot.
 */
const dir = vi.hoisted(() => {
  const d = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cine-news-limites-"));
  process.env.DATA_DIR = d;
  return d as string;
});
vi.mock("@/lib/dataDir", () => ({ DATA_DIR: dir }));

import { applyFixesLedger, getDb } from "@/lib/db";
import { sanitizeByLang } from "@/lib/news/content";

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Les espaces réunis, comme à la lecture : seule une coupe doit faire une différence. */
const flat = (json: string) => JSON.parse(json, (_k, v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v));

describe("les pages écrites dans le code, registre versé", () => {
  it("aucune n'est coupée à la lecture, dans aucune langue", () => {
    const db = getDb();
    // Les brouillons aussi : publiés, ils reçoivent les corrections qui les attendent.
    db.prepare("UPDATE news_pages SET status = 'published', seq = COALESCE(seq, 1000 + id)").run();
    applyFixesLedger(db);
    const pages = db.prepare("SELECT version, content FROM news_pages").all() as { version: string; content: string }[];
    expect(pages.length).toBeGreaterThan(10);
    for (const { version, content } of pages) {
      const written = flat(content);
      const read = sanitizeByLang(written);
      for (const lang of ["fr", "en", "es", "de"] as const) {
        if (written[lang]) expect(read[lang], `${version} (${lang})`).toEqual(written[lang]);
      }
    }
  });
});
