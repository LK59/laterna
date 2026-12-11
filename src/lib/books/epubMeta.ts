import { inflateRawSync } from "node:zlib";
import { config } from "@/lib/config";
import { primaryLanguage } from "@/lib/books/metadata";
import { getDb } from "@/lib/db";
import { jellyfinAuthHeaders } from "@/lib/jellyfinAuth";
import { passJellyfinFetch } from "@/lib/jellyfinBreaker";
import { jellyfinIdSegment } from "@/lib/jellyfinPath";
import { logError } from "@/lib/logger";
import { anyPlaybackBeat } from "@/lib/activity/presence";

/**
 * Ce que l'EPUB dit de lui-même (DECISIONS.md §127) : sa série et son rang, ses sujets, ses auteurs,
 * l'emplacement de sa couverture.
 *
 * Jellyfin donne à un livre le nom de son **dossier** pour série (l'auteur, un lot), n'a d'auteur que
 * pour une partie des livres et de couverture que pour une autre. Le paquet OPF de l'EPUB les a presque
 * toujours : `calibre:series` / `calibre:series_index` ou `belongs-to-collection` / `group-position`,
 * `dc:creator`, `dc:subject`, `meta name="cover"` ou `properties="cover-image"`.
 *
 * On n'en lit que le nécessaire, par plages, à travers le relais de téléchargement de Jellyfin : la fin
 * du fichier (le répertoire central du zip), puis `META-INF/container.xml`, puis l'OPF — quelques
 * dizaines de kilo-octets, jamais le livre. Une fois par fichier : le résultat est gardé en base
 * (`book_meta`), avec l'empreinte du fichier chez Jellyfin (`Etag`) — un fichier remplacé est relu.
 *
 * La lecture ne doit jamais ralentir l'application : elle ne démarre qu'à la demande de la grille
 * (jamais au lancement), deux livres à la fois au plus, rend la main à la boucle entre deux livres,
 * ralentit à un livre par seconde tant qu'un film joue (`anyPlaybackBeat`), et écrit en base par lots,
 * dans une transaction courte.
 */

export interface EpubMeta {
  series: string | null;
  seriesIndex: number | null;
  subjects: string[];
  creators: string[];
  /** Le chemin de l'image de couverture dans le zip ; `null` : l'EPUB n'en déclare pas. */
  coverPath: string | null;
  /** La langue (`dc:language`, sous-étiquette principale : « fr », « en ») ; absente si l'EPUB n'en dit rien. */
  language?: string;
}

export { primaryLanguage };

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

/**
 * Un fichier qui n'est pas un EPUB lisible — zip tronqué, en-tête faux, pas d'OPF —, par opposition à
 * un échec passager (Jellyfin injoignable, délai dépassé). Le livre est alors masqué de l'index tant que
 * le fichier ne change pas (`bookIndex.ts`) : il reste sur le disque, un lot partagé le redemanderait.
 */
export class EpubDefectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EpubDefectError";
  }
}

const TAIL = 64 * 1024;
const MAX_ENTRY = 2 * 1024 * 1024;
const MAX_COVER = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
/**
 * Le plus grand répertoire central qu'on demande. Mesuré le 11/12/2026 sur les 6 515 EPUB de la
 * bibliothèque : 72 Kio au plus, 16 Kio au 99e centile. Sa taille et sa position viennent de la fin du
 * zip, donc du fichier : sans borne, un EPUB forgé de plusieurs gigaoctets annonçant un répertoire de
 * 4 Gio faisait tout télécharger et garder en mémoire au serveur — et une taille nulle donnait une
 * plage invalide (`bytes=X-(X-1)`), à laquelle Jellyfin répond par le fichier entier (audit de sécurité
 * du 10/12/2026, F68).
 */
const MAX_CENTRAL_DIRECTORY = 4 * 1024 * 1024;

