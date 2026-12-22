# Décisions retirées — passages remplacés de `DECISIONS.md`

> **Archivés.** Ces passages décrivaient une règle qu'une décision plus récente a remplacée, ou du code retiré. Ils ont été
> déplacés ici tels quels le 22/12/2026, sous le numéro de leur section ; [`DECISIONS.md`](../../DECISIONS.md) garde la règle en
> vigueur et un renvoi. Les fichiers et fonctions cités peuvent ne plus exister.

## §59 — Effacer les alertes du panneau Activités : une date, jamais une suppression

### « Réafficher », retiré le 07/11/2026 (§136)

Un nouvel incident se voit aussitôt. « Réafficher » remet la date à zéro, et tout revient.

### L'action `restore` de la route, retirée avec « Réafficher » (§136)

`POST /api/admin/activity/alerts` (`clear` / `restore`).

## §77 — « Connexion trop lente » : une cause dite seulement quand les mesures la prouvent

### L'écran chiffré et la règle du relais, remplacés par §78

Alors : écran « Connexion trop lente pour ce film (≈0,3 Mbit/s reçus, il en faut environ 4). Réessaie
quand la connexion sera meilleure. » avec Réessayer, et la ligne `fallback`/`error` porte
`reason: "connexion trop lente"`, `recvMbps`, `needMbps`, `measuredS`, `bytes` (et `serverCanCarry` côté
natif). Le natif ne passe la main au serveur que si la version la plus réduite que celui-ci sait demander
(`CRAWL`, 1,5 Mbit/s) passe par le lien mesuré — et le serveur demande alors ce débit (`capForSlowLink`,
par titre, dix minutes) ; sinon l'écran, sans relais.

### La lecture au fil de l'eau pendant l'ouverture, remplacée le 12/10/2026 par « Mesure sans toucher à la réception » (§77)

**La mesure.** Natif : un compteur armé tant qu'aucune image n'est prête (`armOpeningMeter`, réarmé à
chaque reconstruction) ; pendant ce temps seulement, `HttpByteSource` lit le corps au fil de l'eau
(`readCounted`, les mêmes octets qu'`arrayBuffer()`, toujours recopiés dans un tampon à soi). Hors
ouverture le compteur n'existe pas et la lecture est celle d'avant. Serveur : `xhrSetup` d'hls.js ajoute

### « Dire la lenteur pendant le chargement », message chiffré et choix remplacés par §78

**Dire la lenteur pendant le chargement — informer tôt, ne jamais abandonner tôt (12/10/2026, choix de
Victor).** Le verdict attendait le renoncement (35 s / 20 s) alors que le lien se savait lent bien avant.
Pendant l'ouverture, le lien est lu chaque seconde (`openingLinkState`) — mesure et affichage seulement,
aucune requête de plus, aucun abandon anticipé (une première version renonçait dès 10 s sous le quart du
besoin ; écartée avant livraison) :
- *Indice* — dès **5 s de réception** (`HINT_MEASURED_MS`), des octets reçus, et un débit **sous la
  moitié** du besoin : « Connexion lente… » sous la ligne de chargement de l'ouverture (§60, `note` de
  `PlaybackIntro`, avant « Toujours en cours… » ; aussi le mot sous la roue quand l'ouverture n'est pas
  là). Sans chiffres. Retiré dès que le débit remonte.
- *Message chiffré* — les preuves du verdict (10 s de réception, 256 Kio) **et** un débit **sous le
  quart** du besoin (`NOTICE_SHARE` ; le cas du 12/10, ≈0,3 Mbit/s pour 3,9, est sous 10 %) : à la place
  du mot, « Connexion trop lente pour ce film (≈X Mbit/s reçus, il en faut environ Y). » (`notice` de
  `PlaybackIntro`), chiffres tenus à jour, avec **« Version allégée »** — présent seulement si
  `serverCanCarry` (≥ `CRAWL`, 1,5 Mbit/s) et qu'il y a un lecteur serveur — et **« Fermer »**. Le
  chargement continue derrière : la première image arrivée, le film part seul et le message s'en va avec
  l'ouverture. Montré, il reste tant que le débit est sous la moitié (pas de clignotement autour du
  quart) et s'efface au-dessus. Côté natif, il garde l'ouverture au-delà de 20 s (`STUCK_AFTER_MS`) : il
  explique déjà l'attente.
