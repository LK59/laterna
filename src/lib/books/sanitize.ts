/**
 * Le contenu d'un EPUB, nettoyé avant d'être montré (DECISIONS.md §127).
 *
 * Un livre est du XHTML venu d'ailleurs : n'importe qui peut y glisser un `<script>`, un `onload=`,
 * un lien `javascript:`, une image ou une feuille de style chargées depuis un serveur tiers (qui
 * apprendrait ainsi qui lit quoi, et quand). Trois barrières indépendantes l'arrêtent, et celle-ci
 * est la première :
 *
 * 1. ici, chaque document et chaque feuille de style du livre est réécrit avant d'exister comme page —
 *    plus de script, plus d'attribut `on…`, plus d'adresse qui sorte du livre ;
 * 2. le cadre qui l'affiche n'a pas `allow-scripts` (correctif local de foliate-js, README.md) ;
 * 3. la page `/livres` porte sa propre politique de sécurité (`next.config.js`), dont héritent les
 *    documents `blob:` du livre : ni script venu d'un `blob:`, ni image ou police hors de l'application.
 *
 * Une seule des trois suffirait le plus souvent ; elles sont là ensemble parce que chacune a ses
 * trous connus (un navigateur qui n'hérite pas la politique, un attribut oublié ici).
 *
 * Ce qui reste permis : les adresses que foliate-js a déjà converties vers les ressources du livre
 * (`blob:` de la même origine), les ancres internes (`#…`), les chemins relatifs qu'il n'a pas su
 * résoudre (relatifs à un `blob:`, ils ne mènent nulle part), et les images `data:`.
 */

/** Les éléments retirés avec tout leur contenu. */
const REMOVED_ELEMENTS = [
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "portal",
  "handler",
  "listener",
  "meta[http-equiv]",
];

/** Les attributs qui désignent une ressource ou une destination. */
const URL_ATTRIBUTES = new Set([
  "href",
  "xlink:href",
  "src",
  "srcset",
  "poster",
  "data",
  "action",
  "formaction",
  "background",
  "lowsrc",
  "dynsrc",
  "ping",
  "manifest",
  "codebase",
  "archive",
  "longdesc",
  "usemap",
  "srcdoc",
]);

/** Une valeur d'attribut qui exécuterait du code, une fois débarrassée des blancs et caractères de contrôle. */
function isScriptUrl(value: string): boolean {
  // Les navigateurs ignorent ces caractères dans un schéma : « java\tscript: » s'exécute.
  const compact = value.replace(/[\u0000- \u007f-\u009f]+/g, "").toLowerCase();
  return compact.startsWith("javascript:") || compact.startsWith("vbscript:") || compact.startsWith("livescript:") || compact.startsWith("data:text/html") || compact.startsWith("data:application/xhtml") || compact.startsWith("data:image/svg");
}

/**
 * L'adresse reste-t-elle dans le livre ? `blob:` de cette origine (ce que foliate-js a fabriqué),
 * une ancre, un chemin relatif ; et une image `data:` (une image incrustée ne charge rien).
 */
export function staysInBook(raw: string, origin: string | null): boolean {
  const value = raw.trim();
  if (value === "" || value.startsWith("#")) return true;
  if (isScriptUrl(value)) return false;
  // Protocole implicite : `//hôte/…` sort du livre comme `https://hôte/…`.
  if (value.startsWith("//") || value.startsWith("\\\\")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  if (!scheme) return true;
  if (scheme === "blob") return origin === null || value.slice(5).startsWith(origin + "/");
  if (scheme === "data") return /^data:(image\/(png|jpe?g|gif|webp|avif|bmp)|font\/|application\/(font|x-font))/i.test(value);
  return false;
}

/** Une liste `srcset` dont chaque adresse reste dans le livre. */
function srcsetStaysInBook(value: string, origin: string | null): boolean {
  return value
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0] ?? "")
    .every((url) => staysInBook(url, origin));
}

/** `\s` des expressions JavaScript, pris caractère par caractère (unités UTF-16, comme sans drapeau `u`). */
const CSS_BLANK = /\s/;
const QUOTE_DOUBLE = 0x22;
const QUOTE_SINGLE = 0x27;
const PAREN_CLOSE = 0x29;
const isUrlDelimiter = (c: number) => c === QUOTE_DOUBLE || c === QUOTE_SINGLE || c === PAREN_CLOSE;

