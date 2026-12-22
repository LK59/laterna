# Lumen serveur — ses décisions (§154 à §163, §180, §185 à §195)

> **Archivées.** Lumen serveur a été retiré le 17/11/2026 ([`DECISIONS.md`](../../../DECISIONS.md) §196). Ces sections ont été déplacées ici
> telles quelles le 22/12/2026, sous leurs numéros d'origine. Les fichiers qu'elles citent ne valent que pour l'étiquette
> `lumen-serveur-final-2026-11-17`.

## 154. La signalisation HLS de Lumen serveur : la liste dit ce que l'init segment contient, MSE n'en sait rien (16/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Le chemin HLS de Lumen serveur (`docs/archives/lumen-serveur/`) écrit ses entrées d'échantillon avec
`signalling: "hls"` (`SampleEntryOptions`, `RemuxOptions.signalling`) ; tout autre appelant — le lecteur actuel
entier — ne passe rien, et chaque entrée reste celle d'avant **à l'octet près**. Sous cette option :
- **E-AC-3** : un `dec3` complet (`describeEac3` + `dec3Complete`) — chaque sous-flux indépendant, le nombre de ses
  dépendants, leurs emplacements (`chan_loc`), un débit qui est la somme des sous-flux (F.6.2.2), `bsmod` lu dans
  `infomdate`, et pour un Atmos l'extension `flag_ec3_extension_type_a` + `complexity_index_type_a` lue dans `addbsi`
  (ETSI TS 103 420 §8.3). Un premier sous-flux AC-3 (bsid ≤ 10, le cœur des « 7.1 » de Blu-ray) est décrit depuis
  sa trame AC-3.
- **Dolby Vision** : la forme dépend du profil, décidée par **une** fonction, `hlsDolbyVisionEntry` — 8.1/8.2/8.4
  en `hvc1` + `hvcC` + boîte DV recopiée (la forme qu'Apple attend avec `SUPPLEMENTAL-CODECS`), 5 en `dvh1` (la forme
  MSE), tout le reste en `hvc1` sans boîte DV. Le remuxeur s'en sert pour l'entrée et pour son type MIME, la liste
  (`hlsVideoSignal`) pour `CODECS`/`SUPPLEMENTAL-CODECS` : les deux ne peuvent pas diverger.
- **La liste** (`src/lib/lumenServer/hlsSignal.ts`) lit ce que l'entrée porte, jamais un nom de codec de Jellyfin :
  `CODECS` depuis `hvcC`/`avcC`/`av1C`, `CHANNELS` depuis le `dec3` (« 16/JOC » = la complexité écrite dans la
  boîte, règle 2.8 d'Apple), `VIDEO-RANGE` depuis la base Dolby Vision, sinon l'élément `Colour` du Matroska, sinon
  le VUI du SPS (`hevcTransferCharacteristics`, `avcTransferCharacteristics`), sinon SDR.

**Pourquoi.** En MediaSource, Safari décode ce qu'il reçoit : un Atmos annoncé 5.1 joue en 5.1, un `dec3` faux sur un
7.1 à cœur AC-3 passe quand même. En HLS, la liste maître est lue *avant* le flux et doit concorder avec lui : 681
pistes Atmos annoncées « 6 » et 25 E-AC-3 7.1 sans leur dépendant, et un DV 8.1 en `dvh1` qui contredit `CODECS`.
Changer le chemin MSE aurait exposé tout le lecteur pour un chemin réservé à l'administrateur : d'où l'option.

**Porteurs.** `src/lib/webcodecs/mp4SampleEntries.ts` (`describeEac3`, `dec3Complete`, `chanmapToChanLoc`,
`chanLocChannels`, `ac3Channels`, `hlsDolbyVisionEntry`, `SampleEntryOptions`), `src/lib/webcodecs/remuxer.ts`
(`RemuxOptions.signalling`, transmis à `describeAudio` et `videoSampleEntry`), `src/lib/lumenServer/hlsSignal.ts`
(`hlsVideoSignal`, `hlsAudioSignal`, `variantCodecs`). **Appelants.** Aucun en production à ce jour : le futur
chemin `/api/lumen/…`. **Tests.** `lumenServer-hlsSignal.test.ts` (boîtes octet par octet, traversée de `bsi()`
champ par champ, identité MSE), `webcodecs-mp4SampleEntries.test.ts` inchangé. **Banc.** `lumen-signal-bench.spec.ts`
(sauté sans `LUMEN_FILES`) : empreintes des init segments MSE à comparer avant/après, et la signalisation HLS sur
de vrais fichiers, avec deux contre-épreuves lues dans le flux (forme du `dec3` stable sur 200 blocs ; charges EMDF
11 et 14 — OAMD et JOC — présentes exactement sur les pistes que `addbsi` dit Atmos).

**Différent exprès.**
- **`chan_loc` a son bit 0 au poids faible** (tableau F.6.1 : « 8 (MSB) LFE2 »), comme FFmpeg master et GPAC.
  FFmpeg 9.0.2 écrit encore l'ancien décalage (`chanmap >> 5`) : Lsd/Rsd (0x010) là où le flux dit Lrs/Rrs (0x002).
  `mp4Demux.ts` (`dec3Format`, lecture des MP4 sources) lit ce champ poids fort d'abord : sur un `dec3` conforme il
  compterait 7 canaux pour un 7.1. Non corrigé ici (chemin de production, aucun MP4 7.1 dans la bibliothèque).
- **`num_dep_sub` est le compte des dépendants**, pas la lettre de F.6.2.12 (le `substreamid` du dernier, qui
  vaudrait 0 pour un seul et ferait disparaître `chan_loc`) : FFmpeg et GPAC font de même.
- **Le débit est la somme des sous-flux** (F.6.2.2, GPAC) ; FFmpeg n'écrit que celui du sous-flux indépendant.
- **Un drapeau JOC sans son octet de complexité** ne produit aucune extension (GPAC de même) : on n'annonce pas un
  nombre qu'on n'a pas lu.
- **L'EMDF n'est lu que par le banc** : `addbsi` est la signalisation que la norme et Dolby désignent pour le `dec3`.

## 155. Le moteur de Lumen serveur : une découpe déterministe, jamais sur une clé dont on ne repart pas seul (16/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Le moteur (`src/lib/lumenServer/`, étape 2 de `docs/archives/lumen-serveur/`) sert un fichier en HLS fMP4 sans
état : chaque liste, init ou segment se reconstruit depuis le fichier seul, et **toute adresse servie donne demain
les mêmes octets** tant que `LUMEN_FORMAT_VERSION` (`format.ts`) ne bouge pas. Quatre règles, chacune dans une
fonction :
- **Les points de coupe** (`lumenIndex.ts`, `isCut`) : une image clé n'ouvre un segment que si un décodeur peut en
  partir sans rien perdre — HEVC IDR ou BLA ; HEVC CRA **sans** RASL derrière elle ; H.264 IDR ; H.264 I à point de
  reprise **sans** image de tête (une image qui la suit au décodage et s'affiche avant elle). Une clé qui ne
  l'est pas reste *dans* un segment, où ses images de tête ont leurs références. Tout point d'index est vérifié
  dans l'image (`isRandomAccessPoint`, `isRaslPicture`, lus sur la tête de l'image par `sketchPicture`), jamais
  cru sur parole.
- **La découpe** (`selectCuts` + `planSegments`) : la première clé admise au moins 4 s (`LUMEN_TARGET_SEGMENT_US`)
  après la coupe précédente ; un segment ne descend jamais sous un groupe d'images. Déterministe : elle ne dépend
  que des instants lus dans le fichier. Au-delà de 30 s (`LUMEN_MAX_SEGMENT_US`) ou de 160 Mo estimés, le fichier
  est refusé (`segment-trop-long`, `segment-trop-lourd`).
- **Le délai de présentation D** (`presentationDelayOf`) : la formule du remuxeur (`buildVideo` : délai mesuré +
  3 images) appliquée une fois, au premier groupe du fichier, et la même pour tous les segments et toutes les pistes.
- **L'appartenance** (`segment.ts`) : une image appartient au segment de sa clé (ordre de décodage) ; une trame
  audio au segment qui contient son propre instant ; `mfhd` = N × 1000 + rang + 1 ; la dernière image d'un segment
  déclare l'écart jusqu'au groupe qui ouvre le suivant (règle 7.3 d'Apple).

**L'éligibilité** (`lumenEligibility`, `eligibility.ts`) rend `ok` ou une raison stable (`LumenRefusalReason`) :
vidéo autre que H.264/HEVC, Dolby Vision 5 (aucun repli sans DV) ou 7 (couche d'amélioration), Matroska sans Cues
vidéo, index sans clé admise, segment trop long ou trop lourd ; pour la piste audio choisie : codec non copiable
(copiables : AAC-LC et HE-AAC explicite, AC-3 et E-AC-3 à 48 kHz, Atmos compris, FLAC — HLS Authoring
Specification 2.2, 2.5, 2.25), AAC à PCE (§62), SBR implicite (règle 2.24), son qui commence après l'image (§148,
`audioLeadGapSeconds`), son absent du dernier segment (une piste plus courte que le film).

**Pourquoi.** Une liste sans état ne peut pas reculer au moment de servir un segment, et le serveur ne sait pas si
un segment est demandé à la suite ou après un saut. Couper sur une CRA à RASL obligerait le décodeur d'Apple à
écarter lui-même ces RASL après un saut — ce que Safari MSE n'a jamais fait (*Ted Lasso* S02E01, « Media failed to
decode ») — ou, en les écartant partout, laisserait un trou de 125 ms en lecture continue (1-remuxeur.md §1.2).
Et un D mesuré par segment (ce que fait le remuxeur à son premier groupe) désynchroniserait les segments entre eux.

**Le prix, mesuré au banc du 16/11/2026** (`lumen-engine-bench.spec.ts`) : les CRA à RASL allongent des segments.
*Ted Lasso* S02E01 (23 CRA à RASL sur 705 clés) : un segment de 51,9 s ; *2 Guns* (121 sur 955 lues) : 120 s. Les
deux sont refusés (`segment-trop-long`) et restent au lecteur actuel. Si Safari se révèle écarter seul les RASL
d'un segment qui commence sur leur CRA (à éprouver, avec `is_leading` dans `sample_flags`), la règle s'assouplit,
`LUMEN_FORMAT_VERSION` monte, et ces fichiers deviennent servables.

**Différent exprès du remuxeur** : aucune RASL écartée (aucun segment ne commence sur leur CRA) ; la dernière image
d'un segment mesure son écart au groupe suivant (lu dans les en-têtes des blocs suivants) plutôt que sa propre
durée ; la dernière série de trames audio mesure son écart au premier bloc du segment suivant ; les fragments
suivent `planFragments` mais par une copie (`fragmentRanges`) : importer `remuxer.ts` tirerait dans le fil de
calcul tout le lecteur du navigateur — un test compare les deux forme par forme. Les trames audio d'avant l'origine
(l'amorce qu'une liste de montage MP4 place en temps négatif) ne sont pas écrites.

**Porteurs.** `format.ts` (version, constantes, noms servis, `parseLumenPath`), `mkvBlocks.ts` (parcours par
en-têtes, `sketchPicture`), `lumenIndex.ts`, `plan.ts`, `segment.ts`, `playlists.ts`, `eligibility.ts`,
`indexCache.ts` (sur `globalThis`, borné en octets, clé chemin + taille + mtime + inode), `pool.ts` (file bornée en
nombre et en mémoire, exécutants à fils ou sur place), `jobs.ts`, `worker.ts`, `engine.ts`, `paths.ts`
(`LUMEN_PATH_MAP`, déploiement seulement). **Appelants.** Aucun en production : les routes (étape 3).
**Tests.** `lumenServer-segments.test.ts` (chaque segment de chaque fichier synthétique produit seul puis recollé :
chaque échantillon une fois, octets intacts, `tfdt` contigus, déterminisme), `lumenServer-index.test.ts` (lecture
par en-têtes = `SampleReader`, tête d'image = image entière pour les trois prédicats, refus),
`lumenServer-playlists.test.ts` (règles d'Apple une à une, découpe paresseuse = découpe sur toutes les clés,
`fragmentRanges` = `planFragments`), `lumenServer-engine.test.ts` (cache, file, `worker_threads`, moteur), fichiers
générés par `src/__tests__/fixtures/lumen/generate.sh`. **Banc.** `lumen-engine-bench.spec.ts` (sauté sans
`LUMEN_FILES`) : ffmpeg décode les fenêtres recollées et lit les listes par son démultiplexeur HLS.

## 156. Les routes de Lumen serveur : l'administrateur seul, revérifié par la route ; une absence répond 410, jamais 404 (16/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Lumen serveur se sert sous `/api/lumen/` (étape 3 de `docs/archives/lumen-serveur/`) :
`GET /api/lumen/{itemId}/{version}/{s}/{nom}` — `master.m3u8?audio=N`, `v.m3u8`, `a{N}.m3u8`, `init-v.mp4`,
`init-a{N}.mp4`, `v/{k}.m4s`, `a{N}/{k}.m4s` —, `GET /api/lumen/{itemId}/eligibility?audio=N&s=…&wait=ms` et
`POST /api/lumen/{itemId}/prepare` (`{ audio?, position?, s? }`). Cinq règles :
- **L'accès** (`lumenAccess`, `service.ts`) : une session administrateur par cookie, revérifiée par chaque route
  et pas seulement par le proxy (`/api/lumen` dans `ADMIN_ONLY_READS`). Un lien de partage est refusé
  nommément ; le titre passe par `assertVisible`. **Aucun laissez-passer de diffusion** : `castItemOf` ne
  reconnaît pas `/api/lumen/…` (le proxy, qui laisse passer un laissez-passer avant de regarder le rôle, ne
  l'applique donc pas ici) et la route ne lit aucun jeton. Celui d'une Apple TV viendra avec l'étape AirPlay,
  avec sa propre portée signée.
- **L'adresse porte tout** : `{version}` = `LUMEN_FORMAT_VERSION` + 12 chiffres du SHA-256 de l'identité du
  fichier (chemin local, taille, mtime, inode — `lumenVersionOf`) ; `{s}` = l'identifiant de la lecture, **dans
  le chemin** pour que les URI relatives des listes en héritent sans réécriture. Une autre version que celle du
  disque répond 410 avec la version actuelle, jamais des octets d'un autre fichier.
- **Les statuts sont choisis contre CrowdSec** (`http-probing` : plus de dix 404/403/400 sur des noms distincts
  non statiques ; `.m4s` n'est pas statique) : 410 pour une adresse qui ne désigne plus rien (version, segment
  hors bornes, piste absente, nom mal formé), 409 pour un fichier non servi (raison stable dans le corps), 503 +
  `Retry-After: 1` pour une file pleine ou Jellyfin injoignable, 500 pour une vraie erreur — écrite dans
  `server.log` une fois par minute et par lecture (`logLumenError`), comptée à chaque fois dans le relevé.
  401/403/404 ne viennent que du contrôle d'accès, qu'un client de l'application ne rencontre pas en rafale.
- **Les en-têtes** (§131) : listes `application/vnd.apple.mpegurl`, `private, no-cache`, compressées par
  `encodePlaylist` (Next 16.4.6 ne compresse pas ce type, vérifié sur une instance réelle : maître de 480 o
  servi en clair avec sa longueur à un client qui accepte gzip et br) ; init et segments `video/mp4`, `private,
  max-age=86400, immutable` (l'adresse porte la version) ; longueur par `lengthHeader`, jamais `Content-Length`
  ni `Content-Encoding` ; `Server-Timing` `app`, `idx`, et pour un segment construit `wait`, `build`, `disk`. Une
  requête `Range` reçoit le corps entier en 200.
- **Les index sont gardés sur le disque** (`indexStore.ts`, `DATA_DIR/lumen-index`, 64 Mo, le moins récemment lu
  évincé, clé chemin + taille + mtime + inode + versions, `v8.serialize`, écriture atomique, toute erreur lue
  comme une absence), lus par le moteur avant la file. Mesuré le 16/11/2026 sur trois fichiers que le cache de
  pages ne tenait pas : 25,2 s, 22,7 s et 2,0 s à froid ; sur l'instance d'essai, *The Prestige* 28,8 s, puis
  246 ms à la première requête après un redémarrage (fils de calcul lancés compris) et ~20 ms ensuite.

**Le relevé d'une lecture** (`playbackStats.ts`) : sur `globalThis`, par compte et par `s`, borné (300 lectures,
six heures) — requêtes par sorte, segments vidéo et son, octets, construction et attente (somme, pire), disque,
remise au réseau, segments partagés, envois annulés, « occupé », adresses périmées, erreurs. `lumenPlaybackFields(s,
user)` le rend en champs `srv.*` pour les lignes `stop`, `stall`, `error`, `fallback` (étape 4), vide pour un
autre compte. **Les segments** sont partagés entre requêtes identiques en vol, et le segment de reprise que
`prepare` construit est gardé deux minutes (`segmentCache.ts`, 64 Mo). **Le fil de calcul** est empaqueté par le
Dockerfile dans `server-boot/lumen-worker.mjs` (`lumenWorkerScript`, `LUMEN_WORKER_PATH`, `inline` pour les tests).

**Pourquoi.** Un 404 par segment bannirait un foyer pour des heures après un simple remplacement de fichier ; un
contrôle laissé au seul proxy s'ouvrirait au premier laissez-passer (2-serveur.md §2.5, risque 1) ; et l'index à
froid, payé à chaque déploiement, aurait fait attendre vingt secondes la première séance de la journée.

**Porteurs.** `src/lib/lumenServer/service.ts`, `serve.ts`, `indexStore.ts`, `playbackStats.ts`, `segmentCache.ts`,
`engine.ts` (`store`, `lumenEngine` paresseux, `resetLumenEngine`), `src/app/api/lumen/**/route.ts`, `src/proxy.ts`,
`Dockerfile`. **Appelants.** Aucun écran à ce jour : l'étape 4 (`LumenServerHost`) appellera `prepare` à l'appui sur
Lire, `eligibility` pour décider, et `lumenPlaybackFields` depuis la route du journal. **Tests.**
`lumenServer-routes.test.ts` (accès cas par cas, laissez-passer, titre caché, version et fichier changés, bornes,
types, longueur, file pleine, index en construction, préparation, relevé, erreur réelle, cache disque après
redémarrage, et une garde : chaque route sous `/api/lumen` passe par `lumenAccess` et ne lit aucun jeton),
`lumenServer-proxy.test.ts`, `lumenServer-indexStore.test.ts`.

**Différent exprès.**
- **Noms `.m4s`** gardés (décision du 16/11/2026) : une exception se prendra côté CrowdSec s'il le faut ; les statuts
  ci-dessus évitent déjà `http-probing`, pas `http-crawl-non_statics` (seau de 40 noms distincts).
- **`s` dans le chemin**, pas `?s=` : une requête n'est pas héritée par une URI relative en HLS.
- **Pas de relais Jellyfin** quand le fichier n'est pas lisible ici (`LUMEN_PATH_MAP` vide, médias non montés) :
  `lecture-impossible`, et le lecteur actuel lit le fichier. Seule la première `MediaSource` est servie.
- **Pas de compte des liens de partage** (§112) : un lien n'a pas accès à ces routes.

## 157. La découpe expérimentale `cra` de Lumen serveur : choisie par l'adresse, jamais mélangée à la règle (16/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Lumen serveur a trois découpes (`LumenCutMode`, `format.ts`), et **une seule sert sans qu'on la
demande** : `idr` (§155), la règle. `cra` et `cra-leading` sont des essais, étape 3b de `docs/archives/lumen-serveur/` :
- **`cra`** : une CRA suivie de RASL peut ouvrir un segment, et ses RASL y restent — en lecture continue leurs
  références sont à la fin du segment précédent, après un saut c'est au décodeur de les jeter (H.265 §8.1.3,
  `NoRaslOutputFlag`). La seule différence de règle est dans `isCut(key, cut)` (`lumenIndex.ts`) ; l'I H.264 à
  images de tête reste refusée partout (rien dans le flux ne la nomme, aucun décodeur ne saura la jeter seul).
- **`cra-leading`** : `cra`, et chaque image non clé nommée dans ses `sample_flags` (`is_leading`, ISO/IEC
  14496-12 §8.8.3.1, deux bits) : RASL 1 (image de tête non décodable après un accès aléatoire), RADL 3 (image
  de tête décodable), toute autre 2 (`leadingOf`, `segment.ts` ; `MuxSample.isLeading`, `SegmentSpec.markLeading`).
  Sans l'option, le muxer écrit 0, « inconnu » — ce que fait tout le reste du dépôt. Un démultiplexeur
  (AVFoundation) peut s'en servir pour jeter les RASL après un saut sans analyser le flux : c'est peut-être la
  pièce qui manque, et `cra` contre `cra-leading` sur les mêmes sauts le dira. Les clés gardent leurs drapeaux
  (une seule chose change à la fois). **Pas de boîte `sdtp`** : dans un fragment, les `sample_flags` du `trun`
  portent déjà `is_leading` et la dépendance pour chaque échantillon, et priment sur toute valeur par défaut
  (§8.8.8) ; une `sdtp` dans le `traf` répéterait les mêmes deux bits ailleurs, et si Safari lisait l'une et pas
  l'autre on ne saurait plus laquelle a compté. Elle reste un essai de plus si `cra-leading` échoue.
- **La découpe est dans l'adresse** : la version de format (`lumenFormatTag`) vaut `1` sous `idr` —
  exactement l'ancienne —, `1c1` sous `cra`, `1l1` sous `cra-leading` (`LUMEN_CRA_REVISION` à monter quand la
  règle des essais change seule). Les URI relatives des listes en héritent ; la route lit la découpe dans la
  version (`cutModeOfTag`), et `eligibility`/`prepare` la reçoivent par `?cut=` / `{ cut }` (`parseCutMode`,
  410 pour une valeur inconnue). Administrateur seul, comme toutes ces routes (§156).
- **Rien ne mélange deux découpes** : cache d'index en mémoire (une entrée par fichier *et* découpe,
  `variant`), cache disque (`storeKey` porte `lumenFormatTag` ; sous `idr` la clé est celle d'avant, les index
  gardés en production valent, et un index écrit avant l'étape 3b — sans champ `cut` — se relit comme `idr`),
  segments partagés et cache du navigateur (la version est dans leur adresse).
- **Les listes d'un essai ne disent pas `EXT-X-INDEPENDENT-SEGMENTS`** : un segment qui s'ouvre sur une CRA
  porte des RASL qui se réfèrent au segment d'avant, la balise mentirait.

**Pourquoi.** La règle `idr` coûte cher : un HEVC à GOP ouvert (défaut de x265) n'a souvent pour clés que des
CRA à RASL, et sous `idr` ses segments dépassent 30 s. **Recensement du 16/11/2026** (300 fichiers tirés par
strates — films et épisodes, HEVC 4K, HEVC HD, H.264 —, extrapolés aux 10 533 fichiers, IC à 95 %) : 40 % ± 7
des fichiers sont à GOP ouvert, et 93 % d'entre eux sont refusés sous `idr` ; la bibliothèque servable passe de
**57 % ± 7 sous `idr` à 88 % ± 5 sous `cra`** (vidéo et découpe seules : 64 % → 99,8 %), le reste étant le son
(SBR implicite, DTS, Opus — phase 2). Détail dans le README de `docs/archives/lumen-serveur/`, « Étape 3b ». Couper sur ces CRA les rend servables,
**si** Safari et AVFoundation savent démarrer un segment sur une CRA en jetant ses RASL. Sous MediaSource, Safari
ne l'a jamais fait (CLAUDE.md, « A restart on a CRA keyframe drops the RASL pictures ») ; le HLS natif passe
par un autre chemin, et seule une lecture sur un appareil Apple le dira : la page `/lumen-test`.

**Ce qui tranchera.** Si `cra` (ou `cra-leading`) joue sur iPhone et Mac sans erreur ni image corrompue après les
sauts, la règle s'assouplit : `LUMEN_FORMAT_VERSION` monte et la découpe retenue devient la règle (la
révision des essais disparaît). Sinon, les essais restent dans le code le temps d'un autre essai, puis partent.
**Tranché le 17/11/2026** : `cra` est passée sans faute au banc de Victor (iPhone, 253 sauts) et devient la règle,
construite depuis les Cues (§158) ; `idr` et `cra-leading` restent des essais.

