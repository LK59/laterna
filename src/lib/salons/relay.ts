/**
 * Où le relais des WebSockets (`server-boot/salonsRelay.mjs`) envoie les connexions des salons (§146), et avec quelle
 * clé il vérifie leurs laissez-passer.
 *
 * Le relais vit dans le programme de démarrage, hors de Next : il ne lit pas les réglages. L'application lui publie
 * l'adresse du service et la clé sous un symbole partagé (même processus) à chaque demande de laissez-passer —
 * c'est-à-dire juste avant chaque connexion. Fonction coupée : rien de publié, le relais refuse.
 *
 * **Ce qui est publié ne dépend que de la configuration, jamais de la session qui demande** (audit du 10/12/2026,
 * F47) : un compte hors du public des salons vidait la cible commune à chaque demande, et un administrateur entre
 * son laissez-passer et sa connexion recevait 503. Qui entre se décide au laissez-passer, que le relais vérifie.
 */
const RELAY_KEY = Symbol.for("cine-app.salons.relay");

export interface SalonsRelayTarget {
  url: string;
  /** La clé qui signe les laissez-passer : le relais en vérifie un avant de réserver une place. */
  key: string;
}

export function publishSalonsRelay(target: SalonsRelayTarget | null): void {
  (globalThis as Record<symbol, unknown>)[RELAY_KEY] = target?.url && target.key ? { url: target.url, key: target.key } : null;
}

export function salonsRelayTarget(): SalonsRelayTarget | null {
  return ((globalThis as Record<symbol, unknown>)[RELAY_KEY] as SalonsRelayTarget | null | undefined) ?? null;
}
