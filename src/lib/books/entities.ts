/**
 * Les références de caractères des textes venus d'un livre — l'OPF d'un EPUB (`epubMeta.ts`), le résumé que
 * Jellyfin en recopie et la description de Google Books (`plainOverview`). Un seul endroit : la borne posée
 * d'un côté le 11/12/2026 (N4) manquait de l'autre, et un seul `&#99999999;` dans un résumé rendait le livre
 * inouvrable — la fiche, le fichier et la position passent tous par lui (24/12/2026).
 */

/**
 * Le caractère d'une référence numérique. Hors d'Unicode (`&#99999999;`), `fromCodePoint` levait une
 * RangeError : le livre passait pour un échec passager, relu et noté au journal à chaque analyse, sans
 * jamais de métadonnées (audit de sécurité du 11/12/2026, N4). Un navigateur, en HTML, met U+FFFD à la
 * place — et de même pour `&#0;` et une moitié de paire (U+D800 à U+DFFF), que XML interdit aussi ;
 * une moitié seule serait de toute façon devenue U+FFFD à l'écriture en UTF-8.
 */
function characterReference(code: number): string {
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
}

/**
 * Décimales (`&#233;`) et hexadécimales (`&#xE9;`) : du XML aussi valide l'une que l'autre. Seules les premières
 * étaient lues — « Conan O&#x27;Brien » s'affichait tel quel, et une série ainsi écrite se séparait de ses autres
 * tomes (24/12/2026).
 */
export function decodeNumericReferences(text: string): string {
  return text.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string | undefined, dec: string | undefined) => characterReference(hex ? Number.parseInt(hex, 16) : Number(dec)));
}

/** Les entités de Latin-1, dans l'ordre d'Unicode à partir de U+00A1 (`&nbsp;`, U+00A0, devient une espace ailleurs). */
const LATIN1 =
  "iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";

const NAMED = new Map<string, string>([
  ...LATIN1.split(" ").map((name, i): [string, string] => [name, String.fromCharCode(0xa1 + i)]),
  ["OElig", "Œ"], ["oelig", "œ"], ["Yuml", "Ÿ"], ["ndash", "–"], ["mdash", "—"], ["lsquo", "‘"], ["rsquo", "’"], ["sbquo", "‚"],
  ["ldquo", "“"], ["rdquo", "”"], ["bdquo", "„"], ["lsaquo", "‹"], ["rsaquo", "›"], ["hellip", "…"], ["bull", "•"], ["euro", "€"], ["trade", "™"],
]);

/** Les entités nommées courantes du HTML (`&eacute;`, `&rsquo;`) ; une inconnue reste telle quelle. */
export function decodeNamedEntities(text: string): string {
  return text.replace(/&([A-Za-z]{2,6}\d{0,2});/g, (whole, name: string) => NAMED.get(name) ?? whole);
}