- *Choix* — « Version allégée » : natif, `noteSlowLink` puis `fallToStable` avec
  `reason: "connexion trop lente (version allégée demandée)"` (`SLOW_LINK_LIGHTER_REASON`) et les
  chiffres ; serveur, une négociation neuve au débit abaissé (`start`, `why: "lighter"`, chiffres en
  `trigger`). « Fermer » : la fermeture ordinaire. Le panneau Activité range le motif allégé avec les
  connexions trop lentes (`isSlowLinkReason`), jamais comme un échec du fichier.
- *Renoncement* — inchangé : 35 s (natif) / 20 s (serveur), verdict chiffré, Réessayer, règle de relais,
  y compris quand le message était affiché.
- *Journal* — aucune ligne de plus. Natif : apparitions et retraits de l'indice et du message dans la
  trace ; `slowNoticeAt` (ms depuis le montage) et `slowChoice` (`"allégée"` / `"fermer"` / `null`) sur
  les lignes `opening`, `stop`, et celles du renoncement ou du relais — seulement quand le message a paru.
  Serveur : les mêmes champs sur `stop`.
Serveur : hls.js seulement (Safari HLS natif et la lecture directe ne mesurent rien : inchangés). Rien
pendant une coupure (« connexion perdue » garde son écran ; le lien n'est plus lu) ni sous une erreur.
**Tests** : `slowLink.test.ts` (« pendant l'ouverture »), `ExperimentalPlayerHost.test.tsx` (« le lien,
mesuré » : bon réseau sans indice ni requête de plus ; < 10 % → indice à 5 s, message à ~10 s sans
« Version allégée », chargement poursuivi, renoncement à 35 s ; première image tardive ; « Version
allégée » ; « Fermer » ; 35 % → indice seul ; débit qui remonte ; coupure totale),
`PlayerHost-connexion-lente.test.tsx` (« pendant le chargement », Safari compris),
`activity-connexion-lente.test.ts`.

## §83 — L'accent est blanc neutre ; la couleur ne dit qu'un état

### Les icônes redessinées en blanc sur gris neutre, remplacées par le logo (§118)

d'une action accomplie), il suit désormais la couleur du texte (`bg-current`). Les icônes de
l'application et les écrans de lancement sont redessinés en blanc sur gris neutre, depuis
`public/icon-flat.svg`.

### Le violet de la marque (option B) et le logo violet, remplacés le 23/10/2026 par « L'or » (§83) et le logo de §118

**Option B : blanc = action, violet de marque = état personnel, couleurs = états système (Victor,
13/10/2026, le même jour).** Tout blanc, « vu » ne se distinguait plus de « marquer vu », ni une
barre de reprise d'une barre de téléchargement. La règle devient à trois termes :
- **Blanc** : ce qu'on *fait* — boutons principaux, focus, onglets et puces retenus, interrupteurs,
  liens, la pilule des barres de navigation. Inchangé.
- **Violet de la marque** (celui du logo) : ce qui est *à moi* — la coche et l'état « Vu » (cartes,
  fiches, épisodes, menus des fiches), « Dans ma liste » (bouton `btn-mine`, icônes, pastille du
  menu), les barres de progression de reprise (cartes Reprendre, bannière, fiches, épisodes, ligne
  « Reprendre » du menu), les pastilles
  de compteur (signalements, réponses non lues, Activité). Le téléchargement en cours, une jauge,
  un graphique ne sont pas « à moi » et restent blancs ou à leurs teintes.
  **Sauf la partie lue de la barre du lecteur (et du mini-lecteur), rendue au blanc le 14/10/2026
  par Victor** : violette un jour, seul élément coloré pendant un film ; un lecteur façon Apple
  s'efface devant l'image, et dans le lecteur la barre est forcément la sienne. `design-tokens.test.ts`.
