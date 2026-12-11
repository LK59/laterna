import { createRateLimiter } from "@/lib/rateLimiter";

/**
 * Les bornes des listes qu'un compte remplit lui-même dans `cine.db` — « Ma liste » et les signets des
 * livres (audit F49, F50, 11/12/2026).
 *
 * Ces écritures sont ouvertes à tout compte connecté, et chacune ajoute une ligne : un script qui
 * bouclait sur `POST /api/watchlist` avec des identifiants TMDB inventés, ou sur les signets de chaque
 * livre visible, faisait grossir la base sur le volume `./data` partagé — et la vérification de
 * disponibilité lit toute la liste d'un coup, sur la boucle d'évènements. Même principe que
 * `writeLimits.ts` (D12) et la liste de lecture (`MAX_LISTED`) : les seuils ne doivent arrêter qu'une
 * boucle, jamais un usage. Mesuré le 11/12/2026 sur une copie de la base : 95 titres au plus dans une
 * liste (16 comptes, 333 lignes), aucun signet.
 *
 * Par compte (l'identifiant de la session), jamais par adresse : toute une maison sort par la même.
 */

/** Une liste de 2 000 titres n'est plus une liste mais un script — vingt fois la plus longue mesurée. */
export const WATCHLIST_MAX_ROWS = 2000;
/**
 * Un ajout est un geste ; « Tout ajouter » d'une saga (`CollectionModal`) envoie un POST par film, soit
 * quelques dizaines d'un coup. 120 en une minute laisse cette marge et arrête une boucle.
 */
export const WATCHLIST_WRITES_PER_MINUTE = 120;
/**
 * Un signet se pose à la main ; mais le lecteur garde jusqu'à 300 écritures faites hors ligne
 * (`MAX_OUTBOX`, `bookSync.ts`) et les renvoie d'un trait au retour du réseau. 300 en une minute les
 * laisse toutes passer ; une 429 n'est de toute façon pas perdue : la file la garde et la renverra.
 */
export const BOOKMARK_WRITES_PER_MINUTE = 300;

/** Vrai tant que ce compte reste sous le seuil ; chaque appel compte une écriture. */
export const watchlistWriteAllowed = createRateLimiter(WATCHLIST_WRITES_PER_MINUTE, 60_000);
export const bookmarkWriteAllowed = createRateLimiter(BOOKMARK_WRITES_PER_MINUTE, 60_000);
