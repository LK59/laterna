// Sans dépendance : lu aussi par `passage/service.ts`, que `db.ts` importe.

/**
 * Sous quel nom un compte reçoit ses notifications — ses abonnements push et ses préférences de
 * notification (P6, remédiation de l'audit, 11/12/2026).
 *
 * Les deux tables étaient rangées sous le nom nu de la session (`session.u`), que le compte local de
 * secours et les comptes Jellyfin écrivent de la même façon. Un compte Jellyfin ordinaire homonyme du
 * compte local partageait donc ses abonnements : il recevait les annonces réservées aux
 * administrateurs (F76 avait seulement coupé l'envoi à ce nom), et ses réglages étaient ceux de
 * l'autre. Le compte local est désormais rangé sous `local:<nom>` — Jellyfin n'accepte pas « : » dans
 * un nom d'utilisateur, aucun compte Jellyfin ne peut donc s'y trouver. Les comptes Jellyfin et les
 * sessions de partage gardent leur nom nu : rien ne bouge pour eux.
 *
 * Une session est celle du compte local quand elle est administrateur sans identité Jellyfin — la même
 * règle que `verifySessionFull` (F22).
 */
export const LOCAL_PUSH_PREFIX = "local:";

export function localPushAccount(name: string): string {
  return `${LOCAL_PUSH_PREFIX}${name}`;
}

export function pushAccountOf(session: { u: string; role: string; jfId?: string }): string {
  return session.role === "admin" && !session.jfId ? localPushAccount(session.u) : session.u;
}
