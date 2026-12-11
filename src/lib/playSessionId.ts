/**
 * Une séance de lecture (`PlaySessionId`) telle que le relais de flux et la route d'arrêt l'acceptent
 * (revue adverse R1 du 11/12/2026, §1 et §4).
 *
 * Jellyfin teste la séance par `string.IsNullOrWhiteSpace` : une valeur **blanche** y vaut une séance
 * absente. `PlaySessionId=%20` passait la garde « séance exigée » du relais (`!" "` est faux), partait
 * telle quelle, et `KillTranscodingJobs(DeviceId, " ")` arrêtait alors **tous** les transcodages de
 * l'appareil nommé — `DeviceId=cine-offline` coupait les téléchargements hors ligne de toute la maison
 * (le scénario de F29, rouvert). Et un arrêt `DELETE /Videos/ActiveEncodings?PlaySessionId=%20` ne tuait
 * rien, pendant que la place du compte était rendue (F8).
 *
 * La règle : une suite de 1 à 128 caractères `[A-Za-z0-9._-]` — celle que la route d'arrêt applique
 * déjà au préchauffage. Jellyfin écrit 32 chiffres hexadécimaux (94 439 requêtes de transcodage du
 * relais inverse, 25/10 → 11/12/2026, toutes de cette forme), le lecteur natif `cine-engine-<titre>`.
 * Les espaces autour sont retirés pour juger ; ce qui reste vide, ou porte autre chose, n'est pas une
 * séance.
 */
const PLAY_SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** La séance normalisée (sans espaces autour), ou `null` si ce n'en est pas une. */
export function playSessionIdOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return PLAY_SESSION_ID.test(trimmed) ? trimmed : null;
}
