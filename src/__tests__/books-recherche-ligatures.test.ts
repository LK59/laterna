import { describe, expect, it } from "vitest";
// @ts-expect-error foliate-js est du JavaScript copié tel quel, sans types.
import { search as engine } from "@/lib/books/foliate/search.js";

/** Chercher dans le livre (§129) : « coeur », tapé sans « œ », trouve « cœur », et l'inverse (24/12/2026). */
type Hit = { range: { startIndex: number; startOffset: number; endIndex: number; endOffset: number }; excerpt: { match: string } };
const search = engine as (strs: string[], query: string, options: Record<string, unknown>) => Iterable<Hit>;
const find = (strs: string[], query: string, options: Record<string, unknown> = {}) =>
  // Ce que `searchMatcher` demande toujours, sans « mots entiers ».
  [...search(strs, query, { locales: "fr", granularity: "grapheme", ...options })].map(({ range: r }) => {
    // Le passage que la page surlignera, reconstitué depuis la plage.
    if (r.startIndex === r.endIndex) return strs[r.startIndex].slice(r.startOffset, r.endOffset);
    return strs[r.startIndex].slice(r.startOffset) + strs.slice(r.startIndex + 1, r.endIndex).join("") + strs[r.endIndex].slice(0, r.endOffset);
  });

describe("la recherche dans un livre", () => {
  it.each([
    ["coeur", "Un cœur simple", ["cœur"]],
    ["cœur", "Un coeur simple", ["coeur"]],
    ["cœur", "Un cœur, deux CŒURS", ["cœur", "CŒUR"]],
    ["soeurs", "Ses sœurs et l'œuvre", ["sœurs"]],
    ["oeuvre", "sœurs, œuvre", ["œuvre"]],
    ["ex aequo", "arrivés ex æquo", ["ex æquo"]],
    ["strasse", "die Straße", ["Straße"]],
  ])("« %s » dans « %s »", (query, text, expected) => {
    expect(find([text], query)).toEqual(expected);
  });
  it("à cheval sur deux morceaux de texte", () => {
    expect(find(["Un c", "œ", "ur simple"], "coeur")).toEqual(["cœur"]);
  });
  it("le reste ne change pas : accents, casse, espaces, mots entiers", () => {
    expect(find(["Été, ete et ÉTÉ"], "été")).toEqual(["Été", "ete", "ÉTÉ"]);
    expect(find(["le  grand\n jeu"], "grand jeu")).toEqual(["grand\n jeu"]);
    expect(find(["aaa"], "aa")).toEqual(["aa", "aa"]);
    expect(find(["rien ici"], "cœur")).toEqual([]);
    expect(find(["un cœur, des cœurs"], "coeur", { granularity: "word" })).toEqual(["cœur"]);
  });
});
