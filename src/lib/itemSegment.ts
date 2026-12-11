/**
 * Un identifiant de titre prêt à entrer dans une adresse de l'application, côté navigateur.
 *
 * Le lecteur et la fiche construisent `/api/player/item/${id}`, `/api/jellyfin/direct/${id}`,
 * `/api/jellyfin/playback-state/${id}`… avec un identifiant qui ne vient pas toujours du catalogue : le
 * banc d'essai prend les siens dans `player.log`, que tout compte connecté écrit. Collé tel quel, un
 * `../../radarr/movies/5/releases` y était résolu par le navigateur de l'administrateur en
 * `/api/radarr/movies/5/releases` — une recherche interactive sur tous les indexeurs, réservée à
 * l'administrateur, lancée avec ses cookies (audit de sécurité du 10/12/2026, F73).
 *
 * Encodé, il ne quitte plus son segment : `/`, `?`, `#` et `%` le sont. Restent `.` et `..`, que
 * `encodeURIComponent` laisse — et que l'URL résout même encodés (`%2e%2e`) : ils deviennent `_`, qu'aucune
 * route n'accepte. Pour un identifiant Jellyfin (32 chiffres hexadécimaux), c'est l'identité : rien ne
 * change pour un vrai titre.
 */
export function itemSegment(itemId: string): string {
  return itemId === "" || itemId === "." || itemId === ".." ? "_" : encodeURIComponent(itemId);
}