**Porteurs.** `format.ts` (`LumenCutMode`, `lumenFormatTag`, `cutModeOfTag`, `parseCutMode`), `lumenIndex.ts`
(`isCut`, `selectCuts`, `BuildIndexOptions.cut`), `segment.ts` (`markLeading`), `webcodecs/mp4Muxer.ts`
(`isLeading`, octets inchangés sans lui — un test fige l'empreinte d'un segment, et `remux-hash-bench.spec.ts` a
comparé le code d'avant et d'après sur trois vrais fichiers), `playlists.ts` (`independentSegments`), `indexCache.ts` (`variant`),
`indexStore.ts`, `engine.ts`, `jobs.ts`, `service.ts` (`lumenVersionOf`, `isLumenVersion`, `formatTagOf`,
`lumenVerdict` et son `cutFacts`), `serve.ts`, les routes `eligibility` et `prepare`. **La page de banc** :
`src/app/lumen-test/page.tsx`, `src/components/lumenTest/LumenTest.tsx`, la ligne `kind: "lumen-test"` de
`startup.log` (`testReport.ts`, par `/api/viewport-diag`) avec le relevé serveur de chaque lecture —
`playbackStats.ts` tient désormais les segments son par piste (`audioByTrack`) et une trace bornée des segments
remis (`trace`, 80 entrées), que les lignes du lecteur (`lumenPlaybackFields`) ne portent pas. **Appelants.** La
page de banc seule ; aucun écran du cinéma. **Tests.** `lumenServer-cra.test.ts` (version de format, `isCut`,
index par défaut identique à `idr`, chaque image une fois RASL comprises et contiguës sous `cra`, son sur les
mêmes frontières, `is_leading` image par image sous `cra-leading` et rien sous `cra`, `leadingOf`, empreinte du
muxer sans l'option, listes sans la balise, caches disque et mémoire séparés, index
d'avant relu comme `idr`), `lumenServer-routes.test.ts` (« la découpe expérimentale »),
`lumenServer-testReport.test.ts`, `lumen-test-page.test.tsx`. **Banc.** `lumen-census-bench.spec.ts` (sauté sans
`LUMEN_CENSUS`) : chaque fichier d'un échantillon passé par `buildLumenIndex` puis `lumenEligibility` sous
`idr` et sous `cra`. `remux-hash-bench.spec.ts` (sauté sans `REMUX_FILES`) : l'empreinte des init et de 36
segments du remuxeur MediaSource par fichier (début, sauts à 30 et 60 %), à comparer entre deux versions du code
— identiques le 16/11/2026 entre `ef56224c` et l'étape 3b sur *Ghosted*, *Ted Lasso* S02E01 et un H.264.

**Différent exprès.**
- **Le remuxeur du navigateur écarte les RASL** d'un départ sur CRA (`isRaslPicture`, §RASL) ; Lumen serveur
  sous `cra` les **garde** : un segment HLS sert aussi la lecture continue, où elles s'affichent, et c'est
  au décodeur d'Apple de les jeter après un saut — exactement ce qu'on veut savoir.
- **`defaultAudioTrack`** a quitté `service.ts` pour `eligibility.ts` (réexportée) : le banc juge l'éligibilité
  comme la route sans charger Next ni la base.

## 158. La découpe `cra` devient la règle de Lumen serveur, et son index se lit dans les Cues seules (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Depuis `LUMEN_FORMAT_VERSION` 2 (`format.ts`), un appelant qui ne demande rien reçoit la découpe
`cra` (`LUMEN_DEFAULT_CUT`) : **toute image clé de l'index ouvre un segment** au moins 4 s après la précédente,
et les RASL d'une CRA restent dans le segment qu'elle ouvre. `idr` (l'ancienne règle, §155) et `cra-leading`
(§157) restent des essais choisis par l'adresse. L'index de la règle se construit **depuis les Cues seules**
(`trustedCuts`, `lumenIndex.ts`) :
- la première clé est lue (au plus 8 points du début, `FIRST_KEY_TRIES`) : D se mesure sur son groupe, et un
  fichier qui commence sur une image non clé n'aurait pas de premier segment (*Gravity Falls* S02E14 : le premier
  Cue désigne à 53 ms un bloc qui n'est pas clé) ;
- toutes les autres coupes sont prises à l'instant et dans la grappe que le Cue donne, sans lecture — le même
  glouton que `selectCuts` dont chaque vérification dirait oui (un test le compare sur 20 tirages) ;
- MP4 : la même chose sur `stss` ;
- un segment de plus de 30 s ne peut alors venir que d'un trou dans l'index : refusé `index-troue` (nouvelle
  raison stable), puisque aucune vérification ne trouverait une clé là où l'index n'en nomme pas ;
- sans Cues : `pas-d-index`, comme avant (aucun sur les 300 fichiers du recensement).
`idr` garde la vérification point par point (`selectCuts`) ; `cra-leading` se construit comme `cra` (ses
`is_leading` sont lus à la construction des segments). Les listes de la règle ne disent pas
`EXT-X-INDEPENDENT-SEGMENTS` (seul `idr` le garantit).

**La version de l'adresse** (`lumenFormatTag`) : `2` pour la règle, puis pour un essai la lettre de sa
découpe et la révision des essais (`LUMEN_TRIAL_REVISION`) — `2i1` (`idr`), `2l1` (`cra-leading`) —, et sa
cible quand elle n'est pas 4 s (`2t2`, `2i1t2` ; cibles admises 2, 3, 6 s, `LUMEN_TRIAL_TARGETS_S`, `?target=`,
étape 3c). `cuttingOfTag` en est le pendant. Rien du format 1 ne se relit : une adresse `1-…` répond 410
« autre version du format », les index gardés sur le disque ont une autre clé (`storeKey` sans le champ cible
d'avant) et partent avec l'éviction, l'index en mémoire est rangé par `lumenFormatTag` (`variant`), le cache du
navigateur suit l'adresse. L'index porte sa cible (`LumenIndex.targetUs`).

**Pourquoi.** Le banc Safari de Victor (16/11/2026, iPhone, application installée, 14 essais, 253 sauts) : 0
erreur, 0 gel, 0 image corrompue ; *Ghosted* et *Pearl Harbor*, HEVC à GOP ouvert, passent en `cra` comme en
`cra-leading` — le HLS natif d'Apple jette lui-même les RASL d'une CRA qui ouvre un accès aléatoire, et
`is_leading` n'y ajoute rien. Sous `idr`, 57 % de la bibliothèque est servable ; sous `cra`, 88 % (recensement,
§157). Et sous `cra` le type d'une clé ne change plus la découpe : la lecture de chaque point d'index, qui
coûtait l'essentiel de l'index à froid, ne sert plus à rien. **Mesuré à froid le 17/11/2026** (fichiers retirés
du cache de pages sur leur branche et sur mergerfs, `fincore` à 0, X-Ray en pause, un vrai fil de calcul, la
méthode de l'étape 3) :

| Fichier | `idr` (format 1) | `cra` vérifiée (format 1) | `cra`, index des Cues (format 2) |
|---|---|---|---|
| *The Prestige* (11 Go, 1 695 Cues) | 28,6 s · 13 656 lectures · 214 Mo | 25,1 s · 6 827 · 107 Mo | **0,17 s · 113 · 2,0 Mo** |
| *Pearl Harbor* (6,4 Go, 2 997 Cues) | 25,8 s · 6 583 · 103 Mo | 23,8 s · 6 229 · 98 Mo | **0,20 s · 32 · 0,9 Mo** |
| *Black Monday* S02E10 4K (3,3 Go) | 2,2 s · 662 · 10 Mo | 2,2 s · 662 · 10 Mo | **0,14 s · 148 · 2,3 Mo** |

Les mêmes coupes que la vérification sous `cra` : 1 048, 1 639 et 445 segments, plus long segment 14,3 s,
14,4 s et 4,0 s dans les deux colonnes. L'essai `idr` mesuré après le changement coûte ce qu'il coûtait (23,1 s,
21,9 s, 2,6 s) : sa vérification n'a pas bougé.

**Ce que coûte la confiance, et pourquoi elle est acceptée.** La spécification Matroska (RFC 9559 §22.1) dit que
chaque clé vidéo « SHOULD » avoir son Cue et qu'il est « RECOMMENDED » de ne pas en donner à une non-clé — une
recommandation, pas une règle, et le drapeau de clé d'un SimpleBlock (§10.2, §10.4) est ce que le muxer en a cru.
Recensement : 3 fichiers sur 300 avaient des points d'index sans image d'accès aléatoire. Sondés le 17/11 : 29
blocs de deux épisodes de *La Petite Maison dans la prairie* marqués clés mais TRAIL_R (NAL 1), et le premier
Cue de *Gravity Falls* (couvert par la lecture de la première clé). Un segment ouvert sur un tel bloc se recolle
exactement en lecture continue — ses références sont dans le segment d'avant — ; un saut qui tombe dedans montre
des images abîmées jusqu'à la clé suivante. Le constructeur le voit (`facts.falseKey`, première image qui n'est
pas une image d'accès aléatoire) et le relevé de la lecture le compte (`falseKeys`, `srv.falseKeys`), jamais
une erreur. Une I H.264 à images de tête (GOP ouvert H.264) devient de même une coupe : aucune sur 80 fichiers
H.264 du recensement. Le repérer coûterait la lecture par point que cet index supprime.

**Porteurs.** `format.ts` (`LUMEN_FORMAT_VERSION`, `LUMEN_DEFAULT_CUT`, `LumenCutting`, `cuttingOf`,
`lumenFormatTag`, `cuttingOfTag`, `parseTargetSeconds`, `LUMEN_TRIAL_TARGETS_S`, `index-troue`, `keys.trusted`),
`lumenIndex.ts` (`trustedCuts`, `largestCueGap`), `segment.ts` (`falseKey`), `indexStore.ts`, `engine.ts`,
`service.ts` (`lumenIndexOf`, `lumenVersionOf`, `isLumenVersion`, `cutFacts.trusted`/`targetS`), `serve.ts`,
`playbackStats.ts` (`falseKeys`), `playlists.ts`, les routes `eligibility` (`?target=`) et `prepare`
(`{ target }`), la page `/lumen-test`. **Tests.** `lumenServer-cra.test.ts` (versions et cibles, la règle par
défaut, mêmes frontières que `idr` sur un fichier à IDR seules, cible 2 s, caches séparés par découpe et cible),
`lumenServer-playlists.test.ts` (`trustedCuts` = glouton, une lecture par tirage), `lumenServer-index.test.ts`,
`lumenServer-segments.test.ts` (H.264 à images de tête sous la règle : contigu), `lumenServer-routes.test.ts`.

**Différent exprès.**
- **`EXT-X-INDEPENDENT-SEGMENTS` disparaît des listes de la règle**, même pour un fichier à IDR seules : l'index
  des Cues ne le prouve pas. *Black Monday* a joué au banc avec et sans : aucune différence.
- **Les compteurs de types de clés** (`idr`, `cra`, `craRasl`) ne portent plus que sur les points lus ; la page de
  banc dit « N coupes, M prises des Cues sans lecture » sous la règle.

## 159. Le son copié de Lumen serveur réparé : le SBR implicite rendu explicite, le silence aux paramètres de la piste (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Lumen serveur (`docs/archives/lumen-serveur/`, README « Étape 3d ») ne refuse plus une piste copiable pour
trois défauts qu'il sait réparer **sans réencoder une seule trame** — les trames du fichier restent copiées à
l'octet. Une fonction par décision :
- **SBR implicite** (`aacHlsPlan`, `src/lib/lumenServer/audio/aacStream.ts`) : un HE-AAC dont l'AudioSpecificConfig
  dit AAC-LC à mi-fréquence, le SBR n'étant annoncé que dans le flux. La règle 2.24 d'Apple l'interdit en fMP4
  (« HE-AAC in fMP4 files MUST use explicit signaling of SBR data »). Le flux est **parcouru** (`readRawDataBlock` :
  chaque élément de canaux lu jusqu'au dernier bit de ses données spectrales, sans rien déquantifier, livres de
  Huffman tirés de FFmpeg 7.1.5 par `tools/aac-tables/`) pour trouver le FIL d'extension `EXT_SBR_DATA` (13 ou 14)
  derrière chaque élément — comme `decode_extension_payload` de FFmpeg ; une trame n'est lue que si le parcours
  tombe exactement sur sa fin, et les huit premières trames doivent dire la même chose. Trouvé, la configuration de
  l'init est **réécrite en signalisation hiérarchique** (`explicitSbrConfig` : type 5, fréquence du cœur, canaux,
  fréquence double, type 2, GASpecificConfig ; `2B 11 88 00` pour un stéréo 24 → 48 kHz), l'entrée `mp4a` dit 48 kHz
  et les canaux de la configuration, la liste `mp4a.40.5`. Ce n'est pas le nom du codec ni l'`OutputSamplingFrequency`
  du Matroska qui décident : un LC sans SBR dont le conteneur annonce le double est refusé (contradiction), un LC dont
  le flux porte un SBR que rien n'annonçait est réécrit. **Constat** : les 34 pistes de l'échantillon que l'ancien
  test (LC à mi-fréquence du conteneur) disait « implicites » portaient en fait la signalisation **explicite
  rétrocompatible** (`13 30 56 E5 98` : LC, puis l'extension 0x2B7 « SBR présent, 48 kHz ») — conforme à 2.24, mais
  lue `mp4a.40.2` par qui prend le premier type d'objet, ce que faisait `hlsAudioSignal`. Les deux formes sont
  ramenées à la hiérarchique ; la raison garde son nom (stable) pour ce qui reste refusé.
- **Silence** (`audio/silence.ts`, `audioPlan` dans `lumenIndex.ts`) : une piste qui commence après l'image (§148,
  `son-en-retard`) ou finit avant elle (`son-plus-court`) est complétée de **trames de silence aux paramètres
  exacts de la piste**, placées sur la grille des trames ancrée sur la piste — devant à L − k·F (L : premier bloc
  réel, F : échantillons par trame ÷ fréquence), derrière à E + j·F (E : fin de la dernière trame réelle) —, une
  trame appartenant comme toute autre au segment qui contient son instant (§155). Règle 2.15 : un rendu couvre toute
  la durée du contenu. La trame (`silentDolbyFrame`, `silentAacFrame`) :
  - **AC-3 et E-AC-3** : syncinfo et `bsi()` **recopiés bit pour bit** d'une vraie trame de la piste (fréquence,
    taille donc débit, `bsid`, `bsmod`, `acmod`, `lfeon`, `dialnorm`, métadonnées), puis six blocs sans tramage,
    sans couplage, exposants constants, `csnroffst` = `fsnroffst` = 0 (le cas « toutes les allocations à zéro » de
    la norme et de FFmpeg, `snr_offset == -960`), aucune mantisse, bourrage, `crc1` (résolu sur GF(2), il est au
    début de la zone qu'il protège) et `crc2` ;
  - **AAC-LC** : chaque élément de la configuration 1 à 7, fenêtre longue sinus, `max_sfb` = 0, puis END.
  Décodées, elles rendent des **zéros exacts** et laissent le décodeur dans l'état d'un décodeur neuf : le son réel
  qui suit un silence se décode à l'identique, au bit, de son décodage depuis la première trame du fichier.
- **AC-3 et E-AC-3 à 32 et 44,1 kHz** (`son-frequence`) : servis. La HLS Authoring Specification ne nomme aucune
  fréquence (relu le 17/11/2026 : ni la section Audio ni la table des `CODECS`), A/52 définit les trois ; la trame
  doit dire ce que dit le conteneur, sinon refus. Reste à voir sur un appareil (liste de vérification ci-dessous).

**Ce qui reste refusé, nommément.**
- `son-aac-ps-implicite` (nouvelle raison stable) : un cœur **mono** à SBR implicite. La stéréo paramétrique
  (HE-AAC v2, `mp4a.40.29`) se signale *dans* les données SBR (`bs_extension_id` 2), qu'il faudrait décoder
  (enveloppes de Huffman, tables de fréquences dérivées de l'en-tête SBR) pour savoir si elle est là — FFmpeg la
  suppose. Annoncer 40.5 mono pour un v2 ou 40.29 pour un v1 serait un pari.
- `son-aac-sbr-implicite` garde son nom pour ce qui ne se répare pas avec certitude (le détail le dit) : flux
  illisible jusqu'au bout, trames en désaccord, SBR présent mais annoncé absent, double de fréquence sans SBR, cœur
  au-dessus de 24 kHz, GASpecificConfig inhabituelle.
- `son-en-retard` / `son-plus-court` avec le détail « silence impossible : … » : **E-AC-3 Atmos (JOC)** — une trame
  sans charge JOC (EMDF) au milieu d'un flux qui en porte, l'`addbsi` recopié l'annonçant, est ce que recevrait le
  décodeur Atmos d'Apple ; FFmpeg ignore le JOC, rien ici ne le vérifie, et retirer l'annonce changerait la nature
  du flux en son milieu — ; E-AC-3 à sous-flux dépendants (« 7.1 »), à moins de six blocs ou à fréquence réduite ;
  AC-3 de `bsid` 9 ou 10 ; HE-AAC (trame SBR silencieuse non construite) ; FLAC ; une dernière trame AAC en fenêtre
  `LONG_START` ou courte (la norme veut des fenêtres courtes ensuite) ; un premier bloc au-delà de 180 s ou une fin
  introuvable dans les 20 dernières minutes.

**Pourquoi construites plutôt que pré-encodées ou reprises.** Une table de trames pré-encodées par ffmpeg ne couvre
qu'un nombre fini de combinaisons (acmod × lfeon × 19 débits × fréquences, sans compter `dialnorm`), et une trame
d'un autre débit ou d'un autre en-tête au milieu d'une piste change ce que `dac3`/`dec3` décrit (règle 2.11 :
tout changement de disposition exige une discontinuité). Une trame silencieuse de la piste elle-même suppose qu'il
en existe une à zéro numérique — rien ne le garantit (*The Circle* commence son AC-3 sur du son). §148 avait écarté
les trames écrites à la main pour le navigateur parce qu'elles auraient été invérifiables ; ici le serveur a un
banc ffmpeg, et chaque trame est jugée par le décodeur (`-err_detect crccheck+bitstream+explode`).

**Cohérent avec la conversion** (5-conversion-son.md §5.4) : grille de trames ancrée sur la piste, placement par
le nombre d'échantillons et jamais par l'instant du conteneur, `tfdt` = instant + D, contenu d'un segment fonction
du fichier seul (déterministe, cachable). La conversion de phase 2 remplira ses zéros par ffmpeg ; la copie les
remplit par une trame du codec de la piste.

**La version.** `LUMEN_FORMAT_VERSION` passe à **3** : pour un fichier déjà servi, la liste maître peut gagner des
rendus (des pistes refusées hier), et une piste AAC-LC dont le flux porte un SBR que rien n'annonçait change d'init.
Rien de la 2 ne se relit sous la 3 (adresses, index du disque — `storeKey` porte la version —, cache du navigateur).

**Le lecteur de production ne change pas.** Rien sous `src/lib/webcodecs/` n'est modifié (`git diff` vide) : les
lecteurs de configuration et de trames de Lumen serveur sont à lui (`audio/bits.ts`), les modules du lecteur ne
sont qu'importés en lecture. Les empreintes (`src/__tests__/empreinte/`) passent inchangées.

**Porteurs.** `src/lib/lumenServer/audio/aacStream.ts` (`readAsc`, `explicitSbrConfig`, `readRawDataBlock`,
`aacHlsPlan`, `silentAacFrame`, `silenceMayFollow`), `audio/aacTables.ts` (écrit par `tools/aac-tables/build.sh`),
`audio/dolbySilence.ts` (`readDolbyHeader`, `dolbySilenceRefusal`, `silentDolbyFrame`, `ac3Crc`),
`audio/silence.ts` (`LumenSilence`, `silentInstants`, `nextSilentInstant`), `audio/bits.ts`, `lumenIndex.ts`
(`audioPlan`, `probeAudioStarts` en deux passes, `probeAudioTail`), `segment.ts` (`buildAudio` : trames de silence
mêlées aux trames réelles), `format.ts` (`LumenAudioTrack.configuration`/`silence`, `son-aac-ps-implicite`,
version 3), `service.ts` (`repairs` dans les faits de piste). **Appelants.** Les routes `/api/lumen` (la page de
banc). **Tests.** `lumenServer-son.test.ts` (configuration réécrite octet par octet ; chaque trame AAC d'un vrai
encodeur parcourue exactement ; FIL SBR inséré trouvé ; décision par le flux ; trames de silence AAC 1 à 7
parcourues, AC-3/E-AC-3 à CRC nul et en-tête identique au bit ; grille partagée entre segments sans doublon ;
six fichiers late/short servis, chaque segment seul, recollé sans trou, trames réelles intactes, déterministe ;
AC-3 32 kHz servi), `lumenServer-index.test.ts`, `lumenServer-playlists.test.ts`, `lumenServer-routes.test.ts`
(version 3). **Banc.** `lumen-son-bench.spec.ts` (sauté sans `LUMEN_SON_FILES`) et le recensement
`lumen-census-bench.spec.ts` (`LUMEN_CENSUS_CUTS=cra`, pistes détaillées).

**Mesuré le 17/11/2026** (README « Étape 3d ») : onze vrais fichiers — cinq HE-AAC (*Glass*, *Le Dictateur*,
*The Pitt*, *Skins*, *Seven Deadly Sins*), *The Circle* (VF à 30 s) et *Minuit dans le jardin…* (3,8 s), trois
pistes courtes (*Titans* E-AC-3, *Lockerbie*, *Bandit*) et *Black Butler* (AC-3 32 kHz) — : segments construits
seuls et recollés, décodés par ffmpeg sans une erreur (`crccheck+bitstream+explode`), son réel **identique au bit**
à la référence (0 d'écart sur 34 M échantillons), silence à zéro exact, rapport de clic de 0 à 0,97, RMS par canal
identiques, son couvrant l'image à une trame près. Recensement des 300 fichiers : **88,0 % ± 4,5 → 96,2 % ± 2,4**
servables (piste par défaut, extrapolé), 24 gagnés, aucun perdu ; restent `son-codec` (3,6 %, phase 2) et
`index-troue` (0,2 %).
## 160. La chronologie de Lumen serveur, et ses leviers de démarrage en modes d'essai (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** La page de banc `/lumen-test` mesure **d'où vient le temps** d'un démarrage et d'un saut (étape 3e de
`docs/archives/lumen-serveur/`), et les leviers de démarrage sont des **modes d'essai** : sans eux, Lumen serveur sert les mêmes
listes, les mêmes segments et les mêmes adresses qu'avant, et le lecteur de production ne change pas d'un octet.
- **Les horloges** (`chronology.ts` : `clockSample`, `bestClock`) : la route `GET /api/lumen/{id}/chrono?s=` rend
  l'arrivée et le départ de sa réponse sur `serverClockMs` ; la page garde le décalage de l'échange au plus court
  aller-retour, à la manière de NTP. Le premier échange **marque la lecture chronométrée** (`markChrono`) : seules les
  lectures de la page de banc tiennent une chronologie (`PlaybackStats.chrono`, 800 requêtes au plus), les autres non.
- **Côté serveur** (`ChronoEntry`, `serve.ts`) : arrivée, prête, premier et dernier morceau remis (`measuredBody`
  prend un rappel au premier morceau), poids, préparé, coupé, statut. **Remis n'est pas reçu** — les tampons des
  sockets tiennent plusieurs Mo ; le débit réel vient d'un échantillon que la page mesure (`?bytes=N`, Resource Timing).
- **Côté page** : les évènements de `<video>`, `readyState` et l'avance de `buffered` toutes les 100 ms, la première
  image et la première image à la position demandée ; une **cascade** par démarrage et par saut (`buildCascade`),
  à l'écran et dans la ligne `kind: "lumen-test"` (`runs[].chrono`, relue et bornée par `testReport.ts`).
- **Les leviers** (`trials.ts`, `TrialModes`) : (a) le son par défaut multiplexé dans les segments vidéo — **porté par
  la version de l'adresse** (suffixe `m1` après la découpe, `muxVersion`, `splitMuxTag`), noms `vm{N}.m3u8`,
  `init-vm{N}.mp4`, `vm{N}/{k}.m4s` qui n'existent que sous cette version ; (b) la préparation précoce (`prep` : `POST
  …/prepare` 5 s avant Lire ; `fiche` : la source posée en plus, `preload="auto"`) ; (c) le départ par `EXT-X-START`
  (`?start=`) ou `#t=`, à côté du saut après chargement ; (d) le BANDWIDTH annoncé moyen (`?bw=moyen`). (c) et (d)
  ne touchent que la liste maître, jamais gardée : une requête suffit, sans version.
- **L'ordre inverse** : le lecteur actuel d'abord, la page rechargée (sessionStorage `cine:lumen-test-serie`), Lumen
  serveur ensuite après « Touchez pour continuer » (`planOf(pass, "actuel")`, `reloadBefore`, `SeriesDriver.reload`,
  `runSeries(…, { from })`).

**Pourquoi.** Le comparatif rapide du 16/11 laissait Lumen serveur 0,2 à 1 s derrière le lecteur actuel à la première
image et ~0,2 à 0,5 s à la reprise d'un saut, et l'explication en vigueur (« Safari exige une réserve ») n'était pas
prouvée : la trace serveur datait des remises au réseau qui tombent dans des tampons de plusieurs Mo (segments de 3 à
10 Mo « remis » en 1 à 60 ms), sur une horloge que rien ne recalait sur celle de la page. Sans arrivée côté appareil
ni horloge commune, réseau, réserve et serveur se confondaient. Les leviers ne valent qu'avec cette mesure : chacun
s'essaie à côté d'un témoin du même titre, dans la même passe.

**Ce que les spécifications disent du levier a** (vérifié le 17/11/2026) : RFC 8216 §4.3.4.2.1 — une piste AUDIO sans
URI est dans les segments de la variante, les autres pistes du groupe gardent leur URI ; §3.3 — un init porte une
`trak` par piste des fragments. La spécification d'auteur d'Apple le déconseille (9.5 SHOULD, 9.6 et 9.7 MUST pour un
son multicanal ou une autre langue) : il reste un essai tant qu'iPhone, Mac et Apple TV ne l'ont pas lu sans faute.

**Porteurs.** `src/lib/lumenServer/trials.ts`, `playbackStats.ts` (`ChronoEntry`, `serverClockMs`, `markChrono`,
`chronoEntry`, `lumenChronoOf`), `serve.ts` (`segmentResponse`, `serveMuxed`, `muxedServed`), les routes `chrono`
et `eligibility` (`mux=1`), `testReport.ts` (`chronoOf`), `src/components/lumenTest/chronology.ts`, `autoSeries.ts`
(`TrialModes`, `LEVER_SERIES`, `planOf(pass, order)`), `LumenTest.tsx`. **Appelants.** La page de banc seule.
**Tests.** `lumen-test-chrono.test.ts` (horloges, avance, cascades serveur et Resource Timing, fenêtre préparée,
résumé), `lumenServer-trials.test.ts` (versions et noms, listes, rien ne change sans essai, segments multiplexés faits
des fragments de la règle et renumérotés, route `chrono` : horloge, chronologie, échantillon, accès),
`lumen-test-auto.test.ts` (plans, ordre inverse et reprise, lignes), `lumen-test-page.test.tsx` (rechargement et
reprise de bout en bout), `lumenServer-testReport.test.ts`.

**Différent exprès.**
- **Le levier a n'est pas un champ de `format.ts`** : un suffixe de version lu avant `cuttingOfTag`, pour que la
  découpe et ses caches n'en sachent rien ; ses segments sont faits de ceux de la règle (mêmes clés de partage), et
  un segment de reprise préparé sert les deux.
- **Les listes restent en clair** : le relais inverse retire `Accept-Encoding` vers l'application (règle 10.1 d'Apple
  non tenue) ; ~30 Ko par liste, pas un levier mesurable — noté, non corrigé (le relais n'est pas à nous).
- **La chronologie n'entre pas dans player.log** : elle sert la question du banc ; l'étape 4 gardera `srv.*`.

## 161. La conversion du son de Lumen serveur : E-AC-3 partout, placé par le nombre d'échantillons, une fonction du fichier (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Une piste que Lumen serveur ne copie pas — DTS (cœur, DTS-HD MA, HRA), TrueHD, Opus, MP2, MP3 — est
**convertie en E-AC-3** par un ffmpeg minimal de l'image (FFmpeg 7.1.5, `tools/ffmpeg-lumen/`), quand l'option
« Conversion du son » (`LUMEN_AUDIO_CONVERT`, une audience, **coupée par défaut**) est ouverte au compte et que
ffmpeg est détecté conforme. Coupée, ou sans ffmpeg, rien ne change : ces pistes restent `son-codec`, le lecteur
actuel les convertit dans la page. Décisions de Victor du 16/11/2026 :
- **la cible** (`convertGrid.ts`, `targetFor`) : E-AC-3 640 kb/s 5.1 pour trois canaux et plus, 256 kb/s 2.0 sinon
  (le mono copié dans les deux canaux) ; jamais d'AAC. Un 7.1 est replié en 5.1 par **la règle de `fold`** du lecteur
  actuel (rangs 4+6 et 5+7 à `Math.SQRT1_2`), écrite en `pan` positionnel (`panFor`) ; 4, 5 et 7 canaux gardent L R C
  (`frontOnly`), comme `fold`. L'Atmos d'un TrueHD est perdu (le lecteur actuel le perd aussi). Le FLAC sans perte
  (qui garderait le 7.1) viendra plus tard : `ConvertTarget.codec` lui laisse la place ;
- **le signal** (`convertSource.ts`) : les échantillons décodés **placés par leur nombre**, jamais d'après l'instant
  Matroska (à la milliseconde) — DTS, MPEG, Opus par l'arrondi de l'instant du bloc sur la trame du codec ancrée au
  premier bloc (512, 1 152, 120 échantillons) ; **TrueHD par son compteur** `input_timing` (+40 par unité à 48 kHz,
  mais en retard de 33 à 36 échantillons aux trois unités qui précèdent chaque synchronisation majeure : une
  synchronisation se place en arrondissant au multiple de 40, et le décodeur part toujours d'une synchronisation) ;
  l'Opus moins son `pre-skip`. **Des zéros partout ailleurs** : avant le premier son, après la fin d'une piste plus
  courte (`adelay`, `apad`) — une fenêtre entièrement dans le silence ne lit rien du fichier ;
- **la grille** : la trame cible k (1 536 échantillons, 32 ms) porte l'instant k·N et appartient au segment qui
  contient son instant (§155) ; ffmpeg reçoit x sur [(a − 2)·N + 256, (b + 3)·N + 256) — deux trames de pré-roulement
  de l'encodeur, son délai de 256, trois de queue —, on garde les trames 2 … 2 + (b − a) − 1 ; `tfdt` = k × 32 000 µs + D,
  **aucune liste d'édition** ;
- **le pré-roulement du décodeur** (`decoderPrerollOf`) : 0,25 s (DTS et DTS-HD MA sont faux 4 096 échantillons après un
  départ à froid), **1 s pour l'Opus** (0,25 s laissait différer une trame E-AC-3 sur deux segments — *House*,
  *JoJo* — ; une seconde les rend identiques) ;
- **le MP2 et le MP3 décodés en flottants** (`decoderOf` → `mp2float`, `mp3float`) : les décodeurs en entiers de FFmpeg
  tramaient leur sortie selon la trame de départ — 0 trame E-AC-3 sur 669 (MP2) et sur 996 (MP3) identique entre un
  segment fait seul et la tâche longue, toutes en flottants ; pour le MP2, FFmpeg choisit de lui-même celui en entiers ;
- **le flux** : Node lit les blocs (fil de calcul, `audio-feed`, `feed.ts`) et les donne à ffmpeg en flux élémentaire
  (`-f dts`, `-f truehd`, `-f mp3`, l'Opus dans un Ogg minimal à `pre-skip` nul, `ogg.ts`) ; ffmpeg n'ouvre aucun
  fichier.

**Un segment est une fonction du fichier.** Mêmes octets qu'il vienne d'une tâche d'avance de 60 s, d'un segment
construit seul après un saut, ou d'un autre processus : le cache ne peut pas servir deux versions d'un segment.

**L'adresse** : un rendu converti se nomme avec l'identité de sa conversion (`a3x1a2b3c4d.m3u8`, `conversionId` :
`LUMEN_AUDIO_VERSION`, la cible, la version et le SHA-256 de ffmpeg) — un autre binaire est une autre adresse (410
pour l'ancienne), jamais d'autres octets sous la même. `LUMEN_FORMAT_VERSION` passe à **4** : l'index porte les faits
de conversion de chaque piste (`convert`), quelle que soit l'option ; la vue `withConversion` (`view.ts`) les sert à
chaque requête. La liste maître met une piste convertie dans le groupe `ec-3`, `CHANNELS` 6 ou 2, `LANGUAGE`, un
`NAME` tiré de `trackLabel.ts` d'après ce qui est **servi** (« Anglais — 5.1 », jamais « TrueHD 7.1 » ni « Atmos »).

**La sécurité** (`ffmpeg.ts`) : `spawn` avec un tableau d'arguments, jamais de shell ; aucun chemin dans les arguments
(entrée et sortie par tubes, `-protocol_whitelist pipe`) ; un environnement vide ; un délai maximal puis `SIGKILL` ;
une sortie bornée ; `nice` 10 (demande) ou 15 (avance) ; un nombre de processus borné. Le chemin du fichier lu vient
de l'index (`LUMEN_PATH_MAP`), jamais de l'adresse ; rien n'est écrit hors du cache.

**Pourquoi.** 6,2 % des fichiers ont une piste non copiable, 3,6 % leur piste par défaut (recensement §157). Le
lecteur actuel les convertit dans la page (WebAssembly, réencodage AAC/Opus) : sur iPhone, le TrueHD coûte décodage et
réencodage sur le téléphone, et le HLS natif de Lumen serveur ne pouvait pas les servir.

**Mesuré** (banc `lumen-audio-bench.spec.ts`, 17/11/2026, le binaire de l'image, X-Ray en pause, vrais fichiers en
lecture seule ; détail dans le README de `docs/archives/lumen-serveur/`, « Phase 2 ») : sur *Braveheart* (TrueHD 7.1), *Le
Prestige* et *Interstellar* (DTS-HD MA), *Lost in Translation* (DTS), *House* (Opus 5.1), *JoJo* (Opus 2.0), *Good
People* (MP2), *The Leftovers* (MP3) — 10 segments faits chacun par son processus **identiques à l'octet** à la même
plage en une tâche (16 936 trames sur 16 936), déterministes, le segment après un saut identique, le décodage placé
à **0 échantillon** de la source décodée par ffmpeg, RMS par canal à ±0,01 dB (LFE −0,14 dB : le filtre à 120 Hz).
L'ordre des canaux par tonalités marquées : le repli de `fold`. La VF E-AC-3 de *Braveheart* passée par la chaîne : 0
échantillon d'écart avec sa copie. Recensement (300 fichiers, `cra`) : **96,2 % ± 2,4 → 99,8 % ± 0,2** de la
bibliothèque servable avec la piste par défaut.

**Le lecteur de production ne change pas** : rien sous `src/lib/webcodecs/` ni dans les hôtes du lecteur n'est
modifié ; les empreintes passent inchangées.

**Porteurs.** `src/lib/lumenServer/audio/` (`convertGrid.ts`, `convertSource.ts`, `ogg.ts`, `feed.ts`, `convert.ts`,
`ffmpeg.ts`, `ffmpegPool.ts`, `view.ts`, `convertCache.ts`, `conversion.ts`), `lumenIndex.ts` (`convert`,
`convertRefusal`), `format.ts` (version 4, rendu `conv`), `jobs.ts`/`worker.ts` (`audio-feed`), `playlists.ts`,
`engine.ts`, `service.ts`, `serve.ts`, `playbackStats.ts` (`srv.conv*`), les routes `eligibility` et `prepare`,
`Dockerfile` (étape `ffmpeg-lumen`), `tools/ffmpeg-lumen/`. **Tests.** `lumenServer-conversion.test.ts` (grille,
unités, placement, flux, arguments sans chemin ni shell, Ogg, cache, file, pool, noms),
`lumenServer-conversion-routes.test.ts` (option coupée = rien ne change ; option ouverte : verdict, liste maître,
init, segments, cache, relevé, autre conversion = 410, admission), `lumenServer-routes.test.ts` (version 4).
**Bancs.** `lumen-audio-bench.spec.ts` (sauté sans ffmpeg ni fichiers), `lumen-census-bench.spec.ts` (`conv`).

**Différent exprès.**
- **Le pan positionnel suit `fold`** même là où ffmpeg connaît la disposition (un 6.1 nommé) : le repli vers
  l'appareil ne la connaîtrait pas, et les deux voies doivent donner le même mélange.
- **Aucune piste à 44,1 ou 96 kHz** n'est convertie (`convertRefusal`) : la bibliothèque n'en a aucune à convertir, et
  rééchantillonner sans jointure demanderait d'aligner les fenêtres sur le rapport des fréquences.
- **PCM et MP4** ne se convertissent pas : un bloc PCM daté à la milliseconde ne dit pas son échantillon (une piste
  dans la bibliothèque) ; un MP4 a ses instants exacts, mais rien ici ne les lit encore.

## 162. Le cache du son converti : deux étages, une clé qui porte tout (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle** (`convertCache.ts`, décision de Victor du 16/11/2026).
- **En mémoire** (`MemoryTier`, `LUMEN_AUDIO_RAM_MB`, 512 Mo par défaut) : la fenêtre des séances actives — ce que la
  tête vient de quitter, l'avance convertie devant. Le moins récemment lu part le premier.
- **Sur le disque** (`DiskTier`, `DATA_DIR/lumen-audio` sur le NVMe, `LUMEN_AUDIO_CACHE_DIR` pour un autre volume,
  `LUMEN_AUDIO_CACHE_GB`, 10 Go par défaut ≈ 35 h de 5.1) : survit aux redéploiements ; LRU sur la date de lecture
  (en mémoire, relue des `mtime` au démarrage, touchée au plus une fois par heure), balayage toutes les dix minutes,
  effacements par lots sous un budget de 25 ms. Le cache de pages de Linux garde chaud en RAM ce qu'on vient d'écrire
  ou de lire : un segment relu quelques minutes après sa conversion ne touche pas le NVMe, et cette mémoire-là se
  rend au système dès qu'il en a besoin.
- **La clé** : la version de l'adresse (format, découpe, empreinte du fichier — chemin, taille, mtime, inode), la
  piste, la cible et ses réglages (`targetTag`), l'identité de la conversion (`cid`), le numéro du segment.
- **L'enveloppe** : « LAC1 », la longueur, le SHA-256, le contenu ; écrite dans un temporaire puis renommée. Tronquée,
  corrompue ou étrangère : une absence, effacée, reconvertie. Rien d'autre n'est écrit ; hors de la sauvegarde.

**Porteurs.** `convertCache.ts`, `conversion.ts` (`LumenAudio`). **Tests.** `lumenServer-conversion.test.ts`.

## 163. La file, l'avance et l'admission de la conversion, mesurées (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle** (`conversion.ts`).
- **La file** : `LUMEN_AUDIO_MAX_JOBS` processus au plus (2 par défaut, mesuré ci-dessous) ; la **demande** (un segment que
  le lecteur attend) passe devant l'**avance**, et tue une avance en cours s'il n'y a plus de place (elle sera
  refaite) ; une demande attend au plus 8 s, puis 503 « occupé » (`X-Lumen-Son: occupe`) ; une conversion en vol est
  partagée.
- **L'avance** : 120 s devant le dernier segment demandé de chaque lecture, par tâches d'au plus 60 s (un processus),
  `nice` 15, rien derrière la tête, arrêtée deux minutes après la dernière requête.
- **La préparation** (`prepare`, à l'ouverture de la fiche à l'étape 4) convertit le segment de reprise en priorité
  de demande : le premier segment de son n'est pas sur le chemin critique quand la page prépare.
- **L'admission** (`admit`, à l'éligibilité) : une nouvelle lecture qui convertit n'est admise que sous
  `LUMEN_AUDIO_MAX_SESSIONS` lectures (6 par défaut), une attente des demandes sous 1 s (90ᵉ centile sur 60 s) et une charge sous 3
  par fil ; sinon `son-serveur-occupe`, et le lecteur actuel prend le titre. Une lecture en cours n'est jamais refusée.
- **Pour la bascule en cours de lecture** (étape 4, non faite) : l'éligibilité d'une lecture qui convertit rend
  `conversion: { state: "ok" | "tension", leadS }` (l'avance convertie devant la tête) ; un segment converti « occupé »
  porte `X-Lumen-Son: occupe` et se compte au relevé (`srv.convBusy`).
- **Le relevé** : `srv.convSeg`, `srv.convBuilt`, `srv.convRam`, `srv.convDisk`, `srv.convShared`, `srv.convMs`,
  `srv.convMaxMs`, `srv.convWaitMaxMs`, `srv.convBusy` — seulement si la lecture a demandé du son converti.
- **La lecture des blocs a ses fils** (`lumenFeedReader`, deux `worker_threads` à part du remux) : partagée avec le
  remux, quatre conversions faisaient passer un segment vidéo 4K de 65 à 2 156 ms (p95) ; séparée, 75 à 92 ms à
  0, 1, 2, 4 et 8 conversions.

**Mesuré le 17/11/2026** (`--cpus 4 -m 3g`, X-Ray en pause ; segments au hasard de quatre pistes TrueHD, DTS-HD MA, DTS
et Opus pendant que le moteur sert du 4K) : un segment converti en 401 / 383 / 556 / 1 286 ms médians à 1 / 2 / 4 / 8
processus (p95 1,1 / 1,2 / 1,6 / 2,4 s), 88 / 171 / 239 / 234 segments en 40 s ; ffmpeg n'en fait que 140 à 170 ms, la
lecture des blocs le reste (TrueHD : un bloc par unité de 40 échantillons) ; processeur 2,0 à 3,2 cœurs ; pic de
mémoire du processus sous 640 Mo. D'où **2 processus** (la latence d'un seul, deux fois le débit ; quatre n'ajoutent
que 40 % de débit pour 45 % de latence, huit rien) et **6 lectures** (~1,2 segment par seconde en continu sur ~4,3).
Avec X-Ray en marche, ffmpeg passe de 70 à 120 ms en médiane.

**Le lancement, et le pool écarté.** Un ffmpeg se lance en 2,6 ms (`-version`) ; le premier octet d'une conversion
d'une trame vient en 2 à 9 ms, 0 à 1 ms de moins pour un processus pré-lancé ; `-probesize`/`-analyzeduration`
minimaux ne changent ni le temps ni les octets. Le pool de ffmpeg pré-lancés (`ffmpegPool.ts` : deux processus
génériques, la fenêtre posée par Node, **mêmes octets**, 40 sur 40) ne gagne rien de net sur le premier segment (−35 à
+83 ms selon la piste) : **non adopté** (`POOL_DEFAULT`), gardé en mode d'essai (`convPool=1`, et `convCold=1` pour
convertir à froid, par `eligibility`/`prepare`, la passe « Son converti » de `/lumen-test`). 300 ms après `prepare`, le
segment de reprise est déjà converti (TrueHD : 390 ms restants) ; relu, il sort de la mémoire en 0,1 ms, du disque en
2 à 4 ms.