- **Rouge, orange, vert** : `danger`, `warning`, `success`, et rien d'autre — « Vu » en vert dans
  les fiches de la gestion passe au violet, « déjà dans la liste » aussi.

Deux teintes, deux jetons (`globals.css`, `@theme`) : `brand` = `rgb(155 140 255)`, le violet du
logo, pour une coche, une icône ou une barre posée sur le noir (7,2:1 sur `ink`) ; `brand-strong` =
`rgb(110 90 230)` pour un fond plein sous un texte ou une icône blanche (4,9:1 — `brand` sous du
blanc ne fait que 2,8:1). La pastille d'état du menu des fiches (`MENU_BADGE_ACTIVE`) est un fond
`brand-strong` à icône blanche à elle : lisible au repos comme sous le sélecteur blanc, où la ligne
devient noire. La barre « Reprendre » d'une ligne de menu est `brand-strong` pour la même raison ;
celle du bouton principal blanc, un voile `brand/35`. La pastille qu'on saisit sur la barre du
lecteur reste blanche : c'est une action. `btn-on` reste le voile blanc d'une option retenue
(onglets, vues) ; `btn-mine` est son pendant pour un état personnel.

Porteurs : `ProgressFill` (toutes les barres de reprise des cartes, de la bannière et des épisodes),
`MENU_BADGE_ACTIVE` (`detailMenu.ts`), `PlayButton`, `btn-mine` et `.player-seek` (`globals.css`),
`NavDot`. Tests : `design-tokens.test.ts` (« le violet de la marque dit ce qui est à moi » : teintes
et contrastes, chaque surface porte le violet, **aucun violet hors d'une liste de fichiers tenue à
la main**, jamais de texte blanc sur `brand`), `cinemaDetailMenu.test.ts`.

**Seule exception : le logo de l'application reste violet (Victor, 13/10/2026).** Icônes PWA (`public/icon-*.png`, SVG), favicon, écrans de lancement et logo de la page de connexion (qui affiche `icon-512.png`) gardent le clap violet : c'est la marque. Tout le reste de l'interface suit l'accent blanc neutre. *(Remplacé le 23/10/2026 : voir « L'or » plus bas.)*

### Le faisceau violet → bleu, devenu or le même jour (« L'or », §83)

**Le faisceau (23/10/2026, nouveau logo).** La barre de progression d'une vignette (`ProgressFill` : cartes,
rangées, bannière, épisodes) porte le dégradé du logo, violet → bleu (`bg-beam`, globals.css). C'est la
seule surface qui le porte, sur décision du propriétaire : un premier essai l'étendait au voile du bouton
Reprendre, aux marques « vu » / « à voir », aux pastilles et à la partie lue du lecteur ; il a été retiré
le jour même. Ces surfaces gardent le violet, et la barre du lecteur reste blanche. Test :
`design-tokens.test.ts` (« le faisceau ne sert qu'à la barre de progression des vignettes »).

## §118 — Le nom : Laterna, son moteur Lumen — et les anciens noms reconnus pour toujours

### La page Nouveautés du renommage « pas encore branchée » — branchée depuis dans `db.ts`

seul, `laternaAddress`), jamais une valeur du code. Préparée le 23/10/2026, **pas encore branchée** :
elle se publiera par deux lignes dans `migrate()` (`db.ts`), à côté des autres pages. Tests :
`news-page-laterna.test.ts`.

## §127 — Les livres : une option, coupée par défaut, sans rien toucher du cinéma

### Le seuil de 1 %, remplacé le 29/10/2026 par « Commencé dès la deuxième page » (§129)

*Pas commencé (28/10/2026)* : sous 1 % (`MIN_STARTED_FRACTION`, `types.ts`), un livre n'est pas commencé.
La route n'écrit rien pour un livre qu'on vient d'ouvrir ; revenu à sa première page et refermé, il redevient
« pas commencé » (`forgetUnstarted` efface sa position, sauf s'il est terminé ; les signets restent, dans
leur table). `resumeFrom`, `continueReading` et la barre des cartes appliquent le même seuil, aussi aux
positions écrites avant la règle. Ouvert pour voir puis refermé, un livre entrait dans « Continuer la
lecture ».

