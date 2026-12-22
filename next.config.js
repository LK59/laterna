const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { version } = require("./package.json");
const { GENERAL_POLICY, BOOKS_POLICY, observedStaticPolicy } = require("./server-boot/contentPolicy.mjs");

// La politique de sécurité de la page des livres et de leur page hors ligne — voir la règle `/livres` plus bas.
const BOOKS_HEADERS = [{ key: "Content-Security-Policy", value: BOOKS_POLICY }];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pas de `x-powered-by: Next.js` : rien à gagner à annoncer la pile à qui sonde le site.
  poweredByHeader: false,
  output: "standalone",
  // Pas de `experimental.proxyClientMaxBodySize` : la limite reste celle de Next (10 Mo). Dès qu'un
  // proxy existe, Next garde en mémoire jusqu'à cette limite le corps de chaque requête qu'il
  // couvre, avant que le proxy n'ait rien décidé. Portée à 100 Mo pour les captures des
  // signalements, elle valait pour toute l'API, anonymes compris : vingt POST de 95 Mo sans cookie
  // remplissaient les 2 Go du conteneur (audit A2, 29/09/2026). Les signalements sont sortis du
  // proxy à la place (`HORS_PROXY`, src/proxy.ts) ; un test tient cette limite au défaut.
  // Lets the development stack compile into its own directory (see docker-compose.dev.yml), so a
  // `next dev` running against the working tree and a production image build never overwrite each
  // other's output.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  reactStrictMode: true,
  // sharp is externalized by Next.js by default; web-push needs to be added explicitly.
  serverExternalPackages: ["web-push"],
  images: {
    // Les deux seuls hôtes distants réellement servis en image, relevés dans le dépôt plutôt que
    // devinés (F-009). `hostname: "**"` faisait de /_next/image un relais ouvert et sans session
    // vers n'importe quelle image du web, ré-encodée par sharp puis conservée un an sur ./data.
    //
    // artworks.thetvdb.com n'est pas une hypothèse : posterUrl()/backdropUrl() (src/lib/images.ts)
    // renvoient le `remoteUrl` de Radarr/Sonarr, et mesuré en direct sur cette bibliothèque les
    // 134 séries de Sonarr y ont 100 % de leurs affiches — Radarr, lui, est entièrement sur TMDB.
    // L'oublier viderait toute la grille séries. Le préfixe de chemin est relevé de la même façon.
    //
    // `search: ""` sur chaque motif (audit F27, 11/12/2026) : sans lui, Next acceptait n'importe quelle
    // chaîne de requête, et la clé de son cache hache l'adresse entière — `…/w92/x.jpg?n=1`, `?n=2`…
    // faisaient chacune une entrée neuve sur `data/image-cache`, par largeur et par format, à la portée
    // de toute session (lien de partage compris). Aucune adresse que l'application émet n'en porte
    // (relevé le 11/12/2026 : 2 042 visuels Radarr, 804 Sonarr, tous sans requête). Chez TMDB, le chemin
    // est toujours `/t/p/<taille>/<fichier>` (TMDB_IMAGE_BASE, tmdbResize) : `/t/p/*/*` refuse en plus
    // les segments vides ou surnuméraires, autres adresses de la même image.
    remotePatterns: [
      { protocol: "https", hostname: "image.tmdb.org", pathname: "/t/p/*/*", search: "" },
      { protocol: "https", hostname: "artworks.thetvdb.com", pathname: "/banners/**", search: "" },
    ],
    // Aucune image locale par l'optimiseur (hors images importées, que Next ajoute de lui-même à toute
    // liste fournie). Il demande une image locale par une requête interne sans cookie : `/api/jellyfin/image`
    // y répondait par un refus, et `PosterImage` la sert donc sans lui (`skipOptimizer`). Le motif
    // `{ pathname: "/api/jellyfin/image" }`, sans `search`, ne servait plus qu'à ouvrir un chemin de plus
    // à n'importe quelle chaîne de requête (F27). Une liste vide n'est pas l'absence de liste : absente,
    // Next autoriserait tout chemin local sans requête.
    localPatterns: [],
    // Un budget fixe pour le cache disque de l'optimiseur (F27). Par défaut, Next le fixe à la moitié de
    // l'espace libre mesuré au démarrage — ~100 Go ici, sur le volume `./data` partagé avec la base — et
    // ne compte que les octets de l'image : une entrée de 1 Ko y occupe un dossier, un fichier, deux
    // inodes et 8 Ko de blocs. Mesuré le 11/12/2026 : ~200 Mo pour ~6 200 entrées ; 1 Gio en laisse cinq
    // fois la marge. Au-delà, Next évince les moins demandées (un ré-encodage à leur prochaine demande),
    // et le pire cas — n'importe quelles affiches réelles de TMDB demandées en rafale — reste borné à
    // quelques Go. Jamais 0 : ce serait couper le cache, et ré-encoder chaque affiche à chaque demande.
    maximumDiskCacheSize: 1024 * 1024 * 1024,
    // Every image the optimizer produces is written under .next/cache/images and re-served from
    // there — but only until its TTL expires, which defaults to 60s. On a self-hosted box that
    // means the server re-encodes the same posters all day long (and, on the Cinema grid, several
    // hundred of them at once while scrolling). Poster/backdrop URLs are content-addressed
    // upstream, so a new artwork is a new URL, never a stale cache entry: a year is safe.
    minimumCacheTTL: 31536000,
  },
  env: {
    // La version livrée, choisie à la main dans package.json avant chaque déploiement (majeur,
    // mineur, correctif) : lue par `APP_VERSION` (src/lib/appBuild.ts), affichée façon iOS,
    // annoncée à Jellyfin et écrite au journal du lecteur à côté du build.
    NEXT_PUBLIC_APP_VERSION: version,
    // Ce qui distingue réellement deux builds. La version ne bouge qu'aux livraisons : deux
    // builds d'une même version ne se distinguent que par celui-ci. BUILD_REF
    // est passé par le Dockerfile (le hash court du commit quand on le lui donne) ; à défaut,
    // l'horodatage du build, qui change lui aussi à chaque fois.
    NEXT_PUBLIC_APP_BUILD:
      process.env.BUILD_REF || new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC",
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          { key: "X-DNS-Prefetch-Control", value: "on" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // F-010, phase 2 : la politique bloque désormais. Elle a d'abord tourné en
          // `Report-Only` le temps d'un parcours complet ; ce qui suit porte les trois seuls
          // ajustements que ce parcours a imposés, chacun commenté à sa directive.
          //
          // Ce qu'elle protège, et ce qu'elle ne protège pas. `script-src` porte
          // `'unsafe-inline'` (voir plus bas) : contre l'injection d'un <script> inline, elle ne
          // vaut rien. Ce qui reste, et qui est l'essentiel du filet visé par F-010 : un script
          // compromis ne peut plus exfiltrer vers un hôte de son choix (`connect-src`), la page
          // ne peut pas être encadrée (`frame-ancestors`), ni sa base ni ses formulaires
          // détournés (`base-uri`, `form-action`), ni un plugin chargé (`object-src`).
          //
          // Pas de `report-to` : plus rien n'est collecté une fois la phase d'observation close.
          {
            key: "Content-Security-Policy",
            // Écrite, et commentée directive par directive, dans `server-boot/contentPolicy.mjs`.
            value: GENERAL_POLICY,
          },
        ],
      },
      {
        // La page des livres (option, DECISIONS.md §127), et elle seule : la politique générale n'y est
        // pas élargie, elle y est remplacée (la dernière règle qui pose un en-tête l'emporte). Le lecteur
        // affiche chaque chapitre dans un cadre `blob:` (foliate-js) — d'où `frame-src blob:` — et un
        // document `blob:` hérite de la politique de la page qui l'a créé : c'est donc aussi celle des
        // livres. Elle ferme ce qu'un EPUB pourrait vouloir charger : aucune image, police, feuille de
        // style ni connexion hors de l'application (les ressources du livre sont des `blob:`), aucun
        // script venu d'un `blob:`. Les scripts du livre ne s'exécutent de toute façon pas : le cadre n'a
        // pas `allow-scripts` (`src/lib/books/foliate/README.md`), et le contenu est nettoyé avant
        // (`src/lib/books/sanitize.ts`). `'unsafe-inline'` reste pour les scripts de Next, comme ailleurs.
        // On n'y arrive que par un vrai chargement de page — un lien ordinaire, ou le cadre que le cinéma pose
        // pour lire (`ReaderFrame`, §128 ; `frame-ancestors 'self'` le permet à notre seule origine) : une
        // navigation côté client garderait le document de l'accueil, et sa politique.
        source: "/livres",
        headers: BOOKS_HEADERS,
      },
      {
        // La page des livres gardés sur l'appareil (`/livres/hors-ligne`) : elle ouvre le même lecteur,
        // sous la même politique.
        source: "/livres/hors-ligne",
        headers: BOOKS_HEADERS,
      },
      {
        // La page « Pas de connexion », gardée par le service worker avec ses en-têtes : un fichier, que le proxy ne
        // voit pas. Sa politique observée (DECISIONS.md §204) porte l'empreinte de son script au lieu d'un jeton.
        source: "/offline.html",
        headers: [{ key: "Content-Security-Policy-Report-Only", value: observedStaticPolicy(readFileSync(join(__dirname, "public/offline.html"), "utf8")) }],
      },
      {
        // Les captures jointes à un signalement, et surtout leurs originaux, envoyés par n'importe
        // quel compte et ouverts dans la session de l'administrateur. Placée après la règle
        // générale, cette politique la remplace (la dernière règle qui pose un en-tête l'emporte) :
        // celle que la route posait elle-même était écrasée par la générale (vérifié en
        // production le 24/09/2026). Un fichier ouvert seul n'y exécute rien.
        source: "/api/reports/:id/images/:imageId",
        headers: [{ key: "Content-Security-Policy", value: "sandbox; default-src 'none'; img-src 'self'" }],
      },
      {
        // Les octets que le relais de flux sert depuis Jellyfin — fichiers, listes HLS, segments, sous-titres,
        // aperçus — sont des médias de la bibliothèque, jamais un document de l'application. Ouverts seuls dans
        // un onglet, ils n'y exécutent rien (remédiation de l'audit du 10/12/2026, F21, défense en profondeur :
        // le relais ne recopie déjà plus que des types de médias, avec `nosniff`). Même raison que la règle
        // ci-dessus pour la placer ici, après la générale. Sans effet sur la lecture : une politique de
        // sécurité ne s'applique qu'à un document, pas à ce que `<video>`, `<track>`, hls.js, le lecteur
        // natif (plages en `fetch`) ou un récepteur Chromecast chargent.
        source: "/api/jellyfin/stream/:path*",
        headers: [{ key: "Content-Security-Policy", value: "sandbox; default-src 'none'" }],
      },
    ];
  },
};

module.exports = nextConfig;