**Porteurs.** `conversion.ts` (`AudioQueue`, `LumenAudio` : `segment`, `leadPlan`, `pumpLead`, `admit`, `audioState`,
`status`, `setPlaybackMode`), `ffmpegPool.ts`, `service.ts` (`lumenConversionContext`, `lumenFeedReader`,
`conversionModeOf`, `playbackKey`), les routes `eligibility` et `prepare`, `/api/admin/lumen-audio` (la carte de la
Configuration, `LumenAudioStatus.tsx`), `config.ts`, `settings/schema.ts`, `configLayout.ts` (`lumenAudio`, « Lab
bêta »), `proxy.ts` (`ADMIN_ONLY_READS`), `instrumentation.ts` (la détection au démarrage, en lecture, même sous
`CINE_BACKGROUND_JOBS=off`). **Tests.** `lumenServer-conversion.test.ts` (file, pool, cache),
`lumenServer-conversion-routes.test.ts` (admission, avance), `config-layout.test.ts`. **Bancs.** `lumen-audio-bench.spec.ts`
(« mise à l'échelle », « leviers de lancement ») ; la page `/lumen-test`, passe « Son converti ».

**Différent exprès.**
- **Pas de bascule en cours de lecture** : elle demande l'hôte client (étape 4). Ce qu'elle lira est en place
  (`conversion` dans l'éligibilité, `X-Lumen-Son: occupe`, `srv.convBusy`).
- **L'admission ne regarde pas le titre** (la conception voulait privilégier un TrueHD sur iPhone) : le serveur ne sait
  pas encore quel appareil lit ; à reprendre avec l'hôte client, qui le saura.

> Les numéros 164 à 179 et 181 à 184 n'ont jamais été attribués (vérifié le 04/12/2026 : aucun texte ni code ne les cite).

## 180. Lumen serveur dans le lecteur : une route `"lumen"`, un hôte à part, le lecteur actuel avant l'image, ce chemin après (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Derrière l'option d'appareil « Lecteur expérimental : remux serveur » (panneau Compte, groupe administrateur,
`localStorage["cine:lumen-serveur"]`), une lecture en ligne peut passer par Lumen serveur (étape 4 de
`docs/archives/lumen-serveur/`) : le fichier remultiplexé par le serveur, lu par le HLS natif de WebKit.
- **L'aiguillage** : `choosePlayer` rend `"lumen"` seulement là où il rendrait `"native"`, et seulement si
  `ctx.lumen` est vrai — `lumenWanted` (`lumenServerChoice.ts`) : l'option (lue une fois par objet séance,
  `lumenChoiceFor`), WebKit avec son HLS natif (`playsHlsNatively` : iPhone, iPad, Mac — jamais « iOS »), une page qui
  n'a jamais servi de MediaSource (`noteMediaSourceServed`, posé par le natif à `startRemux` et par le lecteur hors
  ligne), un titre jamais rendu (`declineLumen`), ni banc, ni extrait, ni hors ligne. Puis le serveur décide
  (`eligibility` pour la piste choisie) ; un refus est un déclin silencieux. `ctx.lumen` absent : l'appel d'avant.
