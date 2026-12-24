import type { NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken, type SessionPayload } from "@/lib/auth";
import { sessionDb } from "@/lib/db";
import { forgetJellyfinToken, jellyfinAccountClosed, jellyfinTokenAlive, jellyfinTokenKnownDead } from "@/lib/jellyfinToken";
import { forgetBeat } from "@/lib/activity/presence";
import { revokeJellyfinDevices } from "@/lib/jellyfinRevoke";
import { logAuthEvent } from "@/lib/eventLogs";
import { logError } from "@/lib/logger";

/**
 * Ce que Jellyfin a dit du jeton d'une session, appliqué à une route d'API — une seule écriture de la
 * règle, pour le proxy et pour ce qui vit hors de lui (audit de sécurité du 10/12/2026, F48/F101).
 *
 * La règle est celle du proxy (revue du 20/10/2026, puis 07/12/2026) : la question à Jellyfin part en
 * arrière-plan, au plus une fois par heure (`jellyfinTokenAlive` garde ses réponses), et seule une
 * réponse déjà connue compte. Un jeton refusé ferme la session d'un **administrateur** aussitôt — il
 * a pu être rétrogradé, ou son cookie volé survivre au changement de mot de passe — et celle de tout
 * compte **désactivé ou supprimé** ; un compte ordinaire au jeton mort garde son flux en cours (une
 * position se rattrape) mais sa session n'est plus prolongée.
 *
 * Les signalements sont hors du matcher du proxy (A2, `HORS_PROXY`) et `reportCaller` ne vérifiait
 * que la signature, l'expiration et la ligne de session : un administrateur rétrogradé ou désactivé
 * dans Jellyfin, ou un cookie d'administrateur volé, qui n'appelait que `/api/reports*` gardait la
 * lecture de tous les signalements (captures, journaux figés avec adresses) jusqu'à sept jours — la
 * question n'étant posée que par le proxy, elle ne l'était jamais.
 *
 * Le proxy (`src/proxy.ts`) et `reportCaller` (`reportRequest.ts`) appellent tous deux ce module : un seul
 * endroit décide. Une règle qui change se change ici.
 */

/**
 * Gardée : une vérification qui lève sur le chemin de chaque page remplacerait la page par une
 * erreur. Dans le doute, on laisse passer — c'est l'ancien comportement.
 */
export async function tokenStillAccepted(session: SessionPayload): Promise<boolean> {
  try {
    return await jellyfinTokenAlive(session);
  } catch {
    return true;
  }
}

/** Ferme une session dont Jellyfin refuse le jeton : la ligne, l'appareil s'il n'est plus à personne, le verdict, la présence. */
export function closeRevokedSession(session: SessionPayload): void {
  void revokeJellyfinDevices([sessionDb.delete(session.jti)], "jeton refusé");
  logAuthEvent("token-refused", { user: session.jfUser ?? session.u });
  forgetJellyfinToken(session.jti);
  forgetBeat(session.jti);
}

/**
 * Ferme la session que ce navigateur avait, quand une entrée réussie vient d'en ouvrir une autre — un
 * lien de partage, une connexion Jellyfin, le compte local. Seul le cookie était remplacé à la
 * connexion : depuis que `/login` se montre malgré une session (`signedInElsewhere`, `src/proxy.ts`),
 * « Se reconnecter » laissait un appareil fantôme dans « Appareils connectés », et la fin de l'assistant
 * une session d'administration valable sept jours (24/12/2026). L'appareil Jellyfin est révoqué comme à
 * la déconnexion.
 *
 * Gardée : l'entrée a déjà réussi, un ménage qui lève ne doit pas la transformer en échec.
 */
export async function closeReplacedSession(req: NextRequest, why: string): Promise<void> {
  try {
    const previous = await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
    if (!previous?.jti) return;
    forgetBeat(previous.jti);
    void revokeJellyfinDevices([sessionDb.delete(previous.jti)], why);
  } catch (error) {
    logError("session.replace", error, { where: why });
  }
}

/**
 * Sur une route d'API : `alive` (rien de connu contre ce jeton), `dead` (refusé, la session continue
 * sans être prolongée) ou `closed` (refusé pour un administrateur ou un compte fermé : la session
 * vient d'être fermée, la route répond 401 avec `x-session-expired`). Une erreur de la base lève,
 * comme dans le proxy : un contrôle de sécurité qui échoue ne laisse pas passer.
 */
export function apiSessionVerdict(session: SessionPayload): "alive" | "dead" | "closed" {
  if (!session.jfToken) return "alive";
  const dead = jellyfinTokenKnownDead(session.jti);
  // Aussi sur un jeton déjà refusé : la question s'arrête là, sauf à demander une fois si le compte
  // est fermé (`jellyfinToken.ts`).
  void tokenStillAccepted(session);
  if (dead && (session.role === "admin" || jellyfinAccountClosed(session.jti))) {
    closeRevokedSession(session);
    return "closed";
  }
  return dead ? "dead" : "alive";
}
