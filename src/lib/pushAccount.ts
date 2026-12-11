import { getDb } from "@/lib/db";
import { jellyfin } from "@/lib/clients/jellyfin";
import { localAdmin } from "@/lib/settings/setup";
import { taskLog } from "@/lib/taskLog";

export { LOCAL_PUSH_PREFIX, localPushAccount, pushAccountOf } from "@/lib/pushAccountKey";
import { localPushAccount, pushAccountOf } from "@/lib/pushAccountKey";

// ─── Les abonnements du compte local d'avant ce changement ──────────────────────
//
// Rangés sous le nom nu, ils sont indiscernables de ceux d'un homonyme Jellyfin. Ils ne sont déplacés
// sous `local:` qu'une fois prouvé qu'aucun compte Jellyfin ne porte ce nom (liste lue, casse ignorée,
// comme Jellyfin) — une seule fois par nom, retenu dans `migrations_done` : un compte Jellyfin créé plus
// tard sous ce nom ne se fera jamais prendre ses abonnements. Avec un homonyme, rien ne bouge : les
// lignes nues restent à lui, et les appareils du compte local se rangent sous `local:` d'eux-mêmes au
// prochain renvoi de leur abonnement (`PushToggle`, une fois par jour au plus). Jellyfin injoignable :
// rien n'est décidé, on réessaie au prochain passage.

const MOVED = (name: string) => `push-local-account:moved:${name}`;
const HOMONYM = (name: string) => `push-local-account:homonym:${name}`;

type MigrationState = "moved" | "homonym" | null;

function migrationState(name: string): MigrationState {
  // Sur le chemin d'un envoi : une base illisible vaut « pas encore tranché », jamais une exception.
  try {
    const done = getDb().prepare("SELECT 1 FROM migrations_done WHERE name = ?");
    if (done.get(MOVED(name))) return "moved";
    if (done.get(HOMONYM(name))) return "homonym";
  } catch {
    /* rien de retenu */
  }
  return null;
}

/**
 * Déplace une fois les abonnements et préférences nus du compte local `name` sous `local:<name>`, si
 * aucun compte Jellyfin ne porte ce nom. Ne lève jamais : un échec laisse tout en place.
 */
export async function settleLocalPushAccount(name: string, users?: { Name?: string }[] | null): Promise<MigrationState> {
  try {
    const known = migrationState(name);
    if (known) return known;
    let list = users;
    if (list === undefined) list = await jellyfin.getUsers().catch(() => null);
    if (!list) return null;
    const lower = name.toLowerCase();
    const homonym = list.some((u) => u.Name?.toLowerCase() === lower);
    const db = getDb();
    const now = Date.now();
    let moved = 0;
    db.transaction(() => {
      if (!homonym) {
        const to = localPushAccount(name);
        // Un appareil déjà réabonné sous `local:` garde sa ligne (même point de terminaison : unique).
        moved = db.prepare("UPDATE OR IGNORE push_subscriptions SET user_id = ? WHERE user_id = ?").run(to, name).changes;
        db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").run(name);
        // Les choix déjà faits sous `local:` priment ; les anciens complètent.
        db.prepare(
          "INSERT OR IGNORE INTO notification_preferences (user_id, category, enabled, updated_at) SELECT ?, category, enabled, updated_at FROM notification_preferences WHERE user_id = ?"
        ).run(to, name);
      }
      db.prepare("INSERT OR IGNORE INTO migrations_done (name, done_at) VALUES (?, ?)").run(homonym ? HOMONYM(name) : MOVED(name), now);
    })();
    if (homonym) taskLog("notifications", `compte local « ${name} » homonyme d'un compte Jellyfin : ses anciens abonnements restent à ce compte`);
    else if (moved) taskLog("notifications", `compte local « ${name} » : ${moved} abonnement(s) rangé(s) à part des comptes Jellyfin`);
    return homonym ? "homonym" : "moved";
  } catch {
    return null;
  }
}

/** Le compte local, s'il existe (une lecture de réglages qui échoue n'en fait pas un). */
function localName(): string | null {
  try {
    return localAdmin()?.user ?? null;
  } catch {
    return null;
  }
}

/**
 * Pour un envoi adressé à un nom nu (une demande, un livre, un signalement — rangés sous le nom de la
 * session) : les clés d'abonnement à servir. Le nom du compte local n'atteint ses appareils (`local:`)
 * que si ses anciennes lignes ont été déplacées, c'est-à-dire si aucun compte Jellyfin ne portait ce nom ;
 * sinon le nom est celui du compte Jellyfin, et rien d'autre ne le reçoit.
 */
export function pushKeysFor(name: string): string[] {
  const local = localName();
  if (local && local === name && migrationState(name) === "moved") return [name, localPushAccount(name)];
  return [name];
}

/**
 * La clé de notifications d'une session, ses anciennes lignes déplacées d'abord s'il s'agit du compte
 * local (le premier passage seulement lit la liste des comptes Jellyfin). Pour les routes qui lisent ou
 * écrivent les abonnements et préférences de l'appelant.
 */
export async function pushAccountReady(session: { u: string; role: string; jfId?: string }): Promise<string> {
  const key = pushAccountOf(session);
  if (key !== session.u) await settleLocalPushAccount(session.u);
  return key;
}