/**
 * Chaque `url(…)` qui sort du livre devient `none`, en une passe.
 *
 * C'était `/url\(\s*(["']?)([^"')]*)\1\s*\)/gi` : juste, mais chaque `url(` sans `)` derrière relisait
 * tout le reste de la feuille, et des blancs autour multipliaient encore les retours en arrière (audit
 * de sécurité du 11/12/2026, N3) — 100 Ko de `url(` répété tenaient la boucle 9,8 s, 100 Ko de blancs
 * après un seul `url(` plus de trois minutes. Une feuille vient du livre, donc de n'importe qui.
 *
 * Ce que l'expression acceptait, réécrit à la main et prouvé identique (`books-css-lineaire.test.ts`,
 * 5 553 feuilles réelles et un tirage aléatoire) : après `url(` et ses blancs,
 * - un guillemet ouvre l'adresse, qui court jusqu'au premier `"`, `'` ou `)` ; ce doit être le même
 *   guillemet, suivi de blancs puis de `)` ;
 * - sinon l'adresse court jusqu'au premier `"`, `'` ou `)`, et ce doit être `)` (ses blancs de fin
 *   restent dans l'adresse, comme avant — `staysInBook` les retire).
 * Aucun autre découpage n'aboutissait : l'adresse ne peut contenir aucun des trois délimiteurs.
 *
 * Le premier délimiteur à partir d'une position est gardé : les essais avancent toujours, et tant
 * qu'on reste avant ce délimiteur la réponse ne change pas — ainsi rien n'est relu.
 */
function cssUrls(css: string, origin: string | null): string {
  const length = css.length;
  let delimFrom = 0;
  let delimAt = -1;
  const nextDelimiter = (from: number): number => {
    if (from < delimFrom || from > delimAt) {
      delimFrom = from;
      delimAt = from;
      while (delimAt < length && !isUrlDelimiter(css.charCodeAt(delimAt))) delimAt++;
    }
    return delimAt;
  };
  const skipBlanks = (from: number): number => {
    let at = from;
    while (at < length && CSS_BLANK.test(css[at] ?? "")) at++;
    return at;
  };
  const opener = /url\(/gi;
  let out = "";
  let copied = 0;
  for (let found = opener.exec(css); found; found = opener.exec(css)) {
    const start = found.index;
    const first = skipBlanks(start + 4);
    const quote = css.charCodeAt(first);
    let url: string | null = null;
    let end = -1;
    if (quote === QUOTE_DOUBLE || quote === QUOTE_SINGLE) {
      const close = nextDelimiter(first + 1);
      if (close < length && css.charCodeAt(close) === quote) {
        const paren = skipBlanks(close + 1);
        if (css.charCodeAt(paren) === PAREN_CLOSE) {
          url = css.slice(first + 1, close);
          end = paren + 1;
        }
      }
    } else {
      const close = nextDelimiter(first);
      if (close < length && css.charCodeAt(close) === PAREN_CLOSE) {
        url = css.slice(first, close);
        end = close + 1;
      }
    }
    // Sans correspondance, la recherche reprend après ce `url(` — il ne peut pas en recommencer un
    // autre avant sa fin, comme l'expression qui réessayait caractère par caractère.
    if (url === null) continue;
    out += css.slice(copied, start) + (staysInBook(url, origin) ? css.slice(start, end) : "none");
    copied = end;
    opener.lastIndex = end;
  }
  return copied === 0 ? css : out + css.slice(copied);
}

/**
 * Une feuille de style sans rien qui sorte du livre : `@import` et `url(…)` vers ailleurs, et les
 * vieilles portes vers du code (`expression()`, `-moz-binding`, `behavior`).
 */
export function sanitizeCss(css: string, origin: string | null = currentOrigin()): string {
  const withoutImports = css
    // `@import` : la règle entière part si sa cible sort du livre. Linéaire telle quelle (mesuré le
    // 11/12/2026 sur 100 Ko d'`@import` sans `;`, de guillemets ouverts, de blancs : 0 à 4 ms) — tout
    // ce qui suit `\s+` est facultatif, l'expression ne revient donc jamais en arrière au-delà d'une règle.
    .replace(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]*)\1\s*\)?[^;]*;?/gi, (rule, _q: string, url: string) => (staysInBook(url, origin) ? rule : ""));
  return (
    cssUrls(withoutImports, origin)
      .replace(/expression\s*\(/gi, "invalid(")
      .replace(/-moz-binding\s*:/gi, "-invalid-binding:")
      .replace(/(^|[;{\s])behavior\s*:/gi, "$1-invalid-behavior:")
  );
}

function currentOrigin(): string | null {
  try {
    return typeof location === "undefined" ? null : location.origin;
  } catch {
    return null;
  }
}

/** Nettoie un document déjà analysé, sur place. */
export function sanitizeDocument(doc: Document, origin: string | null = currentOrigin()): void {
  for (const selector of REMOVED_ELEMENTS) {
    for (const el of Array.from(doc.querySelectorAll(selector))) el.remove();
  }
  // Une animation SVG qui réécrit un lien (`<set attributeName="href" to="javascript:…">`).
  for (const el of Array.from(doc.querySelectorAll("set, animate, animateTransform, animateMotion"))) {
    if (/href|on/i.test(el.getAttribute("attributeName") ?? "") || isScriptUrl(el.getAttribute("to") ?? "") || isScriptUrl(el.getAttribute("values") ?? "")) el.remove();
  }
  // Les liens d'en-tête autres que les feuilles de style : préchargements et connexions anticipées
  // sortiraient du livre sans qu'aucune adresse ne s'affiche.
  for (const link of Array.from(doc.querySelectorAll("link"))) {
    if (!/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute("rel") ?? "")) link.remove();
  }
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    if (style.textContent) style.textContent = sanitizeCss(style.textContent, origin);
  }
  for (const el of Array.from(doc.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on")) {
        el.removeAttributeNode(attr);
        continue;
      }
      if (name === "style") {
        const clean = sanitizeCss(value, origin);
        if (clean !== value) el.setAttribute(attr.name, clean);
        continue;
      }
      if (isScriptUrl(value)) {
        el.removeAttributeNode(attr);
        continue;
      }
      const local = name.includes(":") ? name : attr.localName.toLowerCase();
      if (URL_ATTRIBUTES.has(name) || URL_ATTRIBUTES.has(local)) {
        const ok = local === "srcset" ? srcsetStaysInBook(value, origin) : local === "srcdoc" ? false : staysInBook(value, origin);
        if (!ok) el.removeAttributeNode(attr);
      }
    }
  }
}