- **L'hôte** (`LumenServerHost`, clé `lumen:${itemId}:${openId}`) assemble les pièces partagées : bilan et arrêt
  gardé (`useServerSessionRecord`, qui accepte désormais `extraStopFields`), position, ouverture animée, deux
  sous-titres, passage rejoué, fermeture et épisode suivant (`playerClose.ts`), minuterie, `PlayerControls` tel quel.
  La piste d'ouverture est celle du lecteur actuel, **par la même fonction** : `preferredOpeningTrack`
  (`openingAudioChoice.ts`), sortie de `preferredAudio` (`remuxPlayback.ts`) telle quelle ; les sous-titres du compte
  par `chooseSubtitleTrack` (forcés compris), en `<track>` par la route existante — la liste vient de
  `subtitleTrackFacts`, sortie de la négociation du lecteur serveur pour servir aussi `/api/lumen/{id}/pistes`.
- **Les leviers mesurés par Victor** : (1) la fiche ouverte fait préparer le fichier (`lumenSheetPrepare.ts` :
  ½ s de fiche, une en vol, une par titre toutes les 2 min, huit par minute, jamais pendant un film), et l'élément
  naît `preload="auto"` ; (2) la reprise par `#t=` dans l'adresse, un saut de secours seulement si Safari l'a
  ignoré. Le son multiplexé (`m1`) : `LUMEN_MUX_AUDIO=1` dans l'environnement, coupé par défaut.
