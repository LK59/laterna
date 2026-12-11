import { createRateLimiter } from "@/lib/rateLimiter";

/**
 * Les demandes de téléchargement hors ligne d'un compte (`POST /api/offline/jobs`), au plus (audit du 10/12/2026,
 * F11/F18).
 *
 * Chaque demande interroge Jellyfin (`describeItem`) et écrit une ligne `requested` dans `server.log` ; rien ne
 * bornait leur nombre, et un script qui redemandait en boucle la même version — ou demandait puis retirait — faisait
 * tourner les 60 générations de `server.log` (les téléchargements de fichiers d'origine, les actions des
 * administrateurs, les erreurs) comme les écritures que `writeLimits.ts` borne déjà (D12). Un retrait
 * (`DELETE /api/offline/jobs/<id>`) n'écrit que s'il retire une demande, que seule cette route crée : borner les
 * demandes borne aussi les retraits.
 *
 * Mesuré sur 44 jours de `server.log` (10/12/2026) : 28 demandes en dix minutes au plus pour un compte (une saison
 * entière), 34 dans la journée. Cent vingt par dix minutes, c'est deux saisons de soixante épisodes d'un coup — et
 * un compte n'a de toute façon que cinquante versions en vol (`OFFLINE_MAX_IN_FLIGHT`). Au-delà : 429 sur la même
 * adresse (le pare-feu ne compte que des adresses distinctes), avec un message que l'écran montre tel quel.
 */
export const OFFLINE_REQUEST_LIMIT = { max: 120, windowMs: 10 * 60_000 } as const;

/** Vrai tant que ce compte reste sous le seuil ; chaque appel compte une demande. */
export const offlineRequestAllowed = createRateLimiter(OFFLINE_REQUEST_LIMIT.max, OFFLINE_REQUEST_LIMIT.windowMs);

export const OFFLINE_REQUEST_LIMITED = "Trop de demandes de téléchargement : réessayez dans quelques minutes";
