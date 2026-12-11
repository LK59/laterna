import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";

/**
 * Le garde-fou des mots trop courants compte aussi ce qu'un début de mot ramène (audit F74, 11/12/2026).
 *
 * `TOO_COMMON` refuse une question dont le mot le plus rare touche plus de 60 000 répliques — y répondre
 * tenait la boucle 200 à 340 ms. Mais le coût d'un mot comptait ses formes exactes et ses coupures, jamais
 * l'expansion de son début de mot (`"thi"*` : this, think, thing…) : « thi », « the thi » ou « you the i a
 * to tha » passaient, et tenaient la boucle 90 à 220 ms chacune (mesuré le 11/12/2026 sur une copie de
 * l'index réel), 120 fois par minute et par compte.
 */

vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  process.env.DATA_DIR = mkdtempSync(`${tmpdir()}/repliques-prefixe-`);
});

import { writeLines, repliquesDb, type LineRow } from "@/lib/repliques/store";
import { searchDialogue, TOO_COMMON } from "@/lib/repliques/search";
import { normalizedText } from "@/lib/repliques/text";

const A = "a".repeat(32);
const B = "b".repeat(32);
const C = "c".repeat(32);
const row = (itemId: string, radarrId: number, startMs: number, text: string): LineRow => ({
  itemId, radarrId, lang: "fr", startMs, endMs: startMs + 2000, text, norm: normalizedText(text),
});
const setTerm = (term: string, n: number) =>
  repliquesDb().prepare("INSERT INTO terms (term, n) VALUES (?, ?) ON CONFLICT(term) DO UPDATE SET n = excluded.n").run(term, n);

beforeAll(async () => {
  await writeLines([
    row(A, 1, 10_000, "Le pingouin glisse sur la banquise."),
    row(A, 1, 20_000, "Un pingouinet sur la glace."),
    row(B, 2, 5_000, "On va avoir besoin d'un plus gros bateau."),
    row(B, 2, 9_000, "Le doublon est rangé."),
    row(C, 3, 4_000, "Le manchot prefixomane arrive."),
    row(C, 3, 8_000, "Un manchot sur l'iceberg."),
  ]);
});

describe("le coût d'un début de mot", () => {
  beforeEach(() => {
    vi.spyOn(performance, "now").mockReturnValue(0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuse un début de mot seul dont l'expansion est trop courante", () => {
    // Aucun mot « prefixo » : seul le début de mot répondrait, et il ramène plus que le seuil.
    setTerm("prefixomane", TOO_COMMON + 1);
    expect(searchDialogue("prefixo")).toMatchObject({ films: [], tooCommon: true });
  });

  it("additionne les mots que le début de mot ramène, chacun sous le seuil", () => {
    // Trois lettres : aucune correction proposée (`tolerance`), seul le début de mot répond.
    setTerm("zqwa", Math.ceil(TOO_COMMON / 2) + 1);
    setTerm("zqwb", Math.ceil(TOO_COMMON / 2) + 1);
    expect(searchDialogue("zqw").tooCommon).toBe(true);
  });

  it("refuse un mot courant suivi d'un début de mot courant (« the thi »)", () => {
    setTerm("courantissime", TOO_COMMON + 1);
    setTerm("prefixomane", TOO_COMMON + 1);
    expect(searchDialogue("courantissime prefixo").tooCommon).toBe(true);
  });

  it("cherche toujours un début de mot dont l'expansion est raisonnable", () => {
    const result = searchDialogue("plus gros bate");
    expect(result.films.map((f) => f.itemId)).toEqual([B]);
    expect(result.prefixes).toEqual(["bate"]);
    const pingouin = searchDialogue("pingou");
    expect(pingouin.tooCommon).toBeUndefined();
    expect(pingouin.films.map((f) => f.itemId)).toEqual([A]);
    expect(pingouin.films[0].lines).toHaveLength(2);
  });

  it("un mot rare à côté suffit, comme pour un mot courant", () => {
    setTerm("prefixomane", TOO_COMMON + 1);
    expect(searchDialogue("pingouin prefixo").tooCommon).toBeUndefined();
  });

  it("ne compte pas deux fois le mot tapé quand il est lui-même dans le vocabulaire", () => {
    // « doublon » (15 000, sous PREFIX_MAX : il vaut aussi début de mot) + « doublons » : 55 000 < 60 000.
    setTerm("doublon", 15_000);
    setTerm("doublons", 40_000);
    expect(searchDialogue("doublon").tooCommon).toBeUndefined();
    expect(searchDialogue("doublon").films.map((f) => f.itemId)).toEqual([B]);
  });

  /** Les expressions envoyées à FTS5 par la recherche stricte et les rattrapages (pas les coupures entre répliques). */
  const strictExpressions = (run: () => void): string[] => {
    const db = repliquesDb();
    const seen: string[] = [];
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      const statement = prepare(sql);
      if (!/MATCH/.test(sql) || /JOIN lines l2/.test(sql)) return statement;
      const all = statement.all.bind(statement);
      return new Proxy(statement, { get: (target, key) => (key === "all" ? (...args: unknown[]) => (seen.push(String(args[0])), all(...args)) : Reflect.get(target, key)) });
    }) as typeof db.prepare);
    run();
    return seen;
  };

  // Le garde-fou ne juge que le mot le moins coûteux : un début de mot courant à côté d'un mot rare
  // (« zebra thi ») passait, et rangé parmi les mots rares sur son `freq` nul, il partait quand même à
  // FTS5 avec toute son expansion (revue adverse R4 du 11/12/2026).
  it("un début de mot courant à côté d'un mot rare est vérifié dans les répliques du mot rare, jamais déroulé par l'index", () => {
    setTerm("prefixomane", TOO_COMMON * 5);
    let result: ReturnType<typeof searchDialogue> | undefined;
    const sent = strictExpressions(() => (result = searchDialogue("manchot prefixo")));
    expect(result?.films.map((f) => f.itemId)).toEqual([C]);
    expect(result?.films[0].lines.map((l) => l.text)).toEqual(["Le manchot prefixomane arrive."]);
    expect(sent.length).toBeGreaterThan(0);
    for (const expression of sent) expect(expression).not.toContain('"prefixo"*');
  });

  it("de même pour les rattrapages approchés, quand aucune réplique n'a tous les mots", () => {
    setTerm("prefixomane", TOO_COMMON * 5);
    let result: ReturnType<typeof searchDialogue> | undefined;
    const sent = strictExpressions(() => (result = searchDialogue("manchot iceberg prefixo")));
    expect(result?.films.map((f) => f.itemId)).toEqual([C]);
    // Comme à côté d'un mot courant, les variantes ne retirent que des mots rares : « Le manchot prefixomane
    // arrive. » (deux mots sur trois) venait de la variante « manchot prefixo* », qui déroulait l'expansion.
    expect(result?.films[0].lines.map((l) => l.text)).toEqual(["Un manchot sur l'iceberg."]);
    for (const expression of sent) expect(expression).not.toContain('"prefixo"*');
  });
});