/**
 * Le type d'un média réduit à son essence : minuscules, sans paramètre (`; charset=…`), sans blancs.
 *
 * Le manifeste de l'EPUB donne le type tel que l'auteur l'a écrit, et foliate-js le reprend tel quel.
 * On ne nettoyait que les quatre chaînes exactes (`text/html`, `application/xhtml+xml`, `image/svg+xml`,
 * `text/css`) : un chapitre déclaré `text/html; charset=utf-8` ou `TEXT/HTML`, une illustration
 * `image/svg+xml;charset=utf-8`, passaient sans être réécrits — et le navigateur, qui lit le type d'un
 * `blob:` sans tenir compte de la casse ni des paramètres, les affichait quand même comme une page
 * (audit de sécurité du 10/12/2026, F80). Restaient le cadre sans `allow-scripts` et la politique de
 * la page : deux barrières sur trois.
 *
 * Un type absent est une chaîne vide : foliate-js lit le manifeste par `getAttribute("media-type")`,
 * qui rend `null` quand l'attribut manque (25 ressources de la bibliothèque). `type.split` levait
 * alors dans les deux écouteurs — la ressource repartait brute, sous un `blob:` de type « null », et
 * chaque ouverture du livre écrivait une erreur `scope: "client"` (revue adverse R4 du 11/12/2026).
 */
export function mediaTypeEssence(type: string | null | undefined): string {
  return String(type ?? "").split(";")[0].trim().toLowerCase();
}

/** Le type d'une ressource tel que foliate-js le donne : une chaîne, ou rien quand le manifeste n'en a pas. */
type DeclaredType = string | null | undefined;

type ResourceKind = "css" | "html" | "xhtml" | "svg" | "xml" | "inert" | "unknown";

/**
 * Ce que le navigateur ferait d'une ressource de ce type, ouverte comme document ou chargée par une page :
 * du balisage ou du style (réécrits), des octets inertes (images, polices, son, texte brut), ou rien de
 * connu. Mesuré le 11/12/2026 sur les 6 456 manifestes de la bibliothèque : tous les types y sont dans
 * l'une des deux premières familles, sauf 25 ressources sans type, une animation Flash et un `.epub` —
 * aucune dans l'ordre de lecture.
 */