### La recherche Google Books et l'appariement v1, remplacés le 28/10/2026 par les règles v2 à v4 (§127)

- *La recherche* : l'ISBN quand Jellyfin le connaît (`isbn:…`), sinon `intitle:<titre> inauthor:<nom>`,
  encodé une fois par `URLSearchParams` — en français d'abord, puis sans restriction ; deux requêtes par
  livre au plus.
- *Mieux vaut rien qu'un mauvais résumé* : un candidat n'est retenu que si son titre est le même (égal,
  ou l'un contient l'autre à 80 % des mots, article ignoré) et qu'un auteur est le nôtre (le nom de
  famille au moins) ; jamais une analyse, un résumé, une fiche de lecture, un guide, un titre qui porte le
  nom de l'auteur (« L'inconnu de la forêt de Harlan Coben »), ni un éditeur d'études (lePetitLitteraire,
  Encyclopaedia Universalis…). Le français d'abord, un résumé ensuite. Sinon : « sans correspondance »,
  rien n'est rempli.

### La pause de cinq minutes, ramenée à une par §129 (10.12.7)

  429 ou 403 : arrêt jusqu'au lendemain ; 503 ou réseau : reprise cinq minutes plus tard, le livre non
  compté comme essayé. L'ordre : les livres sans résumé chez Jellyfin d'abord, puis sans couverture, puis

## §128 — Le lecteur de livres dans un cadre posé sur le cinéma, et `frame-src 'self'`

### Un toucher qui ne ramenait pas les barres au défilement continu, corrigé par §129 (10.12.7)

Laissé en l'état, exprès : au défilement continu sur WebKit, un toucher ne ramène pas les barres (les
écouteurs posés dans un chapitre sans scripts ne s'y déclenchent pas ; remonter les ramène) — à juger sur
un vrai iPhone ; Retour pendant les 200–600 ms d'ouverture du lecteur referme aussi la fiche ; l'option

## §129 — Les livres par compte : réglages par type d'appareil, journal des lectures, liste de lecture

### Le 404 gardé par `/api/jellyfin/image`, remplacé le même jour (10.12.5, §129)

Laissé exprès : le relais `/api/jellyfin/image` garde son 404 (des `fetch` des téléchargements de films le
lisent comme un échec ; ses 404 sont rares et espacés).

## §136 — L'Activité en tableau de bord : n'alerter que sur ce qui a vraiment gêné (07/11/2026)

### Le changement d'adresse à l'Activité, retiré avec §119

changement d'adresse (§119) est derrière un bouton en bas de page.

## §138 — Les acteurs à l'écran : un service à part, commandé par la séance qui commence (09/11/2026)

### La rangée « À l'écran », forme de 10.26, remplacée par 10.27 et suivantes (§138, §151)

