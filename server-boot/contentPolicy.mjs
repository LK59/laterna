// Les politiques de sécurité du contenu (CSP) des pages : une seule écriture, lue par `next.config.js` (celles qui
// bloquent, posées sur chaque réponse) et par `src/proxy.ts` (celle qu'on observe, un jeton par page).
import { createHash } from "node:crypto";

/**
 * Le kit d'émission Chromecast, au chemin près et non tout www.gstatic.com (11/10/2026) : l'hôte sert
 * bien d'autres scripts de Google, qu'aucune page d'ici n'a à charger. Relevé par curl sur le kit
 * lui-même : `cv/js/sender/v1/cast_sender.js` (ce que charge `src/lib/chromecast/framework.ts`)
 * charge `cast/sdk/libs/sender/1.0/cast_framework.js`, et sur Chrome Android
 * `eureka/clank/cast_sender.js`. Le reste passe par l'extension intégrée de Chrome
 * (`chrome-extension://…`), que la CSP d'une page ne bloque pas. Un chemin finissant par « / » est un
 * préfixe en CSP.
 */
const CAST_KIT_SOURCES = [
  "https://www.gstatic.com/cv/js/sender/",
  "https://www.gstatic.com/cast/sdk/libs/sender/",
  "https://www.gstatic.com/eureka/clank/",
].join(" ");

