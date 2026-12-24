import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { primaryLanguage } from "@/lib/books/metadata";
import { parseOpf } from "@/lib/books/epubMeta";

/**
 * La lecture de l'OPF réécrite en une passe (audit de sécurité du 10/12/2026, F17) doit trouver
 * **exactement** ce que trouvaient les expressions d'avant. Elles sont gardées ici, figées, comme
 * référence — et seulement ici : elles étaient quadratiques, et un OPF forgé tenait la boucle
 * d'événements du serveur des heures.
 *
 * `OPF_CORPUS=<dossier>` compare en plus chaque `.opf` du dossier (les OPF d'une bibliothèque, extraits
 * à part : rien de tel n'est versionné).
 */

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0*39;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .trim();

const attrBefore = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? (m[1] ?? m[2]) : undefined;
};

function resolvePath(base: string, href: string): string {
  const parts = (base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "").split("/").filter(Boolean);
  // Seul écart voulu avec la version d'avant (24/12/2026) : une adresse mal encodée est gardée telle quelle, au lieu
  // d'une erreur qui emportait la série et l'auteur du livre.
  let plain = href.split("#")[0];
  try {
    plain = decodeURIComponent(plain);
  } catch {
    /* gardée telle quelle */
  }
  for (const seg of plain.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

function parseOpfBefore(opf: string, opfPath = "") {
  const metas = opf.match(/<(?:[\w-]+:)?meta\b[^>]*>/gi) ?? [];
  const metaContent = (name: string) => {
    for (const tag of metas) if (attrBefore(tag, "name")?.toLowerCase() === name) return decodeXml(attrBefore(tag, "content") ?? "");
    return null;
  };
  let series = metaContent("calibre:series") || null;
  let index = Number.parseFloat(metaContent("calibre:series_index") ?? "");
  if (!series) {
    const coll = /<(?:[\w-]+:)?meta\b[^>]*property\s*=\s*["']belongs-to-collection["'][^>]*>([^<]*)<\/(?:[\w-]+:)?meta>/i.exec(opf);
    if (coll) {
      series = decodeXml(coll[1]) || null;
      const id = attrBefore(coll[0], "id")?.replace(/[^\w-]/g, "");
      if (id) {
        const pos =
          new RegExp(`<(?:[\\w-]+:)?meta\\b[^>]*refines\\s*=\\s*["']#${id}["'][^>]*property\\s*=\\s*["']group-position["'][^>]*>([^<]*)<`, "i").exec(opf) ??
          new RegExp(`<(?:[\\w-]+:)?meta\\b[^>]*property\\s*=\\s*["']group-position["'][^>]*refines\\s*=\\s*["']#${id}["'][^>]*>([^<]*)<`, "i").exec(opf);
        if (pos) index = Number.parseFloat(pos[1]);
      }
    }
  }
  const subjects = [...opf.matchAll(/<(?:dc:)?subject\b[^>]*>([^<]*)<\/(?:dc:)?subject>/gi)].map((m) => decodeXml(m[1])).filter(Boolean);
  const creators = [...opf.matchAll(/<(?:dc:)?creator\b([^>]*)>([^<]*)<\/(?:dc:)?creator>/gi)]
    .filter((m) => {
      const role = attrBefore(m[1], "opf:role") ?? attrBefore(m[1], "role");
      return !role || role.toLowerCase() === "aut";
    })
    .map((m) => decodeXml(m[2]))
    .filter(Boolean);
  const items = opf.match(/<(?:[\w-]+:)?item\b[^>]*>/gi) ?? [];
  const coverId = metaContent("cover");
  const coverItem =
    (coverId ? items.find((tag) => attrBefore(tag, "id") === coverId && /^image\//i.test(attrBefore(tag, "media-type") ?? "image/")) : undefined) ??
    items.find((tag) => /\bcover-image\b/i.test(attrBefore(tag, "properties") ?? ""));
  const href = coverItem ? attrBefore(coverItem, "href") : undefined;
  const language = primaryLanguage(decodeXml(/<(?:dc:)?language\b[^>]*>([^<]*)<\/(?:dc:)?language>/i.exec(opf)?.[1] ?? ""));
  return {
    ...(language ? { language } : {}),
    series,
    seriesIndex: series && Number.isFinite(index) ? index : null,
    subjects,
    creators: [...new Set(creators)].slice(0, 8),
    coverPath: href ? resolvePath(opfPath, href) : null,
  };
}

/** Le résultat, ou l'erreur levée — les deux versions doivent échouer pareil (un `href` mal encodé). */
function outcome(parse: (opf: string, opfPath?: string) => unknown, opf: string): unknown {
  try {
    return parse(opf, "OEBPS/content.opf");
  } catch (error) {
    return `erreur : ${(error as Error).message}`;
  }
}

const CORPUS = [
  `<package><metadata><meta name="calibre:series" content="Cherub"/><meta name="calibre:series_index" content="10"/><dc:subject>Aventure</dc:subject><dc:subject>Espionnage</dc:subject></metadata></package>`,
  `<package><metadata><meta property="belongs-to-collection" id="c01">Les Rougon-Macquart</meta><meta refines="#c01" property="collection-type">series</meta><meta refines="#c01" property="group-position">7</meta></metadata></package>`,
  `<package><metadata><opf:meta property="group-position" refines="#c02">3</opf:meta><opf:meta property='belongs-to-collection' id='c02'>Série</opf:meta></metadata></package>`,
  `<package><metadata><meta name="calibre:series" content="Les ailes d'Alexanne"/><meta name="calibre:series_index" content="2"/></metadata></package>`,
  `<package><metadata><meta name='calibre:series' content='Le "Cycle"'/></metadata></package>`,
  `<package><metadata><dc:creator opf:role="aut">Vargas, Fred</dc:creator><dc:creator opf:role="ill">Un illustrateur</dc:creator><meta name="cover" content="couv"/></metadata><manifest><item id="couv" href="../Images/couv%201.jpg" media-type="image/jpeg"/></manifest></package>`,
  `<package><metadata><dc:creator>Guillaume Musso</dc:creator><dc:language>fr-FR</dc:language></metadata><manifest><item properties="cover-image" id="ci" href="cover.png" media-type="image/png"/></manifest></package>`,
  `<package><metadata><DC:Language>EN</DC:Language><dc:language>de</dc:language><META NAME="CALIBRE:SERIES" CONTENT="Majuscules &amp; entités &#233;"/></metadata></package>`,
  `<meta name = "calibre:series"content="collé"><meta name="calibre:series_index" content="x">`,
  `<meta name="calibre:series" content="un"><meta name="calibre:series" content="deux">`,
  `<meta <meta name="calibre:series" content="imbriqué">`,
  `<x <meta name="cover" content="i1"> <item id="i1" href="a/../b/./c.jpg" media-type="text/plain"> <item id="i1" href="d.jpg">`,
  `<dc:subject <dc:subject>a</dc:subject> <dc:subject>b<dc:subject>c</dc:subject></dc:subject>`,
  `<dc:creator role="AUT">A</dc:creator><dc:creator opf:role='edt' role="aut">B</dc:creator><dc:creator>A</dc:creator>`,
  `<meta property="belongs-to-collection" id="c1">S</meta><meta property="group-position">9</meta><meta refines="#c1" >x<meta refines="#c1" property="group-position">4<`,
  `<meta property="belongs-to-collection" id="c 1!">S</meta><meta refines="#c1" property="group-position">5</meta>`,
  `<meta property="belongs-to-collection">Sans id</meta>`,
  `<meta property="belongs-to-collection" id="c1">S</xmeta><meta property="belongs-to-collection" id="c2">T</meta><meta refines="#c2" property="group-position">2.5</meta>`,
  `<item id="cover-image" properties="cover-image nav" href="x.jpg"><item href="y.jpg" properties="nocover-image">`,
  `<meta name="cover" content="c"><item id="c" href="%E0%A4%A.jpg" media-type="image/jpeg">`,
  `name="x" <meta name="calibre:series" content="sans fin`,
  `<meta name="calibre:series" content='a"b'>`,
  ``,
  `<<<>>>`,
  `<meta>`,
  `<meta name=calibre:series content=sans-guillemets>`,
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
  "<meta", "<opf:meta", "<metadata", "</meta>", "</opf:meta>", " name=", " NAME=", ' content="', '"', "'", ">", "<", "/>",
  "calibre:series", "calibre:series_index", "cover", ' property="belongs-to-collection"', " property='group-position'",
  ' id="c1"', ' refines="#c1"', " refines='#c1'", "<dc:subject>", "</dc:subject>", "<subject", "<dc:creator", ' opf:role="aut"',
  " role='ill'", "</dc:creator>", "<item", ' id="cover"', ' href="i.jpg"', ' media-type="image/jpeg"', ' properties="cover-image"',
  "<dc:language>", "</dc:language>", "fr", "Texte", "3", " ", "=", "&amp;",
];

describe("la lecture de l'OPF en une passe (F17)", () => {
  it("trouve exactement ce que trouvaient les expressions, sur des OPF réels et des cas tordus", () => {
    for (const opf of CORPUS) expect(outcome(parseOpf, opf), opf).toEqual(outcome(parseOpfBefore, opf));
  });

  it("trouve exactement la même chose sur 20 000 OPF tirés au hasard dans le vocabulaire des balises", () => {
    const next = random(20261210);
    for (let n = 0; n < 20_000; n++) {
      const count = Math.floor(next() * 30);
      let opf = "";
      for (let k = 0; k < count; k++) opf += TOKENS[Math.floor(next() * TOKENS.length)];
      expect(outcome(parseOpf, opf), opf).toEqual(outcome(parseOpfBefore, opf));
    }
  });

  it("reste linéaire sur un OPF forgé de 8 Mio — la taille la plus grande qu'on décompresse", () => {
    const size = 8 * 1024 * 1024;
    const fill = (unit: string, tail = "") => unit.repeat(Math.floor((size - tail.length) / unit.length)) + tail;
    const forged = [
      fill("<meta"),
      fill("<item"),
      fill("<dc:subject"),
      fill("<dc:creator"),
      fill("<dc:language"),
      fill("<meta", ">"),
      fill("<dc:subject", ">"),
      fill("<meta property='belongs-to-collection'", ">x"),
      fill("<meta property='belongs-to-collection' id='c1'>S</meta><meta refines='#c1'", ">"),
      fill(' name="', "<meta"),
      "<meta " + fill(' name="', ">"),
      "<meta " + fill(" name='calibre:series' content=\"", ">"),
      "<meta property='belongs-to-collection' id='c1'>S</meta><meta " + fill(" refines='#c1'", " property='group-position'>"),
    ];
    for (const opf of forged) {
      const started = performance.now();
      parseOpf(opf, "content.opf");
      expect(performance.now() - started, opf.slice(0, 60)).toBeLessThan(3000);
    }
    // Et le même résultat qu'avant, sur une taille où l'ancienne version répond encore.
    for (const opf of forged) {
      const small = opf.slice(0, 1500) + opf.slice(-60);
      expect(outcome(parseOpf, small)).toEqual(outcome(parseOpfBefore, small));
    }
  });

  const corpus = process.env.OPF_CORPUS;
  it.skipIf(!corpus)("trouve exactement la même chose sur chaque OPF du dossier OPF_CORPUS", () => {
    const files = fs.readdirSync(corpus!).filter((f) => f.endsWith(".opf"));
    for (const file of files) {
      const opf = fs.readFileSync(path.join(corpus!, file), "utf8");
      expect(outcome(parseOpf, opf), file).toEqual(outcome(parseOpfBefore, opf));
    }
    console.log(`OPF comparés : ${files.length}`);
  });
});

describe("une référence numérique hors d'Unicode (N4)", () => {
  // Elle levait une RangeError : le livre passait pour un échec passager, relu à chaque analyse.
  const series = (entity: string) => parseOpf(`<metadata><meta name="calibre:series" content="A${entity}B"/></metadata>`).series;

  it("devient U+FFFD, comme dans un navigateur, au lieu de lever", () => {
    for (const entity of ["&#1114112;", "&#99999999;", "&#" + "9".repeat(400) + ";", "&#0;", "&#000;", "&#55296;", "&#57343;"]) {
      expect(series(entity), entity).toBe("A\ufffdB");
    }
  });

  it("laisse les autres telles qu'avant", () => {
    expect(series("&#233;")).toBe("AéB");
    expect(series("&#1114111;")).toBe("A\u{10ffff}B");
    expect(series("&#55295;&#57344;")).toBe("A\ud7ff\ue000B");
    expect(series("&#039;&#9;")).toBe("A'\tB");
  });
});