- **Le repli.** Avant la première image (refus, langue du compte seulement sur une piste non servie, code 4,
  20 s sans image, seconde erreur après une relance d'une seconde) : le lecteur actuel dans la même page. Après :
  **la lecture se rétablit sur ce chemin** (`recover`) — le serveur relu (borné à 90 s ; injoignable ou 502/503 =
  un déploiement : on attend, et rien n'est touché si l'horloge repart seule), une autre version de la liste (les
  segments répondent 410) rouverte à la position (`rebuild`), la même version rouverte telle quelle ; le lecteur
  serveur seulement si le fichier n'est plus servi, une piste non servie est choisie, ou au-delà de trois
  réouvertures. Changement de piste : `audioTracks[i].enabled` dans le groupe exposé (relié au menu par la liste
  maître lue par la page), sinon la page rechargée avec une intention **sans** `server` (l'aiguillage revient ici).
- **Le journal** : `player: "lumen-serveur"`, `path: "remux-serveur"` (`ServerPlayerContext.player/path`, absents :
  `"serveur"` à la même place), `lumenSession` = l'identifiant `s` de l'adresse ; la route du journal joint `srv.*`
  (`lumenPlaybackFields`) à `stop`, `stall`, `error`, `fallback`, `rebuild`. L'activité reconnaît le lecteur
  (`seances.ts` : type, relances, `planned` ; `parts.tsx` : étiquette « Remux serveur »).

**Pourquoi.** Les bancs de Victor (iPhone, application installée) : aucune erreur ni image corrompue sur des centaines
de sauts, des sauts à égalité à débit égal, une première image rattrapée par les deux leviers. Un hôte à part laisse
les empreintes du lecteur serveur et du natif intactes. Le partage avant/après image suit la cause probable : avant,
un refus ou une panne du chemin neuf ; après, presque toujours un redémarrage du serveur ou une version changée —
qu'une réouverture répare sans quitter le chemin (Victor : « un déploiement ne doit jamais casser une lecture »).

**Porteurs.** `src/lib/lumenServerChoice.ts`, `src/lib/playerRoute.ts`, `src/components/PlayerHost.tsx`,
`src/components/player/lumen/` (`LumenServerHost.tsx`, `lumenOpening.ts`, `lumenLog.ts`), `src/lib/lumenSheetPrepare.ts`,
`src/lib/openingAudioChoice.ts`, `src/lib/subtitleTrackFacts.ts`, `src/app/api/lumen/[itemId]/pistes/route.ts`,
`src/app/api/player/log/route.ts`, `PlayerAccountPanel.tsx` (`LumenServerRow`). **Tests.** `lumen-aiguillage.test.ts`,
`lumen-ouverture.test.ts`, `lumen-journal.test.ts`, `lumen-fiche-preparation.test.ts`, `LumenServerHost.test.tsx` ; les
empreintes du lecteur, inchangées.

**Différent exprès.**
- **§24 appliqué** (retour d'arrière-plan en pause) : c'est une lecture ; le lecteur serveur ne l'applique pas.
- **AirPlay coupé sur l'élément** (`x-webkit-airplay="deny"`, `disableRemotePlayback`) : l'adresse à cookie ne
  passerait pas au téléviseur ; « Diffuser » passe au lecteur serveur, un choix et non un échec (étape AirPlay à venir).
- **Pas d'échelle audio, pas de version allégée (§78), pas de réserve en mémoire ni de cache de reprise** : sans
  objet sur ce chemin ; une connexion trop lente reste sans verdict ici (Safari règle son avance seul).
- **Absent, à reprendre** : « Améliorer les dialogues » et « Générer des sous-titres » (le son et les sous-titres
  ne passent pas par la page), l'ajustement aux bandes noires et le plafond HDR (natif seulement), Chromecast (sans
  objet sur WebKit). Un compte non administrateur sur l'appareil : 403 → déclin, un aller-retour.

## 185. Lumen serveur : un seul groupe son, tous codecs ; un changement de piste par `audioTracks`, sinon la liste rouverte dans la page (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** La liste maître de Lumen serveur met **toutes les pistes servies dans un seul groupe audio** (`playlists.ts`,
`LUMEN_FORMAT_VERSION` 5), et donc une seule variante, dont le `CODECS` liste chaque format du groupe
(`hvc1…,ac-3,ec-3`). Un fichier à un seul codec garde sa liste à l'octet près (un test le compare). Dans l'hôte
(`LumenServerHost.changeAudio`), un changement de piste se fait dans cet ordre :
1. **`audioTracks[i].enabled`** sur le rendu (relié au menu par le `NAME` de la liste maître, `audioTrackPosition`),
   puis, 2 s plus tard, **la piste allumée relue** : appliquée, une ligne `audio` `via: "audioTracks"` ;
2. sinon — piste absente d'`audioTracks`, ou Safari revenu à l'autre piste — **la liste rouverte dans la page**
   (`reopenForAudio`, `via: "réouverture"`) : sur **le même élément**, `master.m3u8?audio=N#t=<position>` (le rendu
   DEFAULT est la nouvelle piste), `prepare` lancé juste avant (le segment son de reprise construit ou converti
   pendant que Safari relit les listes ; les segments vidéo, `immutable`, reviennent du cache du navigateur), l'image
   d'avant figée par-dessus (`freezeFrame` : un `<canvas>` → `data:` JPEG, ~1280 px) jusqu'à la première image de la
   nouvelle séance, la pause gardée si l'on était en pause. Ni commandes remontées (la clé de l'élément ne change pas),
   ni sous-titres perdus (les `<track>` restent, leurs modes reposés à `loadeddata`). La ligne `audio` part quand
   l'horloge repart : `tookMs` (du geste), `pictureMs` (adresse → image), `frozen`, `first` (pourquoi `audioTracks`
   n'a pas suffi), `processing` (copiée, ou convertie et vers quoi) ;
3. une erreur avant l'image de la réouverture : la ligne `audio` `applied: false`, puis la règle d'après l'image
   (`recover` : un élément neuf, sur la nouvelle piste ; le lecteur serveur au-delà de trois réouvertures).
Le rechargement de la page n'est plus employé pour changer de piste ; une piste non servie passe toujours au lecteur
serveur.

**Pourquoi.** La forme d'avant (formats 1 à 4) suivait les exemples d'Apple — un groupe par codec, une variante par
groupe — sans ce qui la rend juste : Apple met **chaque langue dans chaque groupe** (« Create one audio group for
each pair of codec and channel count. Each group needs to have every language in it. », annexe « Audio rendition
groups and variants » de la HLS Authoring Specification for Apple Devices), et RFC 8216 §4.3.4.1.1 l'exige (« each
Group of the same TYPE MUST have the same set of members »). Chez nous, la VF était en AC-3 et la VO en E-AC-3 :
changer de langue, c'était changer de variante, et Apple écrit que son lecteur, en général, ne passe pas d'un codec
audio à l'autre (« Generally speaking, the player doesn't switch between audio codecs », même annexe). Safari
annonçait pourtant les pistes des deux groupes dans `audioTracks` (journal de `/lumen-test`, *American Housewife*,
AC-3 2.0 + E-AC-3 5.1, 16/11) : l'allumer était une question sans réponse documentée. Un groupe unique est conforme
(rfc8216bis §4.4.6.2 : le `CODECS` d'une variante liste « every media format in any of the renditions specified by
the AUDIO attribute ») et fait du changement de langue ce qu'il est entre deux pistes du même codec : un changement
de rendu, mesuré à 1,6–1,9 s (§180). Recensement (16/11/2026) : **15 % des fichiers** ont des pistes de plusieurs
codecs — AC-3 + E-AC-3 702, AAC + AC-3 260, AC-3 + DTS 222 (le DTS converti en E-AC-3), AAC + E-AC-3 119.
La réouverture remplace le rechargement de la page : WebKit ouvre bien une seconde séance HLS dans la même page sur
ce chemin (`recover` et `/lumen-test`, des dizaines d'éléments par page) — la règle du lecteur serveur (CLAUDE.md,
« The WebKit reload in `changeAudio` ») vaut pour le HLS de Jellyfin. Le même élément plutôt qu'un neuf : rien à
remonter. La vérification d'`applied` couvre aussi un défaut d'iOS 26 rapporté sur le forum d'Apple (fil 818465 : la
sélection d'une piste revient à la piste DEFAULT).

**À trancher sur l'iPhone.** La passe « Changement de codec » de `/lumen-test` (`CODEC_SERIES`, ~8 min) joue quatre
titres à pistes de codecs différents sous la règle et sous l'ancienne forme (`?groupes=codec`, `perCodecGroups`) et
fait le tour des pistes par `audioTracks` : reprise, `applied`, élément rechargé par Safari. Si un codec refuse de
s'allumer dans le groupe unique, la réouverture le rattrape (≈ une première image, ~0,5 à 1 s) ; si le groupe unique
gênait l'ouverture, le repli d'avant l'image (§180) le dirait (`fallback` `to: natif`, `seen`).

**Porteurs.** `src/lib/lumenServer/playlists.ts` (`masterPlaylist`, `perCodecGroups`), `format.ts` (version 5),
`serve.ts` (`?groupes=codec`), `src/components/player/lumen/LumenServerHost.tsx` (`changeAudio`, `reopenForAudio`,
`freezeFrame`, `PendingAudio`), `lumenLog.ts` (`LumenAudioVia`, `lumenAudioFields`), `lumenOpening.ts`
(`processingOf`), `src/components/lumenTest/` (`CODEC_SERIES`, `groups`), `testReport.ts`. **Tests.**
`lumenServer-playlists.test.ts` (groupe unique, liste identique à un seul codec, l'essai), `LumenServerHost.test.tsx`
(réouverture sur le même élément, `prepare` avant, `audioTracks` sans effet, échec avant l'image),
`lumen-journal.test.ts`, `lumenServer-routes.test.ts` et `lumenServer-conversion-routes.test.ts` (format 5).

**Différent exprès.**
- **Une seule variante** : plus de choix de groupe par le lecteur selon le codec. Tous les appareils visés (iPhone,
  iPad, Mac, Apple TV) décodent AC-3, E-AC-3, AAC et FLAC ; un codec qu'un appareil ne saurait pas lire ferait refuser
  la variante entière — le repli d'avant l'image le rattrape.
- **Le 5.1 et le 2.0 dans le même groupe** : Apple déconseille de changer de nombre de canaux *pendant* la lecture
  (même annexe) pour la sélection automatique ; ici, c'est le spectateur qui le demande.
- **Pas de banc WebKit Linux** pour la réouverture : le HLS de WebKitGTK passe par GStreamer, pas par AVFoundation —
  sa mesure ne dirait rien de Safari ; c'est la passe de `/lumen-test` qui la mesure.

## 186. AirPlay sur Lumen serveur : le laissez-passer d'une Apple TV dans le chemin, sa propre clé, sa portée signée (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** L'élément de `LumenServerHost` porte, dès l'ouverture, l'adresse de la liste maître munie d'un laissez-passer
dans le chemin — `/api/lumen/{titre}/{version}/{lecture}/tv.{jeton}/master.m3u8?audio=N` — demandée par le lecteur à
l'éligibilité (`?tv=1` ; le banc `/lumen-test` n'en demande pas). Les listes n'ont que des URI relatives : l'Apple TV
résout `v.m3u8`, `init-v.mp4`, `v/12.m4s` sous `…/tv.{jeton}/` et reporte le jeton d'elle-même (rfc8216bis §4.1), sans
une ligne réécrite. `x-webkit-airplay="allow"` ; « Diffuser » ouvre le sélecteur AirPlay de l'élément dans le geste
(`webkitShowPlaybackTargetPicker`), et `useCastRoute` (celle du lecteur serveur, `castSession: false`) écrit la route
établie et sa fin (`cast`, `fallback` `cast: true`). Pendant la route, §24 ne met pas le téléviseur en pause au retour
du téléphone.

**Le jeton** (`src/lib/lumenServer/tvPass.ts`) : les bornes de `castToken` (un titre, la session vivante — il meurt
avec elle —, six heures) et trois de plus : **sa propre clé** (dérivée de `SESSION_SECRET` avec le préfixe
`lumen-tv:`, si bien qu'un `castToken` n'ouvre pas Lumen serveur et qu'un laissez-passer Lumen n'ouvre pas le flux
Jellyfin), **sa portée signée** (`k: "lumen"`) et **le rôle** (`r: "admin"` — signé pour un administrateur seulement,
revérifié), plus **la lecture** (`s`). Le proxy le pose avant la session (`lumenTvPassFor`, comme `castPassFor` :
`ADMIN_ONLY_READS` ne le couvre donc pas), en GET et sous la forme exacte `…/{s}/tv.{jeton}/{nom}` seulement ; la route
le revérifie avec la même fonction **avant** tout accès au fichier. Une requête qui porte un cookie (la page) répond
**en plus** au contrôle ordinaire (`lumenAccess`, `assertVisible`) : le jeton ne prête jamais ses droits à une autre
session — un compte ordinaire ou un lien de partage qui aurait recopié l'adresse reste refusé. Refusé : 401, jamais
403/404/400 (CrowdSec, `http-probing`). `eligibility`, `prepare`, `pistes`, `chrono` n'acceptent aucun jeton.

**La position** : chaque segment **vidéo** servi à une requête sans cookie munie d'un laissez-passer va au relais
(`castProgressRelay().noteCastPosition`, début du segment lu dans l'index), qui la rapporte à Jellyfin pour ce compte
quand la page s'est tue (§64 : marge de 30 s, un rapport toutes les 30 s, l'arrêt après 90 s de silence) ; ses lignes
portent `player: "lumen-serveur"`. `noteCastSegment` (flux Jellyfin) passe désormais par la même méthode, inchangé.

**Pourquoi.** AirPlay depuis une `<video>` ne diffuse pas l'image : Safari tend l'adresse, et l'Apple TV va chercher le
flux elle-même, sans cookie (castToken.ts). Avant, « Diffuser » passait au lecteur serveur — un transcodage Jellyfin
quand l'Apple TV lit nativement le remux. Le jeton dans le chemin évite de réécrire chaque liste (2-serveur.md §2.3).
La portée signée et la clé à part répondent au risque 1 de 2-serveur.md §2.5 : un laissez-passer passe au proxy avant
le rôle.

**Différent exprès.**
- **Les sous-titres ne vont pas au téléviseur** par ce chemin (des `<track>` de la page, pas des rendus de la liste
  maître) : avec un sous-titre affiché, « Diffuser » passe au lecteur serveur comme avant, qui les porte. Une route
  AirPlay prise depuis le centre de contrôle avec un sous-titre affiché le laisse sur le téléphone seulement.
  **Remplacé par §191** pour un sous-titre de texte : il va au téléviseur dans le flux (`?st=`), sans changer de lecteur.
- **Le jeton est dans l'adresse de la page aussi** : la même `src` sert l'élément et le téléviseur (le bouton AirPlay
  tend la `src` courante), comme l'adresse du lecteur serveur porte `castToken`. Il finit dans les journaux d'accès du
  relais inverse : c'est pour cela qu'il meurt avec la session et ne vaut que pour un titre et une lecture.
- **Aucun CORS** : AirPlay n'en a pas besoin (Chromecast est sans objet sur WebKit).

**Porteurs.** `tvPass.ts` (`signLumenTvPass`, `verifyLumenTvPass`, `lumenTvAddressOf`, `lumenTvPassFor`,
`withLumenTvPass`), `service.ts` (`lumenVerdict`, `tv`), la route `eligibility` (`tv=1`, l'essai multiplexé garde le
jeton), `serve.ts` (`tvSessionOf`, `television`), `src/proxy.ts`, `castProgress.ts` (`noteCastPosition`, `player`),
`LumenServerHost.tsx` (`requestCast`, `useCastRoute`, `castActive`). **Tests.** `lumenServer-tvPass.test.ts` (autre
titre, autre lecture, échu, session close, sans portée, autre portée, rôle share, `castToken` contre Lumen et
l'inverse, signature et charge altérées, la forme de l'adresse), `lumenServer-routes.test.ts` (sans cookie : tout se
lit, la position est rapportée pour la vidéo seulement ; refus en 401 ; ni éligibilité ni préparation ; un lien de
partage ou un compte ordinaire avec l'adresse de l'administrateur : 403 ; la garde de la suite), `lumenServer-proxy.test.ts`,
`LumenServerHost.test.tsx`.

## 187. « Générer des sous-titres » dans Lumen serveur : la génération du lecteur natif, ses lignes par le calque, puis un `<track>` (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** `useLumenSubtitleGeneration` (`src/components/player/lumen/`) branche sur cet hôte l'objet du lecteur natif,
`SubtitleGeneration` (§70), sans rien y changer : options, demande avec la position, sondage de la piste active, messages
d'état (« Préparation des sous-titres… »), erreurs dites en passant (`NativeWarning`), bascule finale. Le menu est celui
du lecteur natif (`generationMenu` : les langues qu'on peut encore demander, les générations à reprendre, les entrées
temporaires avec leur avancement), avec les fichiers à côté du film de la description Jellyfin (`externalSubtitles`).
**L'affichage** est la seule différence : pendant la génération il n'y a pas de fichier à donner à Safari, donc les
lignes reçues sont montrées par le calque de sous-titres de la page (`SubtitleLayer`, celui des deux sous-titres) à
l'instant de l'élément (`timeupdate`, sauts, chaque sondage), les `<track>` éteints. Quand Jellyfin présente le fichier,
la liste des sous-titres est relue (`/api/lumen/{id}/pistes`) et la piste générée — index `-1 − id` de la description,
ou l'adresse du repli du serveur — devient un `<track>` comme les autres, choisie à la place de l'entrée temporaire
(ligne `subtitle-gen` `piste-finale`). Ni banc, ni scène : la génération n'est pas ouverte, comme dans le lecteur natif.

**Pourquoi le calque plutôt qu'une piste de texte construite en JavaScript** (`addTextTrack` + `VTTCue`) : les lignes
arrivent par morceaux et dans le désordre (le serveur traduit d'abord autour de la tête) ; les tenir à jour dans une
piste du navigateur demanderait de rejouer la logique de `GeneratedCues` (lignes retraduites, trous « pas encore
faits »), et le calque est déjà celui des deux sous-titres. Le plein écran de cet hôte est celui du conteneur
(`requestFullscreen`), pas celui de l'élément : le calque y reste visible.

**Porteurs.** `useLumenSubtitleGeneration.ts`, `LumenServerHost.tsx` (`refreshSubtitleTracks`, `generationMenuProps`,
le calque). **Tests.** `LumenServerHost.test.tsx` (le menu, l'entrée choisie, la ligne au calque).

## 188. Lumen serveur : l'ajustement aux bandes noires sur l'élément ; « Améliorer les dialogues » rendu au lecteur actuel (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Bandes noires.** `useFrameFit` (§59, la mesure par trickplay du lecteur natif) est posé sur l'élément de
`LumenServerHost` exactement comme dans le lecteur natif : deux cadres autour de l'image (l'extérieur coupe, l'intérieur
porte la transformation), l'interrupteur dans les commandes seulement s'il y a un agrandissement à défaire, rien dans le
mini-lecteur. L'image figée d'une réouverture (§185) est dans le même cadre : elle suit l'agrandissement.

**« Améliorer les dialogues » : aucune des deux voies n'est faite, et le réglage rend la lecture au lecteur actuel.**
- **Côté client, Web Audio sur l'élément HLS natif** : écarté. La sonde 8.39.0 (§68) a montré que WebKit ne fait pas
  passer le son d'un élément ManagedMediaSource dans `createMediaElementSource` sur iPhone (contexte `running`, niveaux
  à −∞) ; pour une source HLS native, WebKit route le son par AVPlayer, hors de la page, et les rapports publics vont
  dans le même sens (silence sur iOS). Même là où cela marcherait, le son passerait par un contexte Web Audio que
  Safari suspend en arrière-plan et à l'écran verrouillé — précisément ce que Lumen serveur est venu régler — et
  AirPlay enverrait le son brut au téléviseur. Rien à gagner qui vaille ces risques.
- **Côté serveur, une piste convertie avec le traitement** : possible, pas maintenant. Le traitement validé à l'oreille
  est `DialogueEnhancer` (TypeScript, v2), pas un filtre ffmpeg : il faudrait soit le récrire en filtres ffmpeg (un
  autre son que celui validé), soit un aller-retour ffmpeg → Node → ffmpeg par segment ; il faudrait aussi convertir
  toutes les pistes copiées (95 % des lectures), et surtout ses niveleurs et détecteurs ont une mémoire de plusieurs
  secondes, alors qu'un segment de Lumen serveur doit être une fonction du fichier (§161 : les mêmes octets seul ou en
  continu) — un pré-roulement assez long pour que l'état converge, et la preuve octet par octet de chaque jointure,
  restent à faire. Coût réel : une semaine et un banc d'écoute ; gain : une fonction bêta.