/** La politique de toute page, sauf celles des livres. */
export const GENERAL_POLICY = [
  "default-src 'self'",
  // `'unsafe-inline'`, et donc PAS de hash — décision prise, pas un oubli. Next
  // émet 7 scripts inline sans nonce par page (la charge utile RSC,
  // `self.__next_f.push`, mesurés sur /login) ; les autoriser demanderait un nonce
  // par requête posé dans proxy.ts et relayé dans layout.tsx. Attention au piège
  // qui va avec : un hash ou un nonce présent fait *ignorer* `'unsafe-inline'` par
  // les navigateurs CSP3. On ne peut donc pas garder le hash du script d'accent
  // (layout.tsx:84) « au cas où » — sa seule présence casserait les 7 autres.
  //
  // `'wasm-unsafe-eval'` et non `'unsafe-eval'` : nos décodeurs AC-3/E-AC3/DTS, TrueHD et
  // AAC (FFmpeg compilé par emscripten, webcodecs/ac3dts, truehd, aac — mediabunny
  // jusqu'au 19/11/2026) et libFLAC appellent WebAssembly.instantiate. Ils servent 72 %
  // de cette bibliothèque, sur le chemin natif et pas seulement sur le repli — sans eux,
  // un film joue sans son.
  // Le mot-clé CSP3 autorise WebAssembly *sans* rouvrir eval().
  //
  // Aucun hôte YouTube depuis le 13/10/2026 : l'API iframe (bande-annonce de fond) a été
  // retirée ; la seule vidéo YouTube restante est le cadre de TrailerModal (frame-src).
  //
  // www.gstatic.com : le kit d'émission Chromecast (`src/lib/chromecast/framework.ts`,
  // DECISIONS.md §64), chargé seulement là où une diffusion est possible ; il charge
  // lui-même son module (`cast_framework.js`) depuis le même hôte — chemins dans `CAST_KIT_SOURCES`.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' " + CAST_KIT_SOURCES,
  // React écrit des attributs style= ; seul 'unsafe-inline' les couvre. Les polices
  // next/font sont auto-hébergées sous /_next/static, donc 'self'.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  // image.tmdb.org et artworks.thetvdb.com sont les hôtes de remotePatterns (F-009),
  // mais la CSP couvre en plus les <img> nus que l'optimiseur ne voyait pas : le
  // remotePoster de Radarr/Sonarr (radarr/page.tsx:434, sonarr/page.tsx:444), qui
  // retombe sur ces deux mêmes hôtes. (img.youtube.com retiré le 13/10/2026 : plus
  // aucune vignette de bande-annonce n'est affichée.)
  // blob: depuis le 24/09/2026, et pour une seule chose : l'aperçu des captures jointes
  // à un signalement, lu dans le fichier choisi (URL.createObjectURL) avant tout envoi.
  // Toujours sans data: — rien dans le dépôt n'en sert en image.
  "img-src 'self' blob: https://image.tmdb.org https://artworks.thetvdb.com",
  // blob: n'est pas une commodité : le lecteur natif attache son MediaSource par
  // URL.createObjectURL (mseSource.ts:240,244). Sans lui, plus aucun film ne démarre.
  "media-src 'self' blob:",
  // Les hôtes d'images reparaissent ici, et ce n'est pas une redondance avec img-src :
  // le service worker hérite de cette politique (elle est servie avec /sw.js), et son gestionnaire fetch
  // n'exclut que le *chemin* /api/ (sw.js:32). Toute image distante est donc
  // interceptée puis rejouée en fetch() (sw.js:87), et un fetch relève de
  // connect-src, pas d'img-src. Mesuré : ~2630 violations sur un parcours complet
  // en Report-Only, sans un seul fetch vers une URL absolue dans src/.
  //
  // 'self' couvre le reste : /api/sse (SSENotifier.tsx:91) et les GET par plages du
  // lecteur natif (byteSource.ts:185,235, en-tête Range sur /api/jellyfin/stream).
  // www.gstatic.com pour la même raison : le service worker rejoue en fetch() le script du
  // kit Chromecast qu'il intercepte.
  "connect-src 'self' https://image.tmdb.org https://artworks.thetvdb.com " + CAST_KIT_SOURCES,
  // Un seul hôte : le cadre de TrailerModal.tsx, la fenêtre du bouton « Bande-annonce »
  // des fiches — le seul usage de YouTube que l'application garde (13/10/2026). Les
  // cadres que créait l'API iframe (bande-annonce de fond) sont partis avec elle ; seuls
  // les cadres que notre page crée relèvent d'ici, pas ceux que l'embed ouvre lui-même.
  // Vérifié : l'embed youtube-nocookie répond 200, sans redirection vers www.youtube.com.
  //
  // `'self'` depuis le 28/10/2026 (DECISIONS.md §128) : le lecteur de livres s'ouvre dans un
  // cadre posé sur le cinéma — la page `/livres`, de notre origine, qui garde sa propre
  // politique (celle-ci ne s'applique qu'aux cadres que le cinéma crée, pas à ce qu'ils
  // contiennent). Rien d'autre : ni `blob:`, ni `data:`, ni autre hôte — les cadres `blob:` des
  // chapitres restent permis par la seule politique de `/livres`.
  "frame-src 'self' https://www.youtube-nocookie.com",
  // blob: est obligatoire ici, et pour deux raisons plutôt qu'une : hls.js
  // construit son démultiplexeur depuis un Blob (injectWorker,
  // hls.js/dist/hls.js:15931, et PlayerHost.tsx ne désactive pas enableWorker), et
  // le worker de nos décodeurs FFmpeg naît d'un module en ligne (truehdDecoder.ts,
  // `createHost`). 'self' couvre /sw.js.
  "worker-src 'self' blob:",
  "object-src 'none'",
  // Même verrou que le X-Frame-Options: DENY posé plus haut.
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/** Celle de la page des livres et de leur page hors ligne — voir la règle `/livres` de `next.config.js`. */
export const BOOKS_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' blob:",
  "font-src 'self' blob: data:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-src blob:",
  "child-src blob:",
  "worker-src 'self'",
  "object-src 'none'",
  // `'self'` et non `'none'` : les chapitres `blob:` héritent aussi de cette directive, et
  // WebKit l'applique à leur propre cadre — avec `'none'`, il refusait d'afficher le moindre
  // chapitre (vérifié le 28/10/2026). La page reste inencadrable par tout autre site.
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

/** Les pages qui portent `BOOKS_POLICY` : `next.config.js` écrit une règle pour chacune. */
export const BOOKS_PAGES = ["/livres", "/livres/hors-ligne"];

/**
 * La politique d'une page, sans `'unsafe-inline'` pour les scripts : `source` — un jeton ou l'empreinte du
 * script — est ce qui les autorise à la place. Dérivée de celle qui bloque, pour qu'elles ne puissent pas
 * diverger. `'report-sample'` joint les 40 premiers caractères du script refusé : sans eux, un script en ligne
 * oublié et celui d'une extension du navigateur se ressemblent.
 * @param {string} policy
 * @param {string} source
 */
export function withoutInlineScripts(policy, source) {
  return policy
    .split("; ")
    .map((directive) =>
      directive.startsWith("script-src ") ? directive.replace("'unsafe-inline'", `${source} 'report-sample'`) : directive,
    )
    .join("; ");
}

/**
 * La politique observée d'une page rendue par l'application.
 * @param {string} pathname
 * @param {string} nonce
 */
export function observedPolicy(pathname, nonce) {
  return withoutInlineScripts(BOOKS_PAGES.includes(pathname) ? BOOKS_POLICY : GENERAL_POLICY, `'nonce-${nonce}'`);
}

/**
 * Celle d'une page servie telle quelle (`public/offline.html`), que rien ne rend et qui ne peut donc pas porter de
 * jeton : l'empreinte de chacun de ses scripts en ligne, calculée sur le fichier au build.
 * @param {string} html
 */
export function observedStaticPolicy(html) {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    ([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`,
  );
  return withoutInlineScripts(GENERAL_POLICY, hashes.join(" "));
}