function kindOf(type: DeclaredType): ResourceKind {
  const essence = mediaTypeEssence(type);
  if (essence === "text/css") return "css";
  if (essence === "text/html") return "html";
  if (essence === "application/xhtml+xml") return "xhtml";
  if (essence === "image/svg+xml") return "svg";
  if (essence === "text/xml" || essence === "application/xml" || essence.endsWith("+xml")) return "xml";
  if (/^(image|font|audio|video)\//.test(essence)) return "inert";
  if (/^application\/(x-)?(font|truetype)|^application\/x-truetype-font$|^application\/vnd[.-]ms-(opentype|fontobject)$/.test(essence)) return "inert";
  if (essence === "application/octet-stream" || essence === "text/plain") return "inert";
  return "unknown";
}

/** Le type avec lequel chaque famille de balisage est relue. */
const PARSE_AS: Partial<Record<ResourceKind, DOMParserSupportedType>> = {
  html: "text/html",
  xhtml: "application/xhtml+xml",
  svg: "image/svg+xml",
  xml: "application/xml",
};

/**
 * Le texte d'une ressource du livre, nettoyé selon son type ; tout autre type est rendu tel quel
 * (les images et les polices sont des octets, elles n'exécutent rien).
 *
 * Un XHTML mal formé est relu en HTML, comme foliate-js le fait lui-même — sinon le navigateur
 * l'afficherait comme une page d'erreur de syntaxe au lieu du chapitre.
 */
export function sanitizeResource(text: string, type: string, origin: string | null = currentOrigin()): string {
  const kind = kindOf(type);
  if (kind === "css") return sanitizeCss(text, origin);
  const parseAs = PARSE_AS[kind];
  if (!parseAs) return text;
  const parser = new DOMParser();
  let doc = parser.parseFromString(text, parseAs);
  if (parseAs !== "text/html" && doc.querySelector("parsererror")) doc = parser.parseFromString(text, "text/html");
  sanitizeDocument(doc, origin);
  return new XMLSerializer().serializeToString(doc);
}

/** Les types que `sanitizeResource` réécrit. */
export function isSanitizedType(type: DeclaredType): boolean {
  const kind = kindOf(type);
  return kind !== "inert" && kind !== "unknown";
}

/** Le jeu de caractères déclaré dans un type (`; charset=…`), s'il y en a un que le navigateur connaît. */
function declaredDecoder(type: string): TextDecoder {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
}

/**
 * La première barrière, branchée sur l'évènement `data` de foliate-js : ce que devient chaque ressource
 * du livre avant d'exister comme `blob:`.
 *
 * - Balisage et style, quel que soit l'habit de leur type : réécrits. foliate-js ne remplace lui-même
 *   que les quatre types exacts et donne alors un texte ; pour tout autre il donne les octets (`Blob`),
 *   qu'on décode avec le jeu de caractères déclaré, puis qu'on rend en UTF-8 sous le type essentiel.
 * - Octets inertes : intacts.
 * - Type inconnu ou absent : les octets restent, mais sous `application/octet-stream`. Un `blob:` sans
 *   type est flairé par le navigateur, qui peut y reconnaître une page — un tel type ne sera jamais
 *   affiché comme document ; une image ou une police ainsi nommée se charge toujours.
 * - Une valeur qui n'est ni texte ni octets (jamais vue) : rien, plutôt qu'un contenu non nettoyé.
 */
export function sanitizeDataDetail(detail: { type: DeclaredType; data: unknown }, origin: string | null = currentOrigin()): void {
  const kind = kindOf(detail.type);
  if (kind === "inert") return;
  if (kind === "unknown") {
    detail.type = "application/octet-stream";
    return;
  }
  // Balisage ou style : le type est forcément une chaîne non vide ici.
  const type = String(detail.type);
  detail.data = Promise.resolve(detail.data).then(async (value) => {
    if (typeof value === "string") return sanitizeResource(value, type, origin);
    if (value instanceof Blob) {
      const text = sanitizeResource(declaredDecoder(type).decode(await value.arrayBuffer()), type, origin);
      // foliate-js lit le type après les données (`createURL`) : celui des octets réécrits en UTF-8.
      detail.type = `${mediaTypeEssence(type)}; charset=utf-8`;
      return text;
    }
    return "";
  });
}

/** La garde de l'évènement `load` : aucun script, quel que soit l'habit de son type. */
export function refuseScriptLoad(detail: { type: DeclaredType; isScript: boolean; allow: boolean | Promise<boolean> }): void {
  if (detail.isScript || /\/(x-)?(javascript|ecmascript)$/.test(mediaTypeEssence(detail.type))) detail.allow = false;
}
