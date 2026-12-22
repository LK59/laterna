# Toutes les pages sous la politique stricte des scripts

Preuve de DECISIONS.md §204. `run.sh <image> <résultats>` lance une instance jetable (aucune tâche de fond, base
recopiée sans comptes, bibliothèque en lecture seule) et une installation neuve (l'assistant de premier lancement),
puis ouvre **chaque `page.tsx` du dépôt**, les écrans du cinéma qui vivent dans l'ancre, un lien de partage, le
chalet, le lecteur de livres et trois lectures, dans Chromium, Firefox, WebKit et un iPhone émulé.

- `observe` : la politique telle que l'application l'envoie (`Report-Only`). Rien ne doit être signalé.
- `strict` : le banc réécrit la réponse et **applique** la même politique. Tout doit marcher pareil.

Un écran est bon si la politique est là, si aucun script n'est refusé ni sans jeton, si React l'a pris en main et si
la lecture avance. Le **témoin**, un script ajouté sans jeton, doit être vu en observation et empêché en strict :
sans lui, zéro refus ne prouverait rien. Une nouvelle page à segment variable fait échouer le banc tant qu'elle n'a
pas d'exemple (`SAMPLES`, `pages.mjs`).

Les sessions d'administrateur et de partage n'existent que dans la base jetable ; les écritures du navigateur sont
coupées, sauf ses journaux et la lecture (compte de test, `CREDS`). Non couvert : un vrai iPhone, une vraie diffusion
Chromecast ou AirPlay, l'écran d'erreur général (`_global-error`).
