# Journal des versions de laterna-xray

Une version X.Y.Z par déploiement : majeure pour une refonte, mineure pour une fonction ou un lot de
changements de comportement, correctif sinon. La version est servie par `GET /health` (`version`), écrite dans
chaque rapport de décision (`service.version`) et dans la ligne de démarrage du journal ; le commit l'accompagne.
Les versions des résultats (`RESULT_VERSION`, `VOICE_VERSION`, `ASD_VERSION`) suivent leur propre règle
(`app/config.py`) : elles ne bougent que quand un résultat ancien devient incomparable.

## 1.8.1

- Un fichier dont le son ou les sous-titres durent plus longtemps que l'image n'échoue plus sur son dernier morceau.
- Un fichier remplacé pendant son analyse : la nouvelle commande n'est plus marquée faite, ni laissée en cours, par la
  fin de l'ancienne. Un élément « fait » sans aucun tronçon ne tourne plus en boucle à l'étape des voix.
- Lecture des lèvres : le plafond ne compte plus le calcul de l'autre voie.
- Mémoire : les visages gardés pour les voix sont oubliés à la fin de chaque élément ; une erreur d'inférence ne laisse
  plus de ffmpeg ni de fil bloqués.
- Synchro des sous-titres : une demande arrivée pendant la mesure est servie après elle.
- Aucun résultat existant ne change ; `RESULT_VERSION`, `VOICE_VERSION` et `ASD_VERSION` ne bougent pas.

## 1.8.0

- Image sous Debian 13 (trixie), même Python 3.12 et même ffmpeg de Jellyfin : les alertes de sécurité des paquets du
  système passent de 3 critiques et 89 hautes à 1 et 64, aucune corrigeable aujourd'hui.
- Résultats inchangés, comparés sur six extraits (H.264, HEVC, 4K HDR) sur le processeur puis sur l'iGPU : plans,
  visages, noms, voix et « qui parle » identiques octet par octet ; `RESULT_VERSION` ne bouge pas, rien n'est refait.

## 1.7.5

- Image : correctifs de sécurité de Debian, et pip retiré de l'image finale. ffmpeg et le pilote de calcul ne changent
  pas. Aucun résultat ne change.
- Exemple de déploiement : `cap_drop: ALL` et `no-new-privileges` (audit de sécurité du 22/12/2026).

## 1.7.4

- Dépendance : starlette 1.11.0 (décodage des formulaires et réponses en flux, dont le service ne se sert pas pour
  ses calculs). Aucun résultat ne change.

## 1.7.3

- Dépendances : fastapi 0.168.3, uvicorn 0.58.0, httpx 0.29.0, pydantic 2.14.4, protobuf 7.37.0, openvino 2026.5.1 ;
  pour la quantification INT8, nncf 3.5.0 (qui n'a plus besoin de tabulate) et markdown-it-py 4.4.0 ; le reste dans
  `requirements.txt`. Banc avant/après (18/12/2026) : 224 images de seize titres (dont trois 4K HDR) et 200 photos, par
  ONNX Runtime, OpenVINO (INT8 et float32) sur le processeur et OpenVINO sur l'iGPU, plus quatre minutes de son et la
  lecture des lèvres : identiques au bit près. Une analyse complète par l'API donne les mêmes plans, pistes,
  empreintes, scènes et voix. Aucun résultat ne change.
- Le détecteur INT8 déjà produit est gardé. Refait, son fichier n'a plus le même SHA-256, mais ses détections sont les
  mêmes (320 visages, scores identiques).
- **OpenCV reste en 5.0** : le `warpAffine` de la 5.1 arrondit autrement (302 valeurs sur 8,4 millions, écart de 1).
  Détections et tri ne bougent pas, mais trois empreintes sur quatre changent un peu ; sur l'iGPU, deux paires de
  visages passent de l'autre côté du seuil de regroupement.

## 1.7.2

- **Deux arènes de mémoire au lieu d'une centaine** (`MALLOC_ARENA_MAX=2` dans l'image) : la mémoire libérée par
  les fils de chaque tronçon n'est plus gardée sans servir. Mesuré sur la même file avec la ligne `heap` : libre
  gardé ~1,9 Go → ~0,17 Go, processus 3,5 → 1,9 Go au même moment, tronçons pas plus lents. Aucun résultat ne
  change.

## 1.7.1

- **Mémoire après chaque passage** (ligne `heap` du journal, `app/heap.py`) : ce que le programme tient
  (`inUseMB`), ce que les arènes de la glibc gardent libre (`freeHeldMB`), objets Python, fils, mémoire partagée
  du conteneur ; puis `malloc_trim(0)` rend les pages libres au système (`trimmedMB`). Sur 19 h de service, la
  mémoire anonyme plus le swap montait d'environ 0,15 Go/h, dont 3 Go dans une centaine d'arènes : la ligne dit
  si c'est une fuite ou un tas morcelé. Aucun résultat ne change.