**La rangée « À l'écran »** (10.26, 09/11/2026, maquette validée par le propriétaire ; **forme d'origine** — depuis
10.27 avec les commandes en lecture comme en pause, la question en bouton rond, pilules plus compactes, voile au
lieu du masque en 10.29.1 : plus bas). Film en pause, au-dessus
du titre, à gauche (la place de la pilule « Une question ? », `PROMPT_BOTTOM`) : une étiquette « À l'écran »
(11 px, capitales, espacement .16em, blanc 60 %) puis une rangée de pilules de verre (`player-pill`) qui
défile de côté — photo ronde TMDB (36 px, 32 sur un téléphone), nom de l'acteur (14/12 px, demi-gras),
personnage (12/11 px, blanc 60 %). **Toutes** les personnes nommées de la scène, par temps à l'écran
décroissant ; un visage sans nom (`name: null`) n'est pas montré. Aimantée sur chaque pilule, un fondu au
bord droit quand d'autres attendent (un masque, posé seulement alors — un voile à part depuis 10.29.1, plus bas) ; au
doigt on glisse, à la souris la molette verticale fait défiler de côté et deux petites flèches paraissent
(pointeur fin seulement). « Une question ? » reste au bout, hors de ce qui défile. Le fondu des commandes
(`player-fade`) est porté par chaque pilule, jamais par la rangée. Elle paraît et part avec les commandes,
en pause seulement ; jamais pendant une diffusion (`castActive`), au lecteur hors ligne (`xrayable={false}`),
au banc (`lab`), au mini-lecteur (les commandes n'y sont pas), ni pendant l'ouverture du film. Rien du
tout quand la scène n'a personne de nommé ou que l'option est coupée pour ce compte. Une photo absente ou
qui ne charge pas montre les initiales (`PersonAvatar`) ; l'adresse est celle que la route donne
(`image.tmdb.org` w185, permise par la CSP) — aucune route par personne, donc aucun 404 à craindre.

### Une personne touchée, forme de 10.26, remplacée en 10.27 (§138)

**Une personne touchée ouvre « Poser une question »** (10.26 ; remplacé en 10.27, plus bas) avec l'en-tête du panneau rempli
(`AskPersonHeader` : photo, nom, personnage) et une seule question proposée, « Qui est <prénom du
personnage> ? » (`characterFirstName` : premier mot qui n'est pas un titre abrégé, sans ce qui suit une
barre ou une parenthèse ; sans personnage, les propositions d'office). La place sous l'en-tête
(`data-ask-person-more`) est gardée pour la biographie résumée de TMDB et « Jusqu'ici » — pas encore
faits. Sans l'option des questions, toucher une personne ne fait rien (la rangée reste une information).

### « Seulement sans lecture », remplacé le 10/11/2026 (§138)

- **Seulement sans lecture** : le signal de la recherche de répliques (§88, `mustWaitForPlayback` — séance
  Jellyfin, relais de flux, battement, puis cinq minutes). Un tour par minute (`scanTick`, un seul à la fois,
  état sur `globalThis`, démarré par `instrumentation.ts` trois minutes après le démarrage). Les commandes
  partent en `low`, **deux à nous en file au plus** (`MAX_PENDING`) et rien si la file du service en compte
  déjà trois (`MAX_SERVICE_PENDING`) : une commande `high` d'un spectateur ne trouve jamais une longue file
  devant elle. Pendant une lecture, rien de neuf ne part ; ce qui est déjà en file y reste (le service cède
  lui-même aux transcodages de Jellyfin).

## §139 — « Poser une question » : la réponse ne sait que ce que le compte a vu (09/11/2026)

### La pilule « Une question ? » du lecteur (10.25), remplacée en 10.27 par le bouton rond (§138)

**Où.** (forme de 10.25 ; au lecteur, un bouton rond au bout de la rangée « À l'écran », avec les commandes en
lecture comme en pause, depuis 10.27 — §138.) (1) **Au lecteur, film en pause** : la pilule « Une question ? » des commandes (`PlayerControls`,
commun au lecteur natif et au lecteur serveur), au-dessus du titre, à gauche — loin de « Passer l'intro » et
de l'épisode suivant —, qui paraît et part avec les commandes. Le panneau ouvert, les commandes ne se cachent
plus (`held`, comme un menu ouvert) et n'écoutent plus le clavier (`suspended`). Pas au lecteur hors ligne
(`askable={false}`), ni au banc (`lab`), ni au mini-lecteur (les commandes n'y sont pas), ni pendant une
diffusion vers un téléviseur (`castActive`), ni pendant l'ouverture du film. (2) **Sur les

### Les bornes de 10.25 (30 par heure, 100 par jour), remplacées en 10.27 (§139)

**Bornes et journal.** 30 questions par heure et 100 par jour et par compte Jellyfin (60 et 300 depuis
10.27, plus bas). Une ligne

### La préparation en fond et l'affichage de 10.27.1, remplacés en 10.27.2 et 10.29.1 (§139)

- **Préparé en fond** (10.27 à 10.27.1 — retiré en 10.27.2, voir plus bas) : la rangée affichée, pour les
  **trois premières personnes** de la scène. Le panneau s'ouvre tout de suite avec ce qui ne dépend pas du modèle ;
  « Jusqu'ici » montre une ligne d'attente, puis le texte (`useSofar`).
- **L'affichage, règle du propriétaire (10.27.1 ; depuis 10.27.2 la section ne disparaît plus, une ligne
  discrète la remplace ; depuis 10.28.0 le reflet est remplacé par des lignes d'attente, une à la fois en
  10.29.1).** Le panneau s'ouvre tout de suite avec ce qui ne dépend
  pas du modèle (faits, biographie, affiches — `usePersonFacts`, jamais en attente de « Jusqu'ici ») ; avec
  l'option pour cette séance, la section « Jusqu'ici » est **toujours** là, en haut, dès l'ouverture
  (`AskPersonSofar`, un composant à lui) : une ligne d'attente discrète — deux traits sur lesquels passe un
  reflet (`ask-shimmer`, un fond qui glisse, jamais une opacité animée), étiquetée « Un instant… » pour un
  lecteur d'écran — qui ne paraît qu'après 350 ms sans texte (`SOFAR_LOADING_DELAY_MS`), puis le texte en
  fondu (`ask-sofar-in`). Un texte gardé par le serveur (~230 ms) se montre donc sans ligne d'attente ; un
  texte déjà lu par la page pour la même personne et la même tranche se montre à l'instant, sans requête
  (`sofarRead`, en mémoire). La section ne disparaît que sur « rien à dire » (`rejected`), une panne
  (réseau, 5xx, `error`, flux fini sans sa fin) ou **vingt-cinq secondes sans fin** côté client
  (`SOFAR_CLIENT_TIMEOUT_MS`) — sans un mot, la cause dans `server.log` (`ask/jusquici`). Position inconnue :
  demandée quand même (`positionS: null`, coupe au début), jamais une section muette.

### « Centré sur le récent » et la coupe au pas de cinq minutes (10.27.2), remplacés par 10.28.0, 10.30.1 et 10.30.2 (§139)

- **Centré sur le récent** (consigne du propriétaire). Au plus une incise sur qui est le personnage, puis le
  plus récent : l'épisode en cours jusqu'à la coupe, puis les derniers épisodes vus ; l'ancien seulement s'il
  est indispensable. L'entrée est bornée : **les résumés des cinq derniers épisodes vus avant l'épisode en
  cours** (`SOFAR_MAX_EPISODES`, ceux de la fin de la saison d'avant comptent au début d'une saison — option
  `maxEpisodes` / `beforeCurrent` d'`askSources`), plus les répliques de l'épisode en cours jusqu'à la coupe,
  rien de plus ancien. Une série revue en entier (`sofarInput`) est coupée de même — « Jusqu'ici » parle de là
  où en est le spectateur. Les questions gardent leur fenêtre (soixante résumés).
- **La coupe tombe sur un début de scène** (consigne du propriétaire). Le rythme reste de cinq minutes, mais
  la coupe est le début de la **dernière scène d'« À l'écran » qui commence au plus tard à la marque** des cinq
  minutes : un texte ne s'arrête jamais au milieu d'une conversation, les répliques partent jusqu'à ce début.
  Une seule fonction, `sofarCut` (`src/lib/ask/sofarCut.ts`, sans dépendance), lue par le serveur (sur les
  scènes de `scenesForPlayer`, celles que reçoit le lecteur) et par le client (préparation sur intention, textes
  déjà lus, sur la charge `useXrayScenes` passée à `AskPanel` → `AskPersonBlock` → `useSofar`). Sans scènes,
  ou quand l'analyse ne va pas encore jusqu'à la marque, la marque elle-même. La coupe entre dans le message,
  donc dans la clé ; `cutS` au journal (à côté de `bucket`, la marque en minutes).

### Le coût recalculé des jetons de `recherche.log`, remplacé en 10.28.0 par la source du plafond (§140)

- **Le coût, en euros, dans Activité** (sous « Recherche par description », administrateur seul) :
  aujourd'hui, sept jours, trente jours, le mois en cours contre la référence de 100 € (`aiCost.ts`) — les
  jetons de `recherche.log` (questions, « Jusqu'ici », « Précédemment » ; une recherche par description qui
  en porterait aussi) au tarif de `officialPrice` (Haiku 5.5 : 0,10 $ / 0,50 $ par million, cache ×1,25 /
  ×0,1), au taux fixe et approximatif `USD_TO_EUR` = 0,92 (« ≈ » à l'écran).

### Le dessin de l'attente de 10.28.0, remplacé en 10.29.1 (§139)

- **L'attente vraie** (`SofarWaiting`, `AskPersonHeader.tsx`) : des lignes gris clair, l'une après l'autre (900 ms),
  la dernière parcourue d'un reflet dans le texte — « Relecture des N scènes de {personnage}… » (scènes de la personne
  avant la coupe, lues des scènes du lecteur), « Épisodes {a} à {b}… » (la fenêtre des résumés, dite par le serveur
  dans un premier événement `{"t":"plan"}` quand une génération commence), « Rédaction… ». Aucun appel au modèle pour
  elles. **Règle du propriétaire : elle ne retarde jamais rien** — pas de durée minimale, le premier mot la remplace à
  l'instant, même au milieu de ses lignes ; un texte gardé (sur l'appareil, ou au serveur : pas de `plan`) n'en
  montre aucune. Sans `plan`, elle paraît passé `SOFAR_LOADING_DELAY_MS` (le contexte se prépare). Mouvement réduit :
  les lignes connues ensemble, immobiles. Le texte n'a plus de fondu : le premier mot est là à pleine lumière.

### Les limites connues de 10.25, levées par les bancs de 10.27.2 et suivantes et par 10.30 (§139)

**Limites connues** (écrites en 10.25 ; depuis 10.30 les répliques portent le nom de qui parle quand la voix est
sûre, et les bancs sur la vraie API ont eu lieu à partir de 10.27.2 — plus bas). Les répliques ne disent pas qui
parle : une question « qui a dit… » reste générale. Un
mot à majuscule au milieu d'une phrase qui n'est pas un nom (« Pourquoi » dans une citation) fait rejeter une
réponse juste — un « je ne sais pas » de trop plutôt qu'une révélation. Un compte dans une autre langue que
les résumés de Jellyfin voit plus de rejets (un nom traduit n'est pas dans les sources, §137). Pas encore
passé sur la vraie API (le banc n'a pas été lancé) : l'effort et la tenue du format `NOMS:` sont à vérifier
sur quelques questions avant d'allumer l'option.

## §197 — « Son par Lumen » : le son décodé lu par notre lecteur de conteneur et décodé par notre FFmpeg 7.1.5, à l'essai pour les administrateurs puis pour tous, seule chaîne depuis 10.64.0 (19/11/2026)

### « Son par Lumen » à l'essai, puis allumé pour tous, remplacé par le retrait de mediabunny (10.64.0, §197)

**La règle.** Une piste son que le navigateur ne lit pas (AC-3, E-AC3, DTS, FLAC, l'Opus et l'AAC qu'il refuse) peut
être lue par **notre** lecteur Matroska/MP4 — celui qui sert déjà l'image — au lieu de celui de mediabunny, et
l'AC-3/E-AC3/DTS décodés par **notre** module FFmpeg 7.1.5 (`tools/ac3dts-wasm`, même chaîne figée que le TrueHD).
Option du remultiplexeur `RemuxOptions.audioChain: "lumen"`, absente par défaut : le chemin d'avant, à l'octet près.
Allumée par une préférence du compte, **administrateurs seulement** (`lumen_audio`, `/api/user/preferences` ne la
renvoie ni ne l'accepte pour un autre rôle), lue au prochain film sur le miroir de l'appareil (`lumenAudio.ts`).

**Où.** `audioDemux.ts` (les paquets depuis l'instant voulu, l'étalement des trames laçées, l'horloge et le tri du
décodé — copiés de `AudioSampleSink` pour un son identique), `ownAudio.ts` (le décodeur selon le codec),
`ac3dts/ac3dtsCore.ts` et le worker du TrueHD (`truehdDecoder.ts`, un worker par module, `which` à l'ouverture),
`decoderClasses.ts` (les décodeurs de mediabunny, non exportés, notés à leur enregistrement — pour comparer), `lumenFacts.ts`.

**Mesuré avant (100 pistes, `demux-son-bench.spec.ts`, `demux-son-decodeurs.spec.ts`).** Octets des paquets identiques
partout ; son décodé identique à l'échantillon sur 328 points AC-3/E-AC3/DTS avec nos décodeurs. Ouverture sans relire
en-tête ni index ; ~40 % d'octets demandés en moins par saut ; décodage 760 ms contre 1 187 ms pour 30 s (Node).

**Différent exprès.** Une trame laçée dans le dernier bloc d'un cluster prend sa vraie place : mediabunny donnait à toutes
le même instant (Opus laçé : 21 chevauchements en 30 s sur *JoJo*, chemin des iPhone — `demux-son-opus.spec.ts`). Une
piste qui se tait 45 s (`GIVE_UP_S`) est finie pour cette lecture, au lieu de lire jusqu'à la fin du fichier.

**Journal.** Allumé, `start` porte `audioChain: "lumen"`, `lumenDecoder` (« ffmpeg-7.1.5-eac3 », « flac »,
« navigateur ») et `lumenThread` / `lumenWorkerError`. Coupé, rien.

**Tests.** `webcodecs-audioDemux`, `webcodecs-ac3dts-worker` (worker = fil principal au bit près, fixtures synthétiques
`fixtures/ac3dts`), `webcodecs-decoderClasses`, `lumen-audio-worker-failure` (une panne mène au lecteur serveur, jamais
au silence), la route dans `misc-routes-batch2`. Empreintes du lecteur inchangées.

**Sans mediabunny** (10.62.1). Allumé, le lecteur ne charge plus mediabunny du tout : le FLAC est décodé par libFLAC
directement (`flacOpener`, l'en-tête de `flacHeader.ts`), l'Opus et l'AAC par l'AudioDecoder du navigateur après un
`isConfigSupported` (un AAC refusé repart vers le décodeur AAC en WebAssembly, comme avant), et le préchauffage
télécharge nos modules au lieu des siens. `lumen-audio-sans-mediabunny.test.ts` échoue si un import revient.

**Allumé pour tous** (10.63.0, étape 2). Le défaut s'inverse : `lumen_audio` vaut « allumé » sans ligne en base,
le miroir de l'appareil ne porte que « off », et seul un administrateur peut le couper pour comparer (son `start`
dit alors `audioChain: "mediabunny"`). Le filet est celui de toujours : toute erreur du son mène au lecteur
serveur (`fallToStable`), avec `lumenDecoder` sur la ligne `start` pour attribuer un repli à cette chaîne. Le
préchauffage télécharge nos modules (AC-3/DTS, TrueHD, libFLAC) et plus ceux de mediabunny. Empreintes du lecteur :
le seul champ `audioChain: "lumen"` dans l'option `probe`, prouvé ligne à ligne.

**Retrait de mediabunny** : prévu après quelques jours sans repli attribuable à cette chaîne — fait le jour même, en
10.64.0 (paragraphe suivant) ; la référence du son est depuis `audio-ref-bench.spec.ts`, faite avec nos décodeurs.

**Avant l'étape 2 (historique).** Séances réelles (iPhone, Opus d'animation, AAC refusé), lecture du journal ;
ensuite, retirer mediabunny des dépendances (il ne resterait que le chemin coupé et les bancs de comparaison).

## §203 — Audit de sécurité du 10/12/2026 : une décision par question, et ce qu'elle refuse (11/12/2026)

### Le passage d'une adresse à l'autre, retiré le 22/12/2026 (§119)

- **Passage** (§119). L'essai est compté avant d'être regardé (`reservePassageAttempt`, `passage/attempts.ts`), et rendu
  sur une réussite ou un 409. La carte des adresses est rangée par fin de fenêtre, plafonnée à 10 000 entrées et
  regroupée par /48. Ce qui n'est pas une IP compte sous une seule clé (F23, F62).

**Tests.** `reports-envois-simultanes`, `passage-attempts`, `passage-routes`.