- **Ce qui est fait, le plus simple et le plus sûr** : le menu de cet hôte propose « Améliorer les dialogues » comme le
  lecteur actuel ; le choisir retient le réglage de l'appareil (`writeDialogueMode`, le même) et rend la lecture au
  lecteur actuel à la position (`fallback` `to: natif`, `planned: true`, motif « améliorer les dialogues demandé »),
  qui applique le traitement ; et `lumenWanted` décline Lumen serveur tant que le réglage est allumé sur l'appareil.
  **Remplacé par §193** (même jour) : le serveur fait le traitement (`DialogueEnhancer` lui-même, pré-roulement de 6 s,
  jointures prouvées) ; le retour au lecteur actuel ne reste que lorsque le serveur ne peut pas le servir, et
  `lumenWanted` ne décline plus ce chemin pour le réglage.

**Porteurs.** `LumenServerHost.tsx` (`frameFitState`, `chooseDialogue`), `lumenServerChoice.ts` (`lumenWanted`,
`dialogue`). **Tests.** `LumenServerHost.test.tsx`, `lumen-aiguillage.test.ts`.

## 189. Le panneau technique et le journal de Lumen serveur : ce chemin dit comme tel, sans toucher aux autres (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Le panneau « Infos de lecture » de `LumenServerHost` est décrit par `describeLumenServerPlayback`
(`src/lib/lumenPanel.ts`, à part de `playbackPanel.ts`, dont les deux fonctions n'ont pas bougé), libellés sous
`player.info.lumen.*` dans les quatre langues : en tête « Remux serveur (HLS) » ; le fichier ; le son (la piste, son
codec, sa livraison — `processingOf` : copiée telle quelle ou convertie et vers quoi —, ses réparations §159) ; le remux
serveur (chemin, **version de format**, **découpe** `cra`, segments et cible, reprise, AirPlay, identifiant de lecture) ;
**ce que l'appareil a reçu** (segments vidéo et son, débit de réception, par Resource Timing — Safari y expose les
requêtes d'AVFoundation) ; **le relevé du serveur** pour cette lecture (segments servis, volume, construction moyenne et
pire, attente en file, son converti : fabriqués / mémoire / disque, 503/410/500), lu par
`GET /api/lumen/{id}/chrono?s=…&stats=1` (`lumenPlaybackFields`, administrateur, sans chronométrer la lecture) toutes
les 3 s tant que le panneau est ouvert ; et **les incidents** de la séance en notes (relances avant l'image,
réouvertures et leur motif, changements de piste et leur méthode, AirPlay établi et fini). Le rapport copiable masque le
jeton de l'adresse (`tv.…`).

**Le journal**, relu événement par événement : `start` (ouverture, relance), `opening` (première image), `seek` (chaque
saut, `advanceMs`), `audio` (chaque changement : `via` `audioTracks` / `réouverture` / `refus`, `tookMs`, `pictureMs`,
`processing`), `cast` et `fallback` `cast: true` (AirPlay), `fallback` (`to`, `planned`, `seen` avant l'image), `rebuild`
(réouverture), `stall`, `error`, `stop`, `subtitle-gen`. La page d'activité les lisait déjà (`seances.ts` : séance
`lumen-serveur`, relances, casts, replis prévus) ; elle affiche désormais la méthode d'un changement de piste à côté de
son traitement (`parts.tsx`, `via` — absent des lignes des autres lecteurs, qui ne changent donc pas).

**Porteurs.** `lumenPanel.ts`, `LumenServerHost.tsx` (`panel`, `events`, `noteEvent`, la relève du relevé), la route
`chrono` (`stats=1`), `src/locales/*.json` (`player.info.lumen`), `parts.tsx`. **Tests.** `lumen-panneau.test.ts` (chaque
libellé dans les quatre langues, ce que le panneau dit), `lumenServer-trials.test.ts` (`stats=1`).

## 190. Lumen serveur : les sous-titres dessinés par la page, les `<track>` en `hidden`, le décalage tenu par l'hôte (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Dans `LumenServerHost`, aucun `<track>` n'est plus en `showing` : Safari les dessinait lui-même, collés au
bas de l'image, dans son style, sous les commandes. Les `<track>` (posés après la première image de l'élément, §180 —
sinon code 4) ne font que charger les répliques, en `hidden` pour la piste montrée et `disabled` pour les autres ; la
page lit la réplique et l'écrit dans `SubtitleLayer`, avec `subtitleStyleStore` et `chromeEdges` (la rangée écartée des
commandes affichées) — exactement le rendu du lecteur natif. Une voie principale (la piste choisie, ou l'aide d'un
passage rejoué §150 le temps du passage) et une seconde (§87) ; une génération en cours garde sa ligne (§187). Les
décalages du menu (principal et second) sont tenus par l'hôte (`subtitleOffset`, `secondSubtitle.offset` sur
`PlayerControls`) et appliqués à la recherche (`cueLookupTime`, horloge de l'élément, échelle 1 : la correction d'une
piste recalée, §141, est déjà dans le WebVTT par `&sync=`) ; `PlayerControls.shiftCues` ne touche donc plus aux
répliques de ce chemin. Remis à zéro au changement de piste, comme le lecteur natif. La lecture d'une piste de texte du
navigateur à un instant donné a sa fonction (`textTrackTextAt` / `textTrackCues`) : nettoyage de `useServerDualSubtitles`
(`stripSubtitleMarkup` + `trim`) et recherche des sous-titres en mémoire (`cueTextAt`, chevauchements compris) — aucune
règle de plus ; `activeCues` ne convient pas, il ne connaît que l'instant de l'élément.

**Ce qui diffère exprès.** Le lecteur serveur (`PlayerHost`, `useServerDualSubtitles`) laisse toujours le navigateur
dessiner un sous-titre seul : ses empreintes ne bougent pas. AirPlay inchangé (§186) : avec un sous-titre choisi,
« Diffuser » passe au lecteur serveur (depuis §191, un sous-titre de texte va au téléviseur dans le flux). Le mini-lecteur ne montre aucun sous-titre (il n'y a plus de dessin de Safari).

**Porteurs.** `useLumenSubtitleLines.ts` (modes, lignes, relecture à la prochaine borne quand le décalage rend
`cuechange` muet), `src/lib/textTrackCues.ts`, `LumenServerHost.tsx` (`primaryLane`, `secondLane`, décalages, calque),
`useLumenSubtitleGeneration.ts` (`offset`). **Tests.** `textTrackCues.test.ts`, `LumenServerHost.test.tsx` (« les sous-titres par le calque de la
page »).

## 191. AirPlay sur Lumen serveur avec sous-titres : un rendu WebVTT dans la liste maître, demandé par `?st=` pendant la diffusion seulement (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Le sous-titre choisi sur le téléphone va au téléviseur **dans le flux HLS** : la liste maître demandée avec
`?st=<index Jellyfin>` gagne **un seul** rendu `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs"` — LANGUAGE, NAME
(`trackLabel.ts`, l'étiquette des menus), DEFAULT=YES, AUTOSELECT=YES, FORCED=YES pour un forcé, les CHARACTERISTICS
d'Apple pour des sous-titres pour malentendants, URI relative — et `SUBTITLES="subs"` sur chaque variante ; le reste
de la liste est celui de la règle, octet pour octet (`withSubtitleRendition`, une transformation de texte à part de
`masterPlaylist`). Sa liste média (`s{index}h{empreinte}.m3u8`) a les EXTINF et la durée cible de la vidéo ; chaque
segment `s{index}h{empreinte}/{n}.vtt` est un WebVTT : `X-TIMESTAMP-MAP=MPEGTS:round(D × 90 000),LOCAL:00:00:00.000`,
puis chaque réplique qui recoupe le segment, entière et avec ses instants d'origine — une réplique à cheval est dans
les deux segments, à l'identique. Les répliques viennent du WebVTT que Jellyfin tire de la piste (la conversion de la
route des sous-titres), synchro §141 appliquée par `rewriteVttTimes`. Texte seulement (SRT, ASS, WebVTT, mov_text) :
une piste en images n'est jamais un rendu.

**Dans l'hôte** (`LumenServerHost`, `castSubtitles.ts`) : « Diffuser » avec un sous-titre de texte reste sur ce chemin
(le sélecteur AirPlay, comme sans sous-titre) ; dès la route établie (bouton ou centre de contrôle), la liste est
rouverte **sur le même élément**, à la position, avec `?st=<index>` (`reopenForCastSubtitle`) ; les `<track>` de la
page sont retirés avant que l'adresse ne soit posée et reviennent à l'image ; changer de sous-titre pendant la
diffusion rouvre avec le nouveau `st`, le retirer rouvre sans. Les pistes du flux sont en `showing` pendant une
diffusion qui en porte une (la sélection du lecteur de WebKit, qu'AirPlay transmet), `disabled` partout ailleurs
(`applyInbandModes`) ; le calque de la page se tait pendant que le téléviseur dessine. Une génération en cours (sans
fichier) ou un navigateur sans sélecteur AirPlay : le lecteur serveur, comme avant (§186). Deux sous-titres : le
téléviseur montre le principal.

**Pourquoi `?st=` pendant la diffusion seulement**, et pas un groupe de sous-titres toujours dans la liste : dans la
page, sur l'iPhone, rien n'a encore prouvé qu'un rendu de sous-titres ne fait pas refuser l'élément (code 4) comme les
`<track>` posés avec l'adresse (b8e3682d, §190), ni que Safari ne le dessine pas de lui-même sous notre calque
(DEFAULT=YES, ou un forcé qu'AVFoundation montre d'office). Sans `st`, la liste maître est celle du format 5 à
l'octet près : la lecture sur le téléphone ne change pas. Le banc `/lumen-test` a un levier « sous-titres dans la
liste » (`?st=premier`) qui l'essaie dans la page et écrit `textTracks` (genre, langue, étiquette, mode) au journal.
**Pourquoi un seul rendu, DEFAULT=YES** : un récepteur AirPlay de téléviseur d'une autre marque n'a souvent pas de
menu de pistes (`castSubtitle.ts`) ; le téléviseur n'a rien à choisir, et dans la page la seule piste du flux est la
bonne, sans deviner un ordre. **Pourquoi les deux leviers** (DEFAULT=YES et `showing`) : AirPlay depuis une `<video>`
transmet l'adresse et la sélection du lecteur de WebKit ; lequel des deux l'Apple TV suit n'est pas documenté — l'un ou
l'autre suffit, l'appareil dira lequel.

**`X-TIMESTAMP-MAP`.** Les segments fMP4 présentent chaque échantillon à son instant du fichier plus le délai D
(`segment.ts` : `compositionOffset + delayUs`, `timestamp + delayUs` ; pas d'`elst` dans l'init), et les répliques de
Jellyfin sont datées sur le temps du fichier. Sans la balise, rfc8216bis dit que 0 des répliques vaut 0 du flux :
chaque réplique arriverait D (100 à 200 ms) trop tôt. La correspondance relie deux instants du flux, elle ne dépend
pas de l'horloge que le lecteur affiche.

**Sans état** (§155). Le nom d'un rendu porte l'index Jellyfin et une empreinte (FNV-1a) de la source, de la piste
(codec, langue, titre, drapeaux, chemin d'un fichier à côté), de la version de sa synchro et de
`LUMEN_SUBTITLE_REVISION` : une piste changée chez Jellyfin ou une synchro refaite est une autre adresse, l'ancienne
répond 410. `LUMEN_FORMAT_VERSION` passe à 6 (la liste maître sait une forme de plus) ; une règle de découpe des
sous-titres qui change fait monter `LUMEN_SUBTITLE_REVISION`, pas le format. Les segments WebVTT sont gardés une heure
(`private, max-age=3600`) et non `immutable` : leurs octets viennent de la conversion de Jellyfin.

**Accès et absences.** Rien ne change aux contrôles : le laissez-passer d'une Apple TV (§186, URI relatives : le jeton
s'hérite) ou la session de l'administrateur (`lumenAccess`, `assertVisible`), revérifiés par `serveLumenName` avant
tout. Jellyfin est lu avec le compte de la session (ou de l'administrateur du laissez-passer), comme
`/api/lumen/{id}/pistes`. Un nom qui ne désigne plus rien : 410 ; Jellyfin muet : 503 ; jamais 404 ni 400 (CrowdSec).
La liste maître ne refuse jamais pour les sous-titres : Jellyfin muet ou piste inconnue, elle part sans rendu et le dit
(`X-Lumen-Sous-Titres` : `rendu`, `absent`, `indisponible`). Les requêtes de sous-titres ne comptent pas au relevé de la
lecture (`requests`, image et son).

**Journal et panneau.** Une ligne `cast` par changement (`reason: "sous-titres au téléviseur"`, `subtitles` —
l'étiquette ou `"aucun"` —, `st`, `fromSt`, `tookMs`, `pictureMs`, `error` si la réouverture a échoué), en plus de
« diffusion établie » ; le panneau technique dit « Sous-titres au téléviseur » pendant AirPlay.

**Différent exprès.** Le lecteur serveur garde son incrustation (`castSubtitle.ts`) ; le lecteur natif et ses
empreintes ne bougent pas. Une adresse qui porte encore `st` après la fin d'une diffusion n'est pas rouverte : ses
pistes du flux restent éteintes, et une réouverture suivante (piste son) la garde.

**Porteurs.** `src/lib/lumenServer/subtitles.ts` (noms, ligne, liste, WebVTT, découpe, `timestampMap`),
`subtitleServe.ts` (Jellyfin, caches sur `globalThis`, réponses), `serve.ts` (aiguillage, `?st=` sur la liste maître),
`format.ts` (version 6), `playlists.ts` (`extinfSeconds` partagé), `castSubtitles.ts` et `LumenServerHost.tsx`
(`reopenForCastSubtitle`, `applyInbandModes`, `requestCast`), `useLumenSubtitleLines.ts` (modes des seuls `<track>`),
`lumenLog.ts` (`lumenCastSubtitleFields`), `lumenPanel.ts`, `LumenTest.tsx` / `autoSeries.ts` / `testReport.ts` (le
levier du banc). **Tests.** `lumenServer-subtitles.test.ts`, `lumen-cast-subtitles.test.ts`,
`lumenServer-routes.test.ts` (« les sous-titres dans la liste maître »), `LumenServerHost.test.tsx` (« le sous-titre
au téléviseur »).

## 192. Lumen serveur vers un Chromecast : l'émetteur décide par son option, le récepteur reçoit `cc.{jeton}` et du son en AAC (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Avec l'option d'appareil « Lecteur expérimental : remux serveur » allumée sur l'appareil **qui émet**, une
diffusion Chromecast (§64) charge sur le récepteur l'adresse Lumen serveur du titre au lieu du flux de Jellyfin, quel
que soit le lecteur de la page — Lumen serveur n'existe pas dans une page Chrome (§180), et le récepteur lit une adresse,
pas la page. Sans l'option, rien ne change (aucune requête de plus, aucun champ de plus au journal).
- **L'émetteur** (`ChromecastPlayer.start`) négocie toujours avec Jellyfin (pistes, sous-titres signés, séance de la
  reprise, adresse du repli), puis, si `lumenCastWanted` (l'option par `lumenChoiceFor`, ni banc, ni extrait, ni hors
  ligne), un sous-titre qui n'est pas en images et aucun échec sur ce titre, demande `eligibility?cast=1` (la piste par
  son rang, `matroskaNumberOf`) et charge l'adresse absolue rendue. Un refus du serveur garde le flux de Jellyfin
  (`lumenDeclined` sur `start`). Un chargement refusé, 25 s sans image ou une erreur du récepteur : ligne `fallback`
  (`target: "chromecast"`, `player: "lumen-serveur"`, `path: "remux-serveur"`, `to: "jellyfin"`, `code`, `picture`),
  puis le flux de Jellyfin à la même position (`why: "ladder"`), pour le reste du titre ; un HEVC refusé avant l'image
  note le récepteur (`noteReceiverRefusedHevc`, en mémoire de la page) et les titres HEVC suivants demandent `hevc=0`.
- **Le jeton** (`tvPass.ts`) : la forme et les bornes de celui d'une Apple TV (§186), sous la portée signée `lumen-cc`
  et le préfixe `cc.` — un jeton AirPlay n'ouvre pas l'adresse Chromecast, ni l'inverse. Le proxy laisse passer le GET
  (`lumenCastPassFor`) et l'`OPTIONS` (`lumenCastPreflightFor`) ; la route revérifie (`serveLumenName`,
  `serveLumenPreflight`). Toute réponse sans cookie à ce jeton porte le CORS de §64 (`withCastCors`), erreurs comprises ;
  un jeton refusé : 401 sans CORS.
- **Ce qui est servi** (`castView`, `castMasterPlaylist`) : la vidéo telle quelle (H.264 Baseline à High, HEVC, DV 8 par
  sa base ; High 10/4:2:2/4:4:4 et `dvh1` refusés) ; le son **en AAC** — un AAC copié (`a{N}`, les octets de la page),
  le reste (DTS, TrueHD, Opus, MP2/MP3, **AC-3, E-AC-3**) converti en **AAC-LC stéréo 192 kb/s** (`TARGET_CAST_AAC`) sous
  `LUMEN_AUDIO_CONVERT`, refusé sans elle ; une liste maître à **une seule piste son**, sans `SUPPLEMENTAL-CODECS`.
- **La grille de l'AAC** (`AAC_GRID`) : trame 1 024, délai 1 024, 3 + 3 trames, échelle 48 000. **Un segment par
  conversion**, toujours (`leadPlan`, garde dans `convertRange`) : l'encodeur AAC de FFmpeg a un état, deux fenêtres ne
  donnent aucune trame identique.

**Pourquoi.** Google ne cite l'AC-3/E-AC-3 qu'en « passthrough » ; le récepteur de Jellyfin n'annonce que `aac` pour du
HLS fMP4 (MediaSource les refuse) ; §122 a vu un E-AC-3 copié accepté sans jamais lire. L'AAC est le seul son que tous
les modèles décodent. La vidéo, elle, est remultiplexée sans perte au lieu d'un H.264 1080p transcodé par Jellyfin
(§64 : 8 bits, SDR, 1080p) — un 4K HEVC HDR va tel quel à un récepteur qui le lit. L'essai HEVC plutôt qu'une liste de
modèles : le kit ne dit pas le modèle, et le repli d'avant l'image ne coûte qu'un chargement.

**Mesuré** (17/11/2026, le ffmpeg de l'image, signal synthétique) : délai de l'encodeur AAC 1 024 ; 0 trame identique
sur 16 entre deux fenêtres décalées ; jointure de deux segments faits séparément à −26/−30 dB d'un encodage continu avec
trois pré-roulements (−17/−20 dB avec deux), l'ordre de l'écart entre deux encodages du même son ; l'AC-3 se décode par
l'entrée `eac3` de la chaîne (`dolby`). Rien sur un vrai récepteur : le protocole est dans `docs/archives/lumen-serveur/README.md`,
« Étape 4c ».

**Différent exprès.**
- **`LUMEN_FORMAT_VERSION` inchangé** : aucune adresse ni aucun octet de la page ou d'AirPlay ne bouge ; la vue du
  récepteur se calcule à la requête depuis l'index (les faits `dolby` d'une AC-3/E-AC-3 depuis sa première trame
  gardée) ; l'AAC a ses propres noms (`a{N}x{cid}`, un autre `cid` que l'E-AC-3) et ses propres clés de cache.
- **Jamais d'AAC pour la page ni pour une Apple TV** : la décision « E-AC-3 partout » de §161 tient ; l'AAC n'existe que
  sous `cc.`.
- **Stéréo seulement** : le lecteur de Google préfère deux canaux ; l'échelle de §122 était déjà « AAC stéréo ». Le repli
  suit `fold`.
- **Les sous-titres restent ceux de Jellyfin** (WebVTT à côté, `castToken`) : non recalés du délai D de §155 — à vérifier
  sur un récepteur.
- **Le refus d'un fichier Chromecast compte comme un repli** au panneau Activité (`isCast` l'exclut : `path:
  "remux-serveur"` + `to: "jellyfin"`), alors que la ligne porte `cast: true`.

