# Banc comparatif : lecteur Laterna (Lumen) et jellyfin-web

Mesure, sur les mêmes fichiers, dans le même navigateur et contre le même serveur Jellyfin, ce qu'un
spectateur attend : l'ouverture (appui sur Lire → première image), un saut (clic sur la barre →
première image à la nouvelle position), un changement de piste son (choix → lecture reprise), et ce
que coûtent quelques minutes de lecture continue — CPU des conteneurs, énergie RAPL du paquet
processeur, octets envoyés au navigateur. Aucune modification du produit : une instance jetable de
Laterna (celle du banc anti-régression, `tools/regress-lecteur/`) et le Jellyfin réel.

## L'instrument

Le même pour les deux lecteurs : un rappel `requestVideoFrameCallback` posé sur chaque élément
`<video>` de la page, qui note chaque image présentée (heure, `mediaTime`). L'instant de départ est
l'événement `pointerdown` du geste lui-même.

- **Ouverture** : première image du grand élément vidéo après l'appui, puis l'horloge qui avance d'une
  seconde (« lecture établie »). Le film repart du début à chaque fois (position remise à zéro sur le
  compte de test), dans un contexte de navigateur neuf (rien en cache). Un passage d'échauffement par
  lecteur n'est pas compté ; l'ordre des deux lecteurs alterne d'une répétition à l'autre.
- **Saut** : clic sur la barre de progression à la position voulue. Fin : la première image qui rompt
  avec la lecture continue (plus de 3 s d'écart) et tombe à moins de 90 s de la cible (la géométrie du
  curseur décale l'arrivée jusqu'à 48 s sur un film de deux heures ; à 20 s, le banc attendait le film), puis l'horloge qui avance de 0,5 s. Les cibles sont tirées d'une
  graine (`SEED`), alternativement lointaines et proches (8 à 28 s), les mêmes pour les deux lecteurs.
- **Piste son** : choix dans le menu de chaque lecteur. Fin : une remise à zéro de l'élément (`emptied`,
  `loadstart`, `seeking`, un changement de `audioTracks`, ou un nouvel élément), puis une image et
  l'horloge qui avance de 0,5 s. Ce n'est pas l'arrivée du son lui-même : aucun des deux navigateurs
  sans tête n'offre de quoi l'entendre de façon comparable.
- **Lecture continue** : compteurs relevés au début et à la fin de la fenêtre — `cpu.stat` des
  conteneurs (Jellyfin, l'instance Laterna, le relais, le navigateur), `energy_uj` de RAPL (paquet,
  cœurs, graphique), octets émis par l'instance Laterna ou par le relais vers le navigateur. Une
  mesure à vide de même durée sert de référence.

Pour chaque lecteur, `/Sessions` de Jellyfin dit ce qu'il a fait : lecture directe, flux direct ou
transcodage, avec les raisons, codecs et accélération matérielle.

## Les lecteurs

- `laterna` : le cinéma, appui sur « Lire » dans la fiche.
- `jellyfin` : jellyfin-web servi par Jellyfin (bouton Lire de la page du titre).
- `laterna-intent-natif` / `laterna-intent-serveur` : Laterna rouvert par l'intention que ses propres
  rechargements écrivent (`cine:player-reload-intent`, `src/lib/serverReload.ts`) ; `server: true`
  monte le lecteur serveur, c'est-à-dire le chemin de Jellyfin (remux ou transcodage en HLS). Pas
  d'appui : l'ouverture se compte depuis le début de la navigation, à ne comparer qu'entre ces deux-là.

## Lancer

```sh
# L'instance jetable (voir tools/regress-lecteur/README.md), sur 127.0.0.1:3098
REGRESS_WORK=/chemin/jetable tools/regress-lecteur/regress.sh build <commit>
REGRESS_WORK=/chemin/jetable tools/regress-lecteur/regress.sh start <commit>
# Un relais 127.0.0.1:8097 → jellyfin:8096 (Jellyfin n'est pas publié sur l'hôte ; le navigateur doit
# joindre les deux par localhost, seul contexte sécurisé sans certificat). Il refuse /Lumen/ : le plugin
# Lumen du serveur remplacerait le lecteur de jellyfin-web
docker run -d --name bench-jf-relay --network proxy_media -p 127.0.0.1:8097:8096 \
  -v "$PWD/tools/bench-comparatif/relay.mjs":/relay.mjs:ro node:26-alpine node /relay.mjs

BENCH_WORK=/chemin/jetable BENCH_FILES=/chemin/fichiers.json BENCH_CREDS=/chemin/compte-de-test.txt \
BENCH_OUT=/chemin/sortie LAT_CONTAINER=cine-regress-<commit> \
PROFILES="chromium webkit" PLAYERS="laterna jellyfin" tools/bench-comparatif/run.sh
python3 -I tools/bench-comparatif/analyse.py /chemin/sortie/raw.jsonl /chemin/sortie/resume.json
```

`fichiers.json` (hors du dépôt) : `[{ key, spec, radarrId, jfId, serverId, durationS, audio }]`. Réglages :
`OPEN_REPS`, `SEEKS`, `AUDIO_SWITCHES`, `SUSTAIN_S`, `IDLE_S`, `STEPS`, `ONLY`, `SEED`.

Le compte est un compte Jellyfin standard dédié aux tests, jamais celui d'une personne. Les seules
écritures sont celles de toute lecture et la remise à zéro de la position du titre sur ce compte.

## Ce que ce banc ne dit pas

- Le navigateur tourne sur le serveur : ni latence ni débit d'un vrai réseau.
- Chromium pour Linux n'a pas de HEVC : le lecteur de Laterna y passe au lecteur serveur pour un fichier
  HEVC, comme jellyfin-web. Chrome sur Windows ou macOS décode le HEVC.
- WebKit pour Linux n'est pas Safari : décodage logiciel par GStreamer, pas de HLS natif. Il répond qu'il
  lit le MKV ; pour jellyfin-web, le banc lui fait répondre comme Safari (`canPlayType` vide), sans quoi
  jellyfin-web tentait la lecture directe et restait sur son indicateur de chargement.
- RAPL mesure toute la machine : serveur et navigateur ensemble, plus tout ce qui tourne à côté.
