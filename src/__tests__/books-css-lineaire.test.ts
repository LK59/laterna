import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { sanitizeCss, staysInBook } from "@/lib/books/sanitize";
// @ts-expect-error foliate-js est du JavaScript copié tel quel, sans types.
import { cssUrlSpans as spans } from "@/lib/books/foliate/epub.js";

const cssUrlSpans = spans as (css: string) => { start: number; end: number; url: string }[];

/**
 * `sanitizeCss` réécrit en une passe pour ses `url(…)` (audit de sécurité du 11/12/2026, N3) doit
 * rendre **exactement** la feuille que rendait l'expression d'avant. Elle est gardée ici, figée, comme
 * référence — et seulement ici : 100 Ko de `url(` répété tenaient la boucle 9,8 s, et des blancs après
 * un seul `url(` bien plus longtemps.
 *
 * `CSS_CORPUS=<dossier>` compare en plus chaque `.css` du dossier (les feuilles des EPUB d'une
 * bibliothèque, extraites à part : rien de tel n'est versionné).
 */

const ORIGIN = "https://laterna.example";

function sanitizeCssBefore(css: string, origin: string | null): string {
  return css
    .replace(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]*)\1\s*\)?[^;]*;?/gi, (rule, _q: string, url: string) => (staysInBook(url, origin) ? rule : ""))
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (whole, _q: string, url: string) => (staysInBook(url, origin) ? whole : "none"))
    .replace(/expression\s*\(/gi, "invalid(")
    .replace(/-moz-binding\s*:/gi, "-invalid-binding:")
    .replace(/(^|[;{\s])behavior\s*:/gi, "$1-invalid-behavior:");
}

const same = (css: string) => {
  for (const origin of [ORIGIN, null]) expect(sanitizeCss(css, origin), JSON.stringify(css.slice(0, 200))).toBe(sanitizeCssBefore(css, origin));
};

const CASES = [
  `@import url("https://evil.example/a.css"); @import 'blob:${ORIGIN}/ok'; p { background: url(https://evil.example/x.png) } q { background: url('blob:${ORIGIN}/img') }`,
  `a { background: url( "https://e.x/a.png"  ) } b { background: URL(  https://e.x/b.png  ) }`,
  `a { background: url("https://e.x/a.png') } b { background: url('x"y') } c { background: url("a"b") }`,
  `a { background: url(https://e.x/a.png" ) } b { background: url(x'y) } c { src: url(a) url(b) url(https://e.x) }`,
  `url(url(url(https://e.x/))) url("url(https://e.x)") url( ) url() url(""") url('')`,
  `url( https://e.x/ ) url(﻿"https://e.x" ) url(\n'//e.x'\t)`,
  `url(data:image/png;base64,AAAA) url("data:text/html,<script>") url(javascript:alert(1)) url(java\tscript:x)`,
  `url(#frag) url(../img/a.png) url(\\\\host\\share) url(//e.x/a)`,
  `uRl(https://e.x) UrL("https://e.x") url (https://e.x) xurl(https://e.x)`,
  `url(`, `url("`, `url("a"`, `url("a"  `, `url(a`, `url( `, `url(")`, `url('")`, `)url(`,
  `@import "https://e.x/a.css" screen; @import url(https://e.x) print; @import url( 'x.css' ) ;`,
  `p { behavior: url(x.htc); -moz-binding: url(x.xml#b); width: expression(alert(1)) }`,
];

/** Un générateur pseudo-aléatoire à graine : le même tirage à chaque passage. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = [
  "url(", "URL(", "uRl(", "ur", "l(", "(", ")", '"', "'", " ", "  ", "\t", "\n", " ", "﻿", " ", "a", "x.png",
  "https://e.x/", "//e.x/", "#f", "../i/", `blob:${ORIGIN}/`, "blob:https://autre.example/", "data:image/png,", "data:text/html,",
  "javascript:", "@import ", "@import", ";", "{", "}", ":", "behavior:", "expression(", "-moz-binding:", "\\", "ı", "İ",
];

describe("sanitizeCss en une passe (N3)", () => {
  it("rend exactement la feuille d'avant, sur des cas écrits à la main", () => {
    for (const css of CASES) same(css);
  });

  it("rend exactement la feuille d'avant sur 30 000 feuilles tirées au hasard dans le vocabulaire des adresses", () => {
    const next = random(20261211);
    let rewritten = 0;
    for (let n = 0; n < 30_000; n++) {
      const count = Math.floor(next() * 40);
      let css = "";
      for (let k = 0; k < count; k++) css += TOKENS[Math.floor(next() * TOKENS.length)];
      same(css);
      if (sanitizeCss(css, ORIGIN).includes("none")) rewritten++;
    }
    // Le tirage atteint bien le cas qui compte : des adresses remplacées, pas seulement des refus.
    expect(rewritten).toBeGreaterThan(500);
  });

  it("reste linéaire sur des feuilles forgées de 100 Ko", () => {
    const size = 100_000;
    const fill = (unit: string, tail = "") => unit.repeat(Math.floor((size - tail.length) / unit.length)) + tail;
    // Le premier tenait l'ancienne expression 9,8 s ; les cas à blancs, bien plus.
    const forged = [
      fill("url("),
      fill("url(a"),
      fill("url(\"a\" "),
      fill("url('"),
      "url(" + fill(" "),
      "url(" + fill(" ", '"'),
      'url("a"' + fill(" "),
      "url(" + fill(" ", "a"),
      fill("@import "),
      fill('@import "'),
      fill("@import url("),
      "@import" + fill(" "),
      fill("@import url(\"x"),
      fill("expression "),
      fill(" behavior"),
    ];
    for (const css of forged) {
      const started = performance.now();
      sanitizeCss(css, ORIGIN);
      expect(performance.now() - started, css.slice(0, 40)).toBeLessThan(250);
    }
    // Et la même feuille qu'avant, sur une taille où l'ancienne version répond encore (les blancs la
    // rendent cubique : 1 500 caractères lui coûtaient déjà des secondes).
    for (const css of forged) same(css.slice(0, 400) + css.slice(-60));
  });

  // Le remplacement des adresses par foliate-js passe avant ce nettoyage : son expression, elle, restait
  // (24/12/2026). Figée ici comme référence de `cssUrlSpans`.
  const spansBefore = (css: string) =>
    [...css.matchAll(/url\(\s*["']?([^'"\n]*?)\s*["']?\s*\)/gi)].map((m) => ({ start: m.index, end: m.index + m[0].length, url: m[1] }));
  const sameSpans = (css: string) => expect(cssUrlSpans(css), JSON.stringify(css.slice(0, 200))).toEqual(spansBefore(css));

  it("foliate-js trouve exactement les mêmes `url(…)` qu'avant, cas écrits à la main et tirage au hasard", () => {
    for (const css of CASES) sameSpans(css);
    const next = random(20261224);
    let found = 0;
    for (let n = 0; n < 30_000; n++) {
      const count = Math.floor(next() * 40);
      let css = "";
      for (let k = 0; k < count; k++) css += TOKENS[Math.floor(next() * TOKENS.length)];
      sameSpans(css);
      found += cssUrlSpans(css).length;
    }
    expect(found).toBeGreaterThan(5_000);
  });

  it("et les trouve en une passe sur une feuille forgée de 100 Ko", () => {
    const fill = (unit: string) => unit.repeat(Math.floor(100_000 / unit.length));
    const forged = ["url(" + fill(" "), fill("url("), fill("url(a") + "'x)", fill('url("a" '), fill("url('"), fill("url(a\n") + ")", "url(a" + fill("\n"), fill("url(a") + '"' + fill(" "), "url(a" + fill(" ") + "b"];
    for (const css of forged) {
      const started = performance.now();
      cssUrlSpans(css);
      expect(performance.now() - started, css.slice(0, 40)).toBeLessThan(250);
      sameSpans(css.slice(0, 120) + css.slice(-40));
    }
  });

  const corpus = process.env.CSS_CORPUS;
  it.skipIf(!corpus)("rend exactement la même feuille pour chaque .css du dossier CSS_CORPUS", () => {
    const files = fs.readdirSync(corpus!).filter((f) => f.endsWith(".css"));
    for (const file of files) {
      const css = fs.readFileSync(path.join(corpus!, file), "utf8");
      same(css);
      sameSpans(css);
    }
    console.log(`Feuilles comparées : ${files.length}`);
  }, 600_000);
});
