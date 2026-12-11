import { createRateLimiter } from "@/lib/rateLimiter";

/**
 * Limites par compte de deux lectures qui coûtent à tout le foyer (P3, remédiation de l'audit,
 * 11/12/2026), en plus des bornes de mémoire et de disque posées par F27/F28.
 *
 * - `/api/player/title/<type>/<id>` accepte tout identifiant TMDB : chaque inconnu part chez TMDB
 *   (file partagée, quota commun) et chez Jellyseerr. Un compte qui bouclait sur les identifiants
 *   occupait la file de tout le monde.
 * - `/_next/image` réduit n'importe quelle affiche TMDB : un échec de cache, c'est un téléchargement et
 *   un réencodage `sharp` sur le processeur du serveur, le lecteur compris.
 *
 * Les plafonds ne doivent jamais toucher un usage réel. Mesurés le 11/12/2026 sur sept semaines du
 * journal d'accès du proxy inverse (25/10 → 11/12/2026, adresses non relevées), par appareil (adresse
 * et agent) et par adresse (tous les appareils d'un foyer derrière elle) :
 * - images : 18 048 requêtes, au plus 156 en 10 s et 307 en une minute pour un même appareil comme pour
 *   une même adresse — une grille qui charge ses affiches ;
 * - fiches : 984 requêtes, au plus 6 en 10 s, 13 en une minute, 19 en dix minutes.
 * D'où 1 500 images et 120 fiches par minute et par compte : cinq et neuf fois le pire relevé, assez
 * pour plusieurs appareils d'un même compte en même temps. Fenêtre fixe (`createRateLimiter`) : au pire
 * le double passe à cheval sur deux fenêtres, jamais moins.
 */
export const READ_LIMITS = {
  playerTitle: { max: 120, windowMs: 60_000 },
  imageOptimizer: { max: 1_500, windowMs: 60_000 },
} as const;

export const playerTitleReadAllowed = createRateLimiter(READ_LIMITS.playerTitle.max, READ_LIMITS.playerTitle.windowMs);
export const imageOptimizerReadAllowed = createRateLimiter(READ_LIMITS.imageOptimizer.max, READ_LIMITS.imageOptimizer.windowMs);

/**
 * Le compte d'une session, pour ces compteurs : son identité Jellyfin (un lien de partage a la sienne),
 * sinon le compte local sous un préfixe qu'aucun identifiant Jellyfin ne peut porter.
 */
export function readLimitKey(session: { u: string; jfId?: string }): string {
  return session.jfId ? `jf:${session.jfId}` : `local:${session.u}`;
}