**Porteurs.** `src/lib/chromecast/lumenCast.ts`, `ChromecastPlayer.tsx` (`lumenFallback`, `withLumen`), `tvPass.ts`,
`serve.ts`, la route `[...name]` (`OPTIONS`), `eligibility` (`cast`, `hevc`), `service.ts` (`lumenIndexOf` `view`,
`lumenVerdict` `cast`, `castVideo`), `audio/view.ts` (`castView`, `castVideoRefusal`, `castVideoFamily`),
`audio/convertGrid.ts` (`TARGET_CAST_AAC`, `AAC_GRID`, `gridOf`, `frameTiming`, le repli stéréo), `audio/ffmpeg.ts`
(`splitAdtsFrames`, `encoderArgs`, `AAC_LC_STEREO_48K`, la détection), `audio/convert.ts`, `audio/conversion.ts`
(`leadPlan`), `audio/convertSource.ts` (`cast`), `playlists.ts` (`castMasterPlaylist`), `proxy.ts`, `serverPlayerLog.ts`
(`lumenSession`), `activity/seances.ts`, `src/locales/*.json` (`lumenServerSafariOnly`). **Tests.**
`lumenServer-chromecast.test.ts`, `ChromecastPlayer-lumen.test.tsx`, `activity-lumen-chromecast.test.ts` ; les
empreintes du lecteur, inchangées.

## 193. « Améliorer les dialogues » dans Lumen serveur : `DialogueEnhancer` lui-même, côté serveur, segment par segment depuis son pré-roulement (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Quand la conversion du son est permise à la requête (`LUMEN_AUDIO_CONVERT`, ffmpeg conforme — le contexte
de §161), chaque piste servie qui se décode ici a deux rendus de plus, « Améliorer » (`a{N}d1x{cid}`) et « Améliorer
davantage » (`a{N}d2x{cid}`) : la piste décodée par le ffmpeg de l'image, repliée par `panFor` (la règle de `fold`),
**traitée par `DialogueEnhancer` (`dialogueEnhance.ts`, la v2 de §68, le même code que le lecteur actuel)** dans un fil
de calcul (travail `dialogue`, deux fils à part), puis encodée en E-AC-3 vers la cible de §161 (640 kb/s 5.1, 256 kb/s
2.0). Une seconde liste maître, `master.m3u8?…&dialogue=on|strong`, sert chaque piste **par son rendu traité à la place
du sien** (même rang, même groupe, même nombre de rendus) ; une piste sans rendu traité y garde le sien.
- **Les pistes** (`dialogueSourceOf`, `withDialogue` dans `audio/view.ts`) : les pistes converties (DTS, TrueHD, Opus,
  MP2/MP3, leurs faits de §161) et les AC-3/E-AC-3 copiées (leurs faits tirés de l'index : premier bloc, sa trame, la fin
  d'une piste courte — la voie `dolby` du banc de §161, à 0 échantillon de la copie), si le binaire a les décodeurs
  `ac3`/`eac3` (`dolby` de la détection). **Pas** l'AAC, le FLAC, le PCM, le MP4, ni une E-AC-3 à sous-flux dépendant
  (la disposition décodée ne serait pas sûrement celle du conteneur). Le mono est traité en mono (la voix seule, comme
  le lecteur actuel), puis copié dans les deux canaux.
- **Le pré-roulement** (`DIALOGUE_PREROLL`, 6 s) : chaque segment est traité par un `DialogueEnhancer` **neuf** depuis
  6 s avant sa fenêtre d'encodeur, le pré-roulement jeté ; puis **encodé seul** (un ffmpeg par segment, la fenêtre de
  §161 : 2 trames devant, 3 derrière). Un segment ne dépend donc que du signal x sur [début − 6 s − pré-roulement du
  décodeur, fin) et de la force : une fonction du fichier, par construction, seul ou pris dans une tâche d'avance.
- **Le décodage** : partagé par les segments d'une tâche pour les décodeurs exacts au bit (DTS, TrueHD, Opus, MPEG en
  flottants) ; **un par segment pour l'AC-3/E-AC-3** (`decodeSharedAcrossSegments`) — le décodeur Dolby de FFmpeg tire
  un tramage pseudo-aléatoire (`dithflag`, un `av_lfg` semé à l'ouverture) dont l'état dépend de tout ce qu'il a décodé
  depuis son départ : au premier banc, 1 segment sur 6 identique entre l'avance et le segment seul ; 6 sur 6 depuis.
- **L'identité** (`dialogueConversionId`) : la conversion (`conversionId` : règles, cible, version et SHA-256 de
  ffmpeg), `LUMEN_DIALOGUE_VERSION`, la force et `process.versions.v8` (le traitement est du calcul flottant de V8). Une
  autre identité = 410. **`dialogueEnhance.ts` changé ⇒ monter `LUMEN_DIALOGUE_VERSION`** (un test garde son SHA-256).
- **`LUMEN_FORMAT_VERSION` ne monte pas** (reste 6) : rien n'est servi autrement à une adresse existante — la liste
  maître sans `?dialogue=`, les listes, inits et segments d'avant sont les mêmes à l'octet (un test le compare) ; seules
  des adresses neuves apparaissent, dont le `cid` porte tout ce qui en fixe les octets (§155).
- **La file** : un segment « dialogues » est une conversion (cache deux étages, `LUMEN_AUDIO_MAX_JOBS`, demande avant
  avance, budget de 8 s puis 503 `X-Lumen-Son: occupe`) ; une tâche tient une place et n'a qu'un ffmpeg à la fois ;
  l'avance par tâches de 30 s (`DIALOGUE_LEAD_TASK_US` : le PCM traverse Node). L'admission (§163) vaut pour une lecture
  copiée qui demande le traitement : refusée, le verdict reste `ok` sur la liste ordinaire avec
  `dialogue: { served: false, reason: "son-serveur-occupe" }`.
- **L'hôte** (`LumenServerHost`) : le réglage de l'appareil (`readDialogueMode`) est demandé au verdict d'ouverture
  (`&dialogue=`) ; servi, l'élément ouvre la liste traitée ; non servi (AAC, FLAC, option coupée, serveur occupé), le
  déclin d'avant l'image vers le lecteur actuel, qui le fait dans la page (`stage: "dialogues"`). `lumenWanted` ne
  décline plus ce chemin pour le réglage. En lecture, changer de force = la réouverture d'un changement de piste (§185 :
  même élément, image figée, `prepare` avant, avec `dialogue`) vers la liste du verdict ; couper = la liste sans
  `dialogue`, sans rien demander au serveur ; le serveur qui refuse = la règle de §188 (rendu au lecteur actuel). Une
  piste sans rendu traité choisie pendant que la liste traitée est posée est servie telle quelle, et le menu dit « Sans
  effet sur cette piste audio ». `recover` redemande la même force ; un serveur qui ne la sert plus rouvre la liste
  ordinaire (dit dans le panneau).
- **Le journal** : `start` porte `dialogue` (la force) et `dialogueBy: "serveur"` ; chaque ligne `audio` porte
  `dialogue` (la force servie après le changement ; un changement de force a `from` = `to`) et `processing` (« dialogues
  davantage par le serveur (A_DTS → E-AC-3 5.1) », « …, sans rendu « dialogues » ») ; le panneau dit la même livraison et
  l'incident (`player.info.lumen.eventDialogue`, quatre langues).