## 1.7.0

- **Fondu au noir** (`cutsVersion` 3) : un plan presque tout noir (97 % des pixels sous 24 de luminance), de 5 s
  au plus, à 2 s près d'une frontière, en fait un début de scène sûr (`fondu`), le point d'entrée après le noir —
  sauf phrase qui le traverse (`parole`), personne qui parle dans la minute (`muet`) ou réplique enchaînée
  (`enchaîné`). Lu sur les histogrammes déjà gardés des plans : rien n'est réanalysé ni rattrapé. Banc sur ~240
  titres : le bouton de Laterna passe de 4,7 à 6,7 % des positions de reprise. Voir `docs/PIPELINE.md` §12.

## 1.6.1

- Dépendances : fastapi 0.163.1, numpy 2.5.5, onnxruntime 1.32.0, annotated-doc 0.0.6 ; pour la
  quantification INT8, networkx 3.7 et markdown-it-py 4.3.0. Banc avant/après (16/11/2026) : 120 images de
  trois titres (dont un 4K HDR) et 200 photos de référence, par ONNX Runtime, OpenVINO INT8 sur le processeur et
  OpenVINO sur l'iGPU — boîtes, scores, tri et empreintes identiques au bit près, et l'IR INT8 refaite par NNCF
  sur les mêmes images a le même SHA-256. Aucun résultat ne change.

## 1.6.0

- **Débuts de scène resserrés** (`cutsVersion` 2) : une coupe aux deux signaux est refusée à côté d'une scène de
  moins de 40 s (`court`), sans réplique dans la minute qui suit (`muet`), ou quand la parole ne s'y arrête pas
  1,5 s (`enchaîné`) ; les chapitres d'auteur n'y passent pas. Nouveau champ `pauses` par scène : les silences
  d'au moins 5 s qui suivent une prise de parole. Ajouts compatibles de `/items/{id}/scenes`.
- Les règles s'appliquent à la lecture : les mesures gardées portent désormais leur propre version
  (`BOUNDS_VERSION`), et un changement de règle vaut aussitôt pour tous les résultats mesurés, sans rattrapage en
  tâche de fond. `RESULT_VERSION`, les scènes et leurs personnes ne changent pas. Voir `docs/PIPELINE.md` §12.

## 1.5.0

- **Débuts de scène** (« Revenir au début de la scène » côté Laterna) : par frontière de scène, le point d'entrée
  (`entry`, reculé jusqu'au début d'une phrase commencée juste avant) et le verdict (`cut: {ok, why}` — chapitre
  d'auteur, ou couleurs **et** personnes qui changent ; refus au milieu d'un dialogue, même lieu, montage, îlot),
  la part de parole et les chapitres du fichier, en ajout compatible de `/items/{id}/scenes`. Mesuré à
  l'assemblage depuis ce qui est en base, chapitres lus une fois par ffprobe ; les résultats d'avant sont repris en
  tâche de fond sans décoder. Version propre (`CUTS_VERSION` 1) : `RESULT_VERSION`, les scènes et leurs personnes
  ne changent pas. Voir `docs/PIPELINE.md` §12.

## 1.4.0

- **Synchro des sous-titres** : mesure, à la demande, du décalage et de la dérive de chaque piste de sous-titres
  texte (intégrée ou à côté du fichier) contre la parole détectée — `POST /subsync/jobs`, `GET /subsync/results`.
  Aucun fichier n'est modifié ; l'application de la correction revient au client. Voir `docs/PIPELINE.md` §11.

## 1.3.0

- **Lecture des lèvres** (détection du locuteur actif) pour nommer les voix que les visages ne tranchent pas.
- **Journal** JSON tournant dans le volume de données, secrets masqués ; **rapport de décision** par élément
  (`GET /items/{id}/report`).
- **Voies d'analyse** (`XRAY_LANES`) : une voie iGPU, et une voie processeur quand la machine le permet.
- Voix identiques d'un calcul à l'autre (la mémoire de série ne relit plus la contribution de l'élément lui-même).
- Base en pages de 16 Kio (−27 % de place, contenu identique), réécrite une fois au démarrage.

## 1.2.0

- **Qui parle** : détection de la parole, empreintes de voix, noms par les visages et mémoire de série ;
  renommage sans relecture du fichier ; statistiques de qualité.

## 1.1.0

- Inférence sur l'iGPU (OpenVINO) avec retour au processeur quand Jellyfin transcode, détecteur INT8 produit sur
  place, décodage VA-API sans images non référencées, assemblage incrémental.

## 1.0.0

- Reconnaissance des visages de la distribution scène par scène, scènes et présences par élément, mémoire des
  visages par série.
