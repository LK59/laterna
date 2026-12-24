import type { NextResponse } from "next/server";
import { upstreamErrorResponse } from "@/lib/api-helpers";

/**
 * L'échec d'une route qui ne peut pas se rabattre sur autre chose.
 *
 * `withErrorHandling` enveloppe la réponse *et* le succès, ce qui ne convient pas aux routes du
 * catalogue : elles répondent par `cachedJson`, avec une étiquette et une compression que cette
 * enveloppe ne connaît pas. Elles n'avaient donc aucune gestion d'erreur du tout — et une panne
 * de Jellyfin sortait en 500 nu, c'est-à-dire en « Erreur 500 » à l'écran, sur une grille par
 * ailleurs vide.
 *
 * Observé pendant la migration : la gestion encaissait la panne service par service et restait
 * lisible, le cinéma tombait en entier. Ici, la réponse porte le même code que partout ailleurs,
 * pour que l'écran dise ce qui manque plutôt que le numéro de son échec.
 *
 * Le texte passe par `upstreamErrorResponse` (24/12/2026, DECISIONS.md §203.3) : recopié ici, il donnait
 * l'adresse interne de Jellyfin et le début de ses erreurs à un compte ordinaire et à l'invité d'un lien.
 * Toujours 502, quel que soit le statut de l'amont : c'est ce que ces écrans et le lecteur lisent.
 */
export function upstreamFailure(err: unknown, scope: string): Promise<NextResponse> {
  return upstreamErrorResponse(err, scope, { status: 502 });
}