**Pourquoi le code du lecteur actuel et pas des filtres ffmpeg.** Le ffmpeg de l'image (`tools/ffmpeg-lumen/`) n'a que
31 filtres : ni `equalizer`, ni `acompressor`, ni `sidechaincompress` — en ajouter, c'est un autre binaire, donc une
autre identité pour tout le son converti. Et trois étapes n'ont pas d'équivalent filtre : le détecteur de parole
(énergie 300–3400 Hz contre pleine bande, lissée 40/450 ms) qui pilote le retrait du fond, le plafond du fond relatif au
niveau de la **voix mise en forme**, le niveleur qui ne fait que remonter une voix, coupé sous −62 dBFS. Une traduction
serait « un autre son que celui validé » (l'objection de §188). La correspondance, étape par étape : décodage → ffmpeg
(décodeur de §161) ; repli 7.1 → 5.1 et 3/4/5/7 canaux → L R C → `pan` de `panFor` (la règle de `fold`) ; égalisation
(plateau bas 150 Hz, cloches 1 kHz Q 0,8 et 3 kHz Q 0,9), gains fixes, niveleur, plafond 2:1 à −10 dBFS, détecteur,
retrait, fond relatif, compresseur du fond, deux limiteurs sous −1 dBFS → `DialogueEnhancer` tel quel, mêmes
`DIALOGUE_TUNING` ; encodage → l'E-AC-3 de §161. Coût : 18 ms de calcul par seconde de son, ~180 ms par segment de 4 s
avec ses 6 s de pré-roulement, dans un fil de calcul.

**Mesuré** (`lumen-dialogue-bench.spec.ts`, 17/11/2026, binaire de l'image, `--cpus 2`, X-Ray en pause, fichiers en
lecture seule ; *Interstellar* et *Tenet* DTS-HD MA 5.1 aux scènes de §68, *Braveheart* TrueHD 7.1 et VF E-AC-3, *Lost
in Translation* DTS, *American Housewife* AC-3 2.0 et 5.1, *House* E-AC-3, *JoJo* Opus 2.0, *L'Exorciste* E-AC-3 et
AC-3 mono ; 6 segments par piste, les deux forces) :
- **identité** : 6/6 segments identiques à l'octet entre l'avance et chaque segment fait seul, partout ; un segment
  refait, identique ;
- **jointures, avant l'encodeur**, contre un traitement continu parti 40 s plus tôt — écart maximal selon le
  pré-roulement : 1 s −16 à −118 dBFS, 2 s −19 à −150, 4 s −62 à −131, **6 s −100 à −175 dBFS** (5.1 : ≤ −144 ; stéréo
  et mono, où le niveleur pèse sur tout : −100 à −145) ; inaudible de très loin (le bruit de codage de l'E-AC-3 est à
  30–48 dB sous le signal) ;
- **après l'encodeur** : rapport signal/écart du décodé servi contre le traitement continu égal à celui d'un seul
  encodage continu (à 0,3 dB près ; 1,5 à 2 dB sur l'AC-3 d'*American Housewife*, où la référence continue a un autre
  tramage du décodeur) ; **rapport de clic** aux jointures (dérivée seconde ±2 ms contre les 100 ms voisines, canal des
  voix), servi contre l'encodage continu au même endroit : 0,99 à 1,24 — aucun clic ;
- **niveaux** (`astats`, RMS par canal) : le rendu servi = la chaîne du lecteur actuel sur le même PCM à ±0,01 dB (le LFE
  de scènes calmes, sous −85 dBFS, à ±0,5 dB : le codage) ; la voix remontée de −1,9 à +11 dB selon la scène et la
  force, faces et ambiances baissées (*Interstellar* 2:08:50 « davantage » : centre −17,1 → −15,7 dBFS, faces −13,5 →
  −23,5, LFE −15,0 → −32,9) ;
- **coût** : un segment seul 0,3 à 1,8 s (la lecture des blocs sur 10 s de son en fait l'essentiel ; TrueHD le plus
  cher), une tâche de 6 segments 1,3 à 9,6 s sous 2 cœurs. Le `prepare` d'ouverture et l'avance de 120 s le cachent.

**Différent exprès.**
- **Pas de rendus ajoutés à côté des autres dans la même liste** : le menu système de Safari (AirPlay, Lecture en cours)
  montrerait chaque piste deux fois, et `audioTracks` ne se relierait plus au menu de la page.
- **Une piste choisie sans rendu traité** est jouée telle quelle (« Sans effet »), alors que choisir la force sur elle
  rend la main au lecteur actuel (§188) : changer de langue ne doit pas faire changer de lecteur.
- **AirPlay** : le téléviseur reçoit la liste posée, donc le son traité — ce que la voie Web Audio écartée par §188 ne
  pouvait pas.
- `parseMasterAudio` relie désormais aussi les rendus `a{N}x{cid}` et `a{N}d…` au menu : une piste convertie (§161)
  peut changer par `audioTracks` au lieu de toujours rouvrir.

**Porteurs.** `src/lib/lumenServer/audio/dialogue.ts` (`DIALOGUE_PREROLL`, `enhanceWindow`, `LUMEN_DIALOGUE_VERSION`),
`convert.ts` (`convertDialogueRange`, `decodeSharedAcrossSegments`), `view.ts` (`withDialogue`, `dialogueSourceOf`,
`dialogueConversionId`, `dialogueTrackView`, `dialogueRendition`), `conversion.ts` (`DIALOGUE_LEAD_TASK_US`), `ffmpeg.ts`
(`dolby`), `jobs.ts`/`worker.ts`/`pool.ts` (travail `dialogue`, tampons transférés), `format.ts` (noms), `engine.ts`,
`playlists.ts`, `serve.ts`, `service.ts` (`lumenDialogueRun`, verdict, `masterAddress`), les routes `eligibility` et
`prepare`, `LumenServerHost.tsx` (`chooseDialogue`, `handBackForDialogue`, `servedDialogue`), `lumenOpening.ts`,
`lumenLog.ts`, `lumenServerChoice.ts`, `lumenSheetPrepare.ts`. **Tests.** `lumenServer-dialogues.test.ts`,
`lumenServer-dialogues-routes.test.ts`, `LumenServerHost.test.tsx` (« Améliorer les dialogues »),
`lumen-aiguillage.test.ts` ; les empreintes du lecteur, inchangées. **Banc.** `lumen-dialogue-bench.spec.ts` (sauté
sans `LUMEN_DIALOGUE_FILES` ni ffmpeg).

## 194. Les lecteurs et les options de Lumen serveur rangés dans Configuration → Lecture, chacune avec ses prérequis ; le débit annoncé au quart quand la connexion le permet (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Configuration → Lecture dit d'abord **qui est qui** (`PlayerRanges.tsx`, texte fixe) : le lecteur actuel
(remultiplexage sur l'appareil), le lecteur serveur (Jellyfin, le repli), Lumen serveur, sa conversion du son, sa version
allégée, le hors-ligne, la diffusion — et pour chacun ce qu'il demande au serveur (processeur seul, ffmpeg de l'image, GPU
Intel donné au conteneur, Jellyfin). Puis la carte du lecteur intégré, puis une section « Lumen serveur (expérimental) »
(`CONFIG_LAYOUT.lumenServer`) : **une carte par option déployable à part**, chacune avec son `prereqKey` (« Prérequis :
… », `SettingsGroupCard`) — l'interrupteur de l'installation `LUMEN_SERVER_ENABLED` (allumé par défaut : le comportement
d'avant), la conversion du son (§161), la version allégée (§195). Coupé, `lumenAccess` répond 409 `lumen-coupe` à toute
route `/api/lumen` (jamais 404, CrowdSec), l'hôte le prend pour un refus prévu et rend la lecture au lecteur actuel, et
l'option de l'appareil disparaît du Compte (`lumenServerAvailable` de `/api/config/public`, cachée seulement sur un
« non » explicite).

**Le débit annoncé au quart** (`?bw=bas`, `trials.ts`) devient la règle **quand la connexion le permet** (`lumenLink.ts`) :
le lien mesuré (Mb/s, segments de la lecture ou échantillon de 3 Mo tiré par la fiche, gardé dix minutes sur l'appareil)
vaut au moins 1,5 fois le débit moyen du film (`averageBps` du verdict). Sinon les vrais débits : la prudence de Safari
protège une connexion juste, et la version allégée a besoin de débits honnêtes pour que Safari choisisse la bonne.

**Pourquoi.** Victor (17/11/2026) : « segmenter les déploiements possibles, une catégorie d'option claire dans Lecture… pour
chacune bien définir les prérequis, GPU nécessaire ou pas, et bien définir les gammes de nos lecteurs » — une autre
installation doit savoir quoi allumer selon son matériel. Pour le débit : le banc « Attente de Safari » du même jour —
après un saut, image → lecture repartie de 4,1 à 1,2 s (*Ghosted*) et de 2,2 à 1,0 s (*Ted Lasso*) ; les segments de 2 s
n'apportaient rien seuls. Et la fiche mesure elle-même : sans elle, la première lecture d'une soirée — souvent la seule —
partait toujours aux vrais débits.

**Porteurs.** `configLayout.ts` (`lumenServer`, `prereqKey`), `SettingsGroupCard.tsx`, `ConfigurationSection.tsx`,
`PlayerRanges.tsx`, la page `parametres/lecture`, `schema.ts` + `config.ts` (`lumen.serverEnabled`), `lumenAccess`
(`service.ts`), `/api/config/public`, `PlayerAccountPanel.tsx` (`LumenServerRow`), `lumenLink.ts`, `lumenSheetPrepare.ts`,
`LumenServerHost.tsx` (`servedMaster`, `lowBandwidthRef`, mesure toutes les 10 s), ligne `start` (`linkMbps`, `bwBas`).
**Tests.** `config-layout.test.ts`, `lumen-link.test.ts`, `lumen-fiche-preparation.test.ts`, `LumenServerHost.test.tsx`.

## 195. La version allégée de Lumen serveur : des échelons réencodés par le iGPU, sur les mêmes segments, préparés avant que Safari ne bascule (17/11/2026)

> Archivé le 17/11/2026 avec Lumen serveur — voir §196.

**Règle.** Quand l'option `LUMEN_LIGHT` (audience, coupée par défaut) est ouverte au compte et que l'encodeur est là —
un ffmpeg vidéo avec VAAPI (`LUMEN_VIDEO_FFMPEG_PATH`, le ffmpeg vidéo minimal épinglé à `/usr/local/bin/ffmpeg-video` —
voir le complément « ffmpeg vidéo minimal » en fin de paragraphe —, distinct du ffmpeg épinglé
du son) et le iGPU donné au conteneur (`/dev/dri`, groupe `render`) —, la liste maître d'une source assez lourde annonce,
après la variante d'origine, un ou deux **échelons** : `l1` (au plus 1920×1080, 8 Mb/s en moyenne, 12 en crête en
10 bits ; 6/9 en 8 bits) et `l2` (au plus 1280×720, 3/4,5 ; 2,5/3,75). Un échelon n'existe que si la source pèse au moins
le double de sa moyenne (`RUNG_SOURCE_RATIO`), seulement pour un Matroska en HEVC ou H.264 (ce que le iGPU décode), jamais
pour un récepteur Chromecast. Safari choisit seul la variante (ABR natif) et passe de l'une à l'autre à une frontière de
segment, sans couper.
- **Les mêmes segments** : le segment allégé `n` a exactement les images du segment d'origine `n`, aux mêmes instants
  (lus dans les `moof` de l'origine, `originTimes`), commence au même `tfdt` et finit là où l'origine finit. L'encodeur
  décode depuis la clé d'avant (`-ss` précis, `-seek_timestamp`) — les RASL d'une CRA en tête de segment sont décodées
  puis rendues, là où l'origine les laisse à Safari —, sans image B (l'ordre de décodage est celui de présentation), une
  seule IDR en tête, `-fps_mode passthrough`, et `-stats_enc_pre` dit l'instant de chaque image reçue : une image
  répétée, sautée ou décalée est une erreur (`segment-vide`), jamais un segment décalé.
- **HEVC partout**, `hvc1` : Main10 et PQ/HLG gardés pour une source HDR ou Dolby Vision (couche de base HDR10 ; le RPU ne
  survit pas au réencodage, ni `SUPPLEMENTAL-CODECS` dans la variante), Main en 8 bits sinon. Profil et niveau imposés
  (`-level` 123 et 93) : le `CODECS` annoncé est celui que l'init écrit (vérifié au banc). L'init vient d'un encodage
  d'une image (`hvcCFromParameterSets` depuis ses VPS/SPS/PPS), les paramètres restent aussi en bande à chaque IDR.
- **Débits honnêtes** : BANDWIDTH/AVERAGE-BANDWIDTH d'un échelon = ce que l'encodeur vise et ne dépasse pas, plus 768 kb/s
  de son (`LIGHT_AUDIO_ALLOWANCE_BPS`). `bw=bas` (§194) ne divise que la variante d'origine (`withMasterTrials`) : divisés,
  les échelons ne se distingueraient plus de l'origine.
- **L'identité** `cid` (règles `LIGHT_RULES_VERSION`, version de ffmpeg, pilote VAAPI, taille, débits, niveau, plage) est
  dans le nom (`l1x{cid}`) : un autre encodeur est une autre adresse. Pas de montée de `LUMEN_FORMAT_VERSION` : aucune
  adresse existante ne change d'octets, et sans échelon la liste maître est celle d'avant à l'octet près.
- **Préparer avant la coupure** : chaque segment allégé demandé fait encoder les 3 suivants (`PREFETCH_AHEAD`) ; la page
  mesure son lien (`lumenLink.ts`, les segments que Safari tire) et, sous 1,3 fois le débit moyen du film, demande au
  serveur de préparer l'échelon adapté à partir de sa position (`prepare` avec `light`, une fois par minute au plus) —
  quand Safari bascule, les segments sont là. Une lecture qui s'ouvre sur une connexion qu'on sait faible (mesure de
  moins de 10 min) démarre sur l'échelon adapté (`?lv=N`, listé d'abord : Safari prend la première variante), et remonte
  seule ensuite.
- **Bornes** : `LUMEN_LIGHT_MAX_JOBS` encodages à la fois (2 ; le iGPU sert aussi Jellyfin et X-Ray), une demande devant
  l'avance, l'avance en attente plafonnée à 8 (la plus ancienne cède et répond « occupé »), cache en mémoire
  (`LUMEN_LIGHT_RAM_MB`) et sur le disque (`DATA_DIR/lumen-light`, `LUMEN_LIGHT_CACHE_GB`, le moins récemment lu évincé).
  Encodeur absent ou en échec : 503 « occupé », jamais 404/400 (CrowdSec) ; un nom d'échelon inconnu : 410.

**Pourquoi.** Lumen serveur sert le fichier tel quel : sur une connexion plus lente que le film, Safari s'arrête, et le
lecteur actuel a pour ce cas le passage à un transcodage Jellyfin (§78) — une coupure, une autre adresse. Réencoder au
fil de la lecture par le iGPU, sur les frontières de l'origine, donne à Safari ce qu'il sait faire de lui-même : changer
de variante sans interruption. **Mesuré le 17/11/2026** (iGPU UHD 630, VAAPI, pilote iHD 26.2.1, FFmpeg 8.1.3, X-Ray en
marche) : un segment de 4 à 7 s s'encode en 1,4 à 4,8 s (deux à la fois), ~1,3 à 3 fois le temps réel ; l'init en 0,2 à
0,5 s. Le banc `lumen-light-bench.spec.ts` sur *Ghosted* (4K DV, 6,6 Mb/s → `l2` seul), *Tron : Ares* (4K HDR10,
25,9 Mb/s → `l1` 1920×804 et `l2` 1280×536 en Main10 PQ) et *Meurs un autre jour* (4K SDR, 16,2 Mb/s → 1920×816 et
1280×544 en Main) : trois segments consécutifs par échelon, mêmes pts que l'origine, décodés sans une erreur, une IDR par
segment, HDR gardé, `CODECS` = l'init, luminance moyenne égale à ±0,4, et les variations image à image collent au
décalage 0 (écart 0,01 à 0,07) bien mieux qu'à ±1 image (0,08 à 1,4). Deux pièges trouvés en route et fermés : sans
`-fps_mode passthrough`, ffmpeg répétait la première image (96 images pour 96 ms) ; `-stats_enc_pre /dev/stderr` échoue
sous Node (une socket, ENXIO) — `pipe:2`.

**Ce qui diffère exprès.** Pas de version allégée pour un MP4 (ses listes d'édition décalent les instants que ffmpeg
reçoit), ni pour l'AV1 ou le VP9 (le iGPU ne les décode pas). La bascule en cours de lecture ne se provoque pas depuis
la page de banc : la passe « Version allégée » sert chaque échelon seul (`?light=seul1|seul2`) ; la bascule se lit au
journal des vraies séances (`stop` : `quality`, `qualitySwitches`, `lightPrepares` ; `srv.l1`, `srv.l2`,
`srv.lightBuilt`, `srv.lightMaxMs`). Un segment demandé avant d'être prêt coûte son encodage (2 à 5 s) : c'est ce que
l'avance et la préparation par la page évitent.

**Porteurs.** `src/lib/lumenServer/light/` : `rungs.ts` (`lightRungs`, `RUNG_SHAPES`, `LIGHT_RULES_VERSION`),
`encoder.ts` (`detectLightEncoder`, `encodeArgs`, `runEncoder`), `bitstream.ts` (Annex B, `hvcCFromParameterSets`,
`originTimes`), `segment.ts` (`lightSegment`, `lightInit`), `service.ts` (cache, file, `prefetch`, `lightSegmentFor`,
`lightInitFor`), `view.ts` (`withLight`, `lumenLightContext`) ; `format.ts` (rendu `light`, `LumenLightRung`),
`engine.ts`, `playlists.ts` (`lightVariant`, `MasterOptions.light`), `trials.ts` (`bw=bas` sur l'origine seule),
`serve.ts` (`lightOrder`, `originOf`), `service.ts` (verdict `light`), `playbackStats.ts` (`noteLight`), la route
`prepare` (`light`), `/api/admin/lumen-light` ; côté page `lumenLink.ts` (`lightRungFor`, `withLightFirst`),
`lumenQuality.ts`, `LumenServerHost.tsx` ; `LumenLightStatus.tsx` ; réglages `LUMEN_LIGHT*` (`config.ts`, `schema.ts`,
`configLayout.ts`) ; `Dockerfile` (`apk add ffmpeg intel-media-driver`). **Déploiement** : `devices: ["/dev/dri:/dev/dri"]`
et `group_add: ["<gid de render>"]` (993 ici) sur le service de l'application. **Tests.** `lumenServer-light.test.ts`,
`lumenServer-light-service.test.ts`, `lumenServer-trials.test.ts` (`bw=bas`), `lumen-test-auto.test.ts` (passe),
`config-layout.test.ts` ; les empreintes du lecteur, inchangées. **Banc.** `lumen-light-bench.spec.ts` (sauté sans
`LIGHT_FILE` ; un conteneur jetable avec le iGPU).

**Complément du 17/11/2026 (soir) — des options sans ambiguïté avec Lumen client.** Victor : « les options doivent être
claires sur leurs usages et leurs prérequis, sinon c'est ambigu avec les capacités côté client ». Le lecteur actuel
s'appelle désormais **Lumen client** dans la Configuration, et chaque carte de la section dit, dans cet ordre : à quel
lecteur elle s'applique (« Seulement pour Lumen serveur »), ce qu'elle fait, ce qui se passe coupée, et ce que fait
Lumen client de son côté — il convertit le son sur l'appareil, améliore les dialogues sur l'appareil et passe par
Jellyfin sur une connexion lente ; il n'utilise aucune de ces options. Les intitulés des réglages commencent par
« Lumen serveur : », l'option du Compte s'appelle « Lecteur expérimental : Lumen serveur ».

**Complément au §195 (17/11/2026, soir) — un ffmpeg vidéo minimal épinglé.** Le paquet Alpine `ffmpeg` (8.1.3) qui
avait servi à prouver la version allégée tirait tous les codecs et leurs bibliothèques (x264, x265, dav1d, aom,
svt-av1, libplacebo, vulkan, mesa…) : l'image passait de 631 à 870 Mo pour quatre fonctions. Il est remplacé par
`tools/ffmpeg-video/build.sh` (étape `ffmpeg-video` du Dockerfile), construit comme le ffmpeg du son : la même FFmpeg
7.1.5 épinglée (même archive, même SHA-256), `--disable-everything --disable-autodetect`, puis seulement VAAPI
(accélérateurs `hevc_vaapi`/`h264_vaapi`, encodeur `hevc_vaapi`, `scale_vaapi`, `hwupload`), le démultiplexeur
Matroska, le muxeur `hevc`, et pour la mire de la détection l'indev `lavfi` (`testsrc2`, `wrapped_avframe`), `format`
et swscale. LGPL, offre de source dans `/usr/local/share/ffmpeg-video/`. Lié dynamiquement à libva (pas de libva
statique sur Alpine) : l'image n'installe plus que `libva libdrm intel-media-driver`. Binaire de ~5 Mo à
`/usr/local/bin/ffmpeg-video` (défaut de `LUMEN_VIDEO_FFMPEG_PATH`) ; **image 703 Mo** au lieu de 870. Il annonce
`7.1.5-lumen-video-1` (`--extra-version`), et cette version entre dans `cid` : les segments allégés d'avant (8.1.3)
changent d'adresse, jamais de mélange — à monter à chaque changement du script qui peut changer des octets. **Prouvé**
(`lumen-light-bench.spec.ts`, vrai iGPU, X-Ray en pause, chaque binaire tour à tour sur les mêmes trois segments) :
*Tron : Ares* (l1 1920×804, l2 1280×536, Main10 PQ), *Meurs un autre jour* (l1 1920×816, l2 1280×544, Main),
*Ghosted* (l2 1280×692) — mêmes instants et même nombre d'images que l'origine, une IDR par segment, décodage sans
erreur, HDR gardé, codec annoncé = init, et des mesures d'image identiques à celles du paquet (écart des variations
0,01 à 0,06, luminance à la décimale près) ; temps d'encodage du même ordre (segment de 4 à 7 s en 1,4 à 5,7 s, init
0,4 à 1 s), détection en 0,1 s au lieu de 0,4. Porteurs : `tools/ffmpeg-video/`, `Dockerfile`, `config.ts`
(`videoFfmpegPath`), `light/encoder.ts` (commentaire). **Test** : `lumen-ffmpeg-video.test.ts` (étape, chemin, plus
de paquet `ffmpeg`, même épinglage que le son, rien de GPL, les composants que l'encodeur demande).