/**
 * Les octets `[start, end]` du fichier, ou ses `-start` derniers (`start < 0`).
 *
 * Le serveur peut répondre en entier (200) : on s'en accommode — mais sans garder le fichier. La réponse
 * est lue au fil de l'eau et seule la fenêtre demandée est gardée ; une fois passée, la lecture s'arrête.
 * On gardait toute la réponse (`arrayBuffer()`), si bien qu'une plage refusée, ou démesurée, coûtait au
 * serveur la taille du livre en mémoire, quelle qu'elle soit (F68). Une réponse partielle (206) plus
 * longue que demandée n'en fait pas garder davantage.
 */
async function range(id: string, start: number, end?: number): Promise<{ bytes: Buffer; offset: number; size: number }> {
  if (start >= 0 && (end === undefined || end < start)) throw new Error(`plage invalide ${start}-${end ?? ""}`);
  const header = start < 0 ? `bytes=${start}` : `bytes=${start}-${end}`;
  const res = await passJellyfinFetch(`${config.jellyfin.url}/Items/${jellyfinIdSegment(id)}/Download`, {
    headers: { ...jellyfinAuthHeaders(config.jellyfin.apiKey), Range: header },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Jellyfin a répondu ${res.status}`);
  }
  const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(res.headers.get("content-range") ?? "");
  const partial = res.status === 206 && m !== null;
  // Où commence le corps dans le fichier : là où le serveur le dit, ou au début pour une réponse entière.
  const bodyAt = partial ? Number(m[1]) : 0;
  const read = await keepWindow(res, bodyAt, start < 0 ? null : start, start < 0 ? -start : end! - start + 1);
  return { bytes: read.bytes, offset: read.offset, size: partial ? Number(m[3]) : bodyAt + read.seen };
}

/**
 * Lit le corps d'une réponse en ne gardant que `length` octets : à partir de la position absolue
 * `from`, ou les derniers (`from === null`). `seen` : ce qui a été lu du corps.
 */
async function keepWindow(res: Response, bodyAt: number, from: number | null, length: number): Promise<{ bytes: Buffer; offset: number; seen: number }> {
  const reader = res.body?.getReader();
  const chunks: Buffer[] = [];
  let kept = 0;
  let seen = 0;
  let first = -1;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const at = bodyAt + seen;
      seen += value.length;
      if (from === null) {
        chunks.push(Buffer.from(value));
        kept += value.length;
        // Les morceaux qui ne peuvent plus être dans les `length` derniers octets sont lâchés.
        while (chunks.length > 1 && kept - chunks[0].length >= length) kept -= chunks.shift()!.length;
        continue;
      }
      const lo = Math.max(from, at);
      const hi = Math.min(from + length, at + value.length);
      if (hi > lo) {
        if (first < 0) first = lo;
        chunks.push(Buffer.from(value.subarray(lo - at, hi - at)));
      }
      if (at + value.length >= from + length) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  }
  const all = Buffer.concat(chunks);
  if (from === null) {
    const bytes = all.length > length ? all.subarray(all.length - length) : all;
    return { bytes, offset: bodyAt + seen - bytes.length, seen };
  }
  return { bytes: all, offset: first < 0 ? Math.max(from, bodyAt) : first, seen };
}

/** Le répertoire central d'un zip, lu depuis sa fin. */
export function centralDirectory(tail: Buffer, tailOffset: number): { entries: ZipEntry[] } | { cdOffset: number; cdSize: number } {
  let eocd = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 22 - 65535); i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new EpubDefectError("zip sans fin de répertoire");
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (cdOffset < tailOffset) return { cdOffset, cdSize };
  return { entries: parseEntries(tail.subarray(cdOffset - tailOffset, cdOffset - tailOffset + cdSize)) };
}

export function parseEntries(cd: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const method = cd.readUInt16LE(p + 10);
    const compressedSize = cd.readUInt32LE(p + 20);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    entries.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function entriesOf(id: string): Promise<ZipEntry[]> {
  const tail = await range(id, -TAIL);
  const dir = centralDirectory(tail.bytes, tail.offset);
  if ("entries" in dir) return dir.entries;
  // Un échec ordinaire, pas un défaut (`EpubDefectError`) : un défaut masque le livre, et un ZIP64
  // (positions à 0xffffffff) que ce lecteur ne sait pas lire peut l'être par celui du livre.
  if (dir.cdSize === 0 || dir.cdSize > MAX_CENTRAL_DIRECTORY || dir.cdOffset + dir.cdSize > tail.size) {
    throw new Error(`répertoire central inutilisable (${dir.cdSize} octets à ${dir.cdOffset}, fichier de ${tail.size})`);
  }
  const cd = await range(id, dir.cdOffset, dir.cdOffset + dir.cdSize - 1);
  return parseEntries(cd.bytes.subarray(dir.cdOffset - cd.offset));
}

async function readEntry(id: string, entry: ZipEntry, max = MAX_ENTRY): Promise<Buffer> {
  if (entry.compressedSize > max) throw new Error("entrée trop grande");
  // L'en-tête local a sa propre longueur de nom et d'extra : on prend large, puis on se recale.
  const head = await range(id, entry.localOffset, entry.localOffset + 30 + 1024 + entry.compressedSize);
  const local = head.bytes.subarray(entry.localOffset - head.offset);
  if (local.readUInt32LE(0) !== 0x04034b50) throw new EpubDefectError("en-tête local illisible");
  const start = 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  const data = local.subarray(start, start + entry.compressedSize);
  const raw = entry.method === 0 ? data : entry.method === 8 ? inflateRawSync(data, { maxOutputLength: max * 4 }) : null;
  if (!raw) throw new Error(`compression ${entry.method} inconnue`);
  return raw;
}

/**
 * Le caractère d'une référence numérique. Hors d'Unicode (`&#99999999;`), `fromCodePoint` levait une
 * RangeError : le livre passait pour un échec passager, relu et noté au journal à chaque analyse, sans
 * jamais de métadonnées (audit de sécurité du 11/12/2026, N4). Un navigateur, en HTML, met U+FFFD à la
 * place — et de même pour `&#0;` et une moitié de paire (U+D800 à U+DFFF), que XML interdit aussi ;
 * une moitié seule serait de toute façon devenue U+FFFD à l'écriture en UTF-8.
 */
const characterReference = (digits: string) => {
  const code = Number(digits);
  return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\ufffd" : String.fromCodePoint(code);
};

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0*39;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => characterReference(n))
    .replace(/&amp;/g, "&")
    .trim();

/*
 * Tout ce qui suit lit l'OPF — un texte venu du livre, donc de n'importe qui — en une passe.
 *
 * Il était lu par des expressions comme `/<meta\b[^>]*>/gi` ou `/name\s*=\s*"([^"]*)"/i`, justes mais
 * quadratiques (audit de sécurité du 10/12/2026, F17) : sur un `<meta` répété sans `>` derrière, ou un
 * `name="` sans guillemet fermant, chaque position de départ parcourait le texte jusqu'au bout avant
 * d'échouer. Un OPF forgé de 8 Mio (quelques kilo-octets compressés) tenait la boucle d'événements du
 * serveur des heures — tout Laterna avec —, et recommençait à chaque redémarrage, le livre n'ayant
 * jamais été noté. Les fonctions ci-dessous trouvent exactement les mêmes correspondances, dans le même
 * ordre, avec des `indexOf` : un ouvrant sans fermant derrière lui arrête la recherche, puisqu'aucun
 * ouvrant plus loin n'en trouvera un — c'est ce que l'expression concluait, une position après l'autre.
 * `books-opf-lineaire.test.ts` les compare aux anciennes expressions, figées dans le test, sur les OPF
 * de la bibliothèque et des cas forgés.
 */

/**
 * La valeur entre guillemets qui suit `prefix` (une expression globale qui s'arrête juste avant le
 * guillemet) — la première dont le guillemet se referme, comme `prefix(?:"([^"]*)"|'([^']*)')`.
 * `nonEmpty` : comme `"([^"]+)"`, une valeur vide ne compte pas.
 */
function quotedAfter(text: string, prefix: RegExp, nonEmpty = false): string | undefined {
  // Plus aucun guillemet de ce type plus loin : inutile de le chercher encore depuis l'occurrence suivante.
  let noDouble = false;
  let noSingle = false;
  prefix.lastIndex = 0;
  for (let m = prefix.exec(text); m; m = prefix.exec(text)) {
    const at = m.index + m[0].length;
    const quote = text[at];
    if ((quote === '"' && !noDouble) || (quote === "'" && !noSingle)) {
      const end = text.indexOf(quote, at + 1);
      if (end < 0) {
        if (quote === '"') noDouble = true;
        else noSingle = true;
      } else if (!nonEmpty || end > at + 1) return text.slice(at + 1, end);
    }
    if (m[0].length === 0) prefix.lastIndex++;
  }
  return undefined;
}

// La valeur entre ses propres guillemets : une apostrophe dans une valeur entre guillemets doubles n'y met pas fin.
// `["']([^"']*)` coupait « Les ailes d'Alexanne » en « Ailes d » — 141 séries de la bibliothèque (29/10/2026).
const attr = (tag: string, name: string) => quotedAfter(tag, new RegExp(`\\b${name}\\s*=\\s*`, "gi"));

/** Une balise trouvée : `start`…`end` (exclu), ses attributs (après le nom, avant `>`), son texte. */
interface TagMatch {
  start: number;
  end: number;
  attrs: string;
  content: string;
}

/**
 * Les balises dont le nom répond à `head` (une expression collante, `y`, posée sur le `<`), dans
 * l'ordre — les correspondances exactes de :
 * - sans `close` : `head[^>]*>` ;
 * - `close: "<"` : `head[^>]*>([^<]*)<` ;
 * - `close` expression collante : `head([^>]*)>([^<]*)close` ;
 * `accept` filtrant sur les attributs (`head[^>]*COND[^>]*>…`), pour une condition qui, vraie sur une
 * fin des attributs, l'est sur le tout (une recherche sans ancre).
 *
 * Chaque balise ne dépend que du premier `>` après son nom et du premier `<` après lui : toutes celles
 * qui commencent avant ce `>` partagent les deux, donc le même sort. Si la première échoue, les
 * suivantes aussi — on reprend après le `>`. Si aucun `>` ou `<` ne suit, rien plus loin ne réussira.
 */
function* tags(text: string, head: RegExp, close?: RegExp | "<", accept?: (attrs: string) => boolean): Generator<TagMatch> {
  let from = 0;
  for (;;) {
    const start = text.indexOf("<", from);
    if (start < 0) return;
    head.lastIndex = start;
    const name = head.exec(text);
    if (!name) {
      from = start + 1;
      continue;
    }
    const attrsAt = start + name[0].length;
    const gt = text.indexOf(">", attrsAt);
    if (gt < 0) return;
    const attrs = text.slice(attrsAt, gt);
    if (close === undefined) {
      yield { start, end: gt + 1, attrs, content: "" };
      from = gt + 1;
      continue;
    }
    const lt = text.indexOf("<", gt + 1);
    if (lt < 0) return;
    let end = -1;
    if (close === "<") end = lt + 1;
    else {
      close.lastIndex = lt;
      const closing = close.exec(text);
      if (closing) end = lt + closing[0].length;
    }
    if (end >= 0 && (!accept || accept(attrs))) {
      yield { start, end, attrs, content: text.slice(gt + 1, lt) };
      from = end;
    } else from = gt + 1;
  }
}

function firstTag(text: string, head: RegExp, close?: RegExp | "<", accept?: (attrs: string) => boolean): TagMatch | null {
  for (const tag of tags(text, head, close, accept)) return tag;
  return null;
}

/** `first[^>]*second` dans des attributs : une occurrence de `second` après la fin de la première de `first`. */
function inOrder(attrs: string, first: RegExp, second: RegExp): boolean {
  first.lastIndex = 0;
  const a = first.exec(attrs);
  if (!a) return false;
  second.lastIndex = a.index + a[0].length;
  return second.test(attrs);
}

const META = /<(?:[\w-]+:)?meta\b/iy;
const META_END = /<\/(?:[\w-]+:)?meta>/iy;
const ITEM = /<(?:[\w-]+:)?item\b/iy;
const SUBJECT = /<(?:dc:)?subject\b/iy;
const SUBJECT_END = /<\/(?:dc:)?subject>/iy;
const CREATOR = /<(?:dc:)?creator\b/iy;
const CREATOR_END = /<\/(?:dc:)?creator>/iy;
const LANGUAGE = /<(?:dc:)?language\b/iy;
const LANGUAGE_END = /<\/(?:dc:)?language>/iy;
const COLLECTION = /property\s*=\s*["']belongs-to-collection["']/i;

/** Un chemin du zip, relatif au dossier de l'OPF, ramené à sa forme absolue (`OEBPS/images/cover.jpg`). */
function resolvePath(base: string, href: string): string {
  const parts = (base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "").split("/").filter(Boolean);
  for (const seg of decodeURIComponent(href.split("#")[0]).split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/**
 * La série, son rang, les sujets, les auteurs et la couverture d'un OPF — Calibre (EPUB 2) ou
 * `belongs-to-collection` (EPUB 3), balises préfixées (`opf:meta`) ou non. `opfPath` résout l'adresse
 * de la couverture.
 */
export function parseOpf(opf: string, opfPath = ""): EpubMeta {
  const metas = [...tags(opf, META)].map((tag) => opf.slice(tag.start, tag.end));
  const metaContent = (name: string) => {
    for (const tag of metas) if (attr(tag, "name")?.toLowerCase() === name) return decodeXml(attr(tag, "content") ?? "");
    return null;
  };
  let series = metaContent("calibre:series") || null;
  let index = Number.parseFloat(metaContent("calibre:series_index") ?? "");
  if (!series) {
    // EPUB 3 : <meta property="belongs-to-collection" id="c1">Série</meta>, puis
    // <meta refines="#c1" property="group-position">3</meta>.
    const coll = firstTag(opf, META, META_END, (attrs) => COLLECTION.test(attrs));
    if (coll) {
      series = decodeXml(coll.content) || null;
      const id = attr(opf.slice(coll.start, coll.end), "id")?.replace(/[^\w-]/g, "");
      if (id) {
        const refines = new RegExp(`refines\\s*=\\s*["']#${id}["']`, "gi");
        const position = /property\s*=\s*["']group-position["']/gi;
        const pos =
          firstTag(opf, META, "<", (attrs) => inOrder(attrs, refines, position)) ??
          firstTag(opf, META, "<", (attrs) => inOrder(attrs, position, refines));
        if (pos) index = Number.parseFloat(pos.content);
      }
    }
  }
  const subjects = [...tags(opf, SUBJECT, SUBJECT_END)].map((m) => decodeXml(m.content)).filter(Boolean);
  // Les auteurs : `dc:creator` dont le rôle est « aut », ou sans rôle déclaré (le cas le plus courant).
  const creators = [...tags(opf, CREATOR, CREATOR_END)]
    .filter((m) => {
      const role = attr(m.attrs, "opf:role") ?? attr(m.attrs, "role");
      return !role || role.toLowerCase() === "aut";
    })
    .map((m) => decodeXml(m.content))
    .filter(Boolean);
  // La couverture : `meta name="cover"` (EPUB 2) qui nomme un élément du manifeste, sinon l'élément
  // marqué `properties="cover-image"` (EPUB 3).
  const items = [...tags(opf, ITEM)].map((tag) => opf.slice(tag.start, tag.end));
  const coverId = metaContent("cover");
  const coverItem =
    (coverId ? items.find((tag) => attr(tag, "id") === coverId && /^image\//i.test(attr(tag, "media-type") ?? "image/")) : undefined) ??
    items.find((tag) => /\bcover-image\b/i.test(attr(tag, "properties") ?? ""));
  const href = coverItem ? attr(coverItem, "href") : undefined;
  const language = primaryLanguage(decodeXml(firstTag(opf, LANGUAGE, LANGUAGE_END)?.content ?? ""));
  return {
    ...(language ? { language } : {}),
    series,
    seriesIndex: series && Number.isFinite(index) ? index : null,
    subjects,
    creators: [...new Set(creators)].slice(0, 8),
    coverPath: href ? resolvePath(opfPath, href) : null,
  };
}

/** L'OPF d'un EPUB de Jellyfin, par plages. */
export async function readEpubMeta(id: string): Promise<EpubMeta> {
  const entries = await entriesOf(id);
  const container = entries.find((e) => e.name === "META-INF/container.xml");
  const opfPath = container ? quotedAfter((await readEntry(id, container)).toString("utf8"), /full-path\s*=\s*/gi, true) : undefined;
  const opf = entries.find((e) => e.name === opfPath) ?? entries.find((e) => e.name.toLowerCase().endsWith(".opf"));
  if (!opf) throw new EpubDefectError("pas d'OPF");
  return parseOpf((await readEntry(id, opf)).toString("utf8"), opf.name);
}

/** Les octets de la couverture déclarée dans l'EPUB, par plages ; `null` si le zip ne l'a pas. */
export async function readEpubCover(id: string, coverPath: string): Promise<Buffer | null> {
  const entries = await entriesOf(id);
  const entry = entries.find((e) => e.name === coverPath) ?? entries.find((e) => e.name.toLowerCase() === coverPath.toLowerCase());
  return entry ? readEntry(id, entry, MAX_COVER) : null;
}

// ─── Le cache et la file ────────────────────────────────────────────────────────────────────────

interface Row {
  item_id: string;
  etag: string;
  series: string | null;
  series_index: number | null;
  subjects: string;
  creators: string | null;
  cover_path: string | null;
  language: string | null;
  failed: number;
  checked_at: number;
}

/**
 * `failed` en base : 0 lu, 1 échec passager (relu au bout d'un jour), 2 fichier illisible
 * (`EpubDefectError` : masqué, relu au bout d'une semaine ou dès que le fichier change).
 */
export type KnownMeta = Map<string, { etag: string; meta: EpubMeta | null; failed: boolean; defect: boolean; checkedAt: number }>;

/** Ce qui est connu, par livre (identifiant en minuscules) — une seule requête pour toute la bibliothèque. */
export function knownMeta(): KnownMeta {
  const rows = getDb().prepare("SELECT item_id, etag, series, series_index, subjects, creators, cover_path, language, failed, checked_at FROM book_meta").all() as Row[];
  return new Map(
    rows.map((r) => [
      r.item_id,
      {
        etag: r.etag,
        failed: r.failed !== 0,
        defect: r.failed === 2,
        checkedAt: r.checked_at,
        meta: r.failed !== 0 ? null : metaOfRow(r),
      },
    ])
  );
}

/** Ce qui est connu d'un seul livre — la route de couverture. */
export function metaOf(id: string): { etag: string; meta: EpubMeta | null; defect: boolean } | null {
  const r = getDb().prepare("SELECT item_id, etag, series, series_index, subjects, creators, cover_path, language, failed, checked_at FROM book_meta WHERE item_id = ?").get(id) as Row | undefined;
  if (!r) return null;
  return { etag: r.etag, meta: r.failed !== 0 ? null : metaOfRow(r), defect: r.failed === 2 };
}

function metaOfRow(r: Row): EpubMeta {
  return {
    series: r.series,
    seriesIndex: r.series_index,
    subjects: safeList(r.subjects),
    creators: safeList(r.creators ?? "[]"),
    coverPath: r.cover_path,
    ...(r.language ? { language: r.language } : {}),
  };
}

function safeList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 30) : [];
  } catch {
    return [];
  }
}

type Pending = { id: string; etag: string; meta: EpubMeta | null; defect?: boolean; at: number };

/** Les écritures en attente, écrites par lots : une transaction courte toutes les 25 lectures ou 300 ms. */
function flush(rows: Pending[]): void {
  if (rows.length === 0) return;
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO book_meta (item_id, etag, series, series_index, subjects, creators, cover_path, language, failed, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET etag = excluded.etag, series = excluded.series, series_index = excluded.series_index,
       subjects = excluded.subjects, creators = excluded.creators, cover_path = excluded.cover_path, language = excluded.language,
       failed = excluded.failed, checked_at = excluded.checked_at`
  );
  db.transaction(() => {
    for (const r of rows) {
      stmt.run(r.id, r.etag, r.meta?.series ?? null, r.meta?.seriesIndex ?? null, JSON.stringify(r.meta?.subjects ?? []), JSON.stringify(r.meta?.creators ?? []), r.meta?.coverPath ?? null, r.meta?.language ?? null, r.meta ? 0 : r.defect ? 2 : 1, r.at);
    }
  })();
}

/** Un échec (fichier illisible, Jellyfin absent) est retenté au bout d'un jour, pas à chaque grille. */
const RETRY_FAILED_MS = 24 * 3600_000;
/** Un fichier illisible n'est relu que s'il change (son empreinte) — ou au bout d'une semaine, au cas où. */
const RETRY_DEFECT_MS = 7 * 24 * 3600_000;
const CONCURRENCY = 2;
const BATCH = 25;
const BATCH_MS = 300;
/**
 * Pendant un film, la file ralentit sans s'arrêter : un livre à la fois, au plus un par seconde. Elle
 * s'arrêtait tout à fait — en production, seize livres sur 6 403 en une heure, trois films jouant
 * presque sans cesse ; un livre lu coûte trois petites requêtes à Jellyfin, rien qu'un film ne remarque.
 */
export const PLAYING_GAP_MS = 1000;

// Sur `globalThis` : les routes sont des points d'entrée distincts (CLAUDE.md, « server-cache ») — une
// file par copie du module lirait deux fois le même livre.
const QUEUE_KEY = Symbol.for("laterna.books.metaQueue");
interface Queue {
  waiting: Map<string, string>;
  running: number;
  done: Pending[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  /** Le départ de la dernière lecture : pendant un film, la suivante attend `PLAYING_GAP_MS`. */
  lastStart: number;
  /** Une relance déjà programmée (pendant un film). */
  wake: ReturnType<typeof setTimeout> | null;
  /** Augmente à chaque lot écrit : l'index des livres sait ainsi qu'il a de quoi se refaire. */
  version: number;
  /** Pour les tests : lire autrement qu'à travers Jellyfin. */
  reader: (id: string) => Promise<EpubMeta>;
  /** Pour les tests : savoir si un film joue. */
  playing: () => boolean;
}
function queue(): Queue {
  const g = globalThis as unknown as Record<symbol, Queue | undefined>;
  return (g[QUEUE_KEY] ??= { waiting: new Map(), running: 0, done: [], flushTimer: null, lastStart: 0, wake: null, version: 0, reader: readEpubMeta, playing: () => anyPlaybackBeat() });
}

/** Les livres dont l'OPF reste à lire (jamais lu, fichier changé, échec ancien). */
export function staleMeta(items: readonly { id: string; etag: string | null }[], known: KnownMeta, now = Date.now()): { id: string; etag: string }[] {
  return items
    .filter((i) => i.etag)
    .filter((i) => {
      const k = known.get(i.id);
      if (!k || k.etag !== i.etag) return true;
      return k.failed && now - k.checkedAt > (k.defect ? RETRY_DEFECT_MS : RETRY_FAILED_MS);
    }) as { id: string; etag: string }[];
}

/** Met ces livres dans la file d'arrière-plan. Ne bloque jamais, ne lève jamais. */
export function scheduleMetaReads(items: readonly { id: string; etag: string }[]): void {
  const q = queue();
  for (const i of items) if (!q.waiting.has(i.id)) q.waiting.set(i.id, i.etag);
  pump();
}

function flushSoon(force = false): void {
  const q = queue();
  if (force || q.done.length >= BATCH) {
    if (q.flushTimer) clearTimeout(q.flushTimer);
    q.flushTimer = null;
    const rows = q.done.splice(0);
    try {
      flush(rows);
      if (rows.length > 0) q.version += 1;
    } catch (error) {
      logError("books/meta", error, { where: "écriture du cache", rows: rows.length });
    }
    return;
  }
  q.flushTimer ??= setTimeout(() => {
    q.flushTimer = null;
    flushSoon(true);
  }, BATCH_MS);
}

function pump(): void {
  const q = queue();
  if (q.waiting.size === 0) return;
  const playing = q.playing();
  const limit = playing ? 1 : CONCURRENCY;
  while (q.running < limit && q.waiting.size > 0) {
    if (playing) {
      const wait = q.lastStart + PLAYING_GAP_MS - Date.now();
      if (wait > 0) {
        q.wake ??= setTimeout(() => {
          q.wake = null;
          pump();
        }, wait);
        return;
      }
    }
    const [id, etag] = q.waiting.entries().next().value as [string, string];
    q.waiting.delete(id);
    q.running += 1;
    q.lastStart = Date.now();
    void q
      .reader(id)
      .then((meta) => {
        q.done.push({ id, etag, meta, at: Date.now() });
      })
      .catch((error: unknown) => {
        const defect = error instanceof EpubDefectError;
        // Un livre déjà connu illisible ne se note plus (05/11/2026) : Jellyfin repasse ces fichiers
        // abîmés à chaque analyse, leur empreinte change, ils sont relus — et les six mêmes livres
        // écrivaient la même erreur deux fois par jour, 107 lignes en une semaine. La première fois
        // reste au journal ; un échec passager (Jellyfin absent) s'écrit toujours.
        const knownDefect = defect && metaOf(id)?.defect === true;
        q.done.push({ id, etag, meta: null, defect, at: Date.now() });
        if (!knownDefect) logError("books/meta", error, { itemId: id });
      })
      .finally(() => {
        q.running -= 1;
        flushSoon(q.waiting.size === 0 && q.running === 0);
        // La main rendue à la boucle entre deux livres : une requête qui attend passe avant le suivant.
        setImmediate(pump);
      });
  }
}

/**
 * L'OPF d'un livre lu hors de la file (la couverture d'une carte demandée avant son tour) : il quitte la
 * file et rejoint le prochain lot écrit.
 */
export function recordMeta(id: string, etag: string, meta: EpubMeta | null, defect = false): void {
  const q = queue();
  q.waiting.delete(id);
  q.done.push({ id, etag, meta, defect, at: Date.now() });
  flushSoon();
}

/** Le numéro du dernier lot écrit (voir `Queue.version`). */
export function metaVersion(): number {
  return queue().version;
}

/** Combien de livres attendent ou sont en cours de lecture — pour les mesures. */
export function metaBacklog(): number {
  const q = queue();
  return q.waiting.size + q.running;
}

export const __testing = { queue, pump, flushSoon };
