/**
 * Ce qui protège un compte des essais d'un inconnu sans fermer la porte à son propriétaire
 * (remédiation du 11/12/2026, F7/F83 et F20).
 *
 * Deux défauts, une même cause : les compteurs de la connexion ne regardaient pas *qui* essayait.
 *
 *  - Le compteur par compte (`checkAccountRateLimit`, vingt échecs par heure) refusait ensuite tout le
 *    monde, mot de passe juste compris : vingt requêtes par heure d'un anonyme suffisaient à interdire à
 *    l'administrateur, ou à n'importe quel compte du foyer dont on devine le prénom, de se reconnecter.
 *  - Chaque essai transmis à Jellyfin compte chez lui (`InvalidLoginAttemptCount`), et son verrouillage
 *    (`LoginAttemptsBeforeLockout`, dix sur cette installation au 11/12/2026, trois ou cinq par défaut)
 *    *désactive* le compte jusqu'à ce qu'un administrateur le réactive — pour tous les clients Jellyfin,
 *    la télévision comprise. Vingt essais par heure passaient bien au-delà.
 *
 * La règle : une **adresse connue** du compte — d'où il s'est déjà connecté avec succès (son /64 en
 * IPv6), ces 90 derniers jours — n'est jamais freinée par compte, et garde pour elle la seconde moitié
 * du crédit de Jellyfin. Une adresse inconnue est freinée par compte (vingt échecs par heure) et ne peut
 * faire monter le compteur de Jellyfin qu'à la moitié de son seuil. Le propriétaire chez lui se connecte
 * donc toujours ; un inconnu ne peut ni désactiver le compte, ni le fermer à son propriétaire.
 *
 * Le prix, assumé : pendant une attaque — ou après la moitié du seuil d'échecs depuis des adresses
 * inconnues —, une connexion depuis une adresse jamais vue (un téléphone en itinérance) est refusée
 * jusqu'à une connexion réussie depuis une adresse connue, ou ailleurs chez Jellyfin (ce qui remet son
 * compteur à zéro). Avant, la même situation désactivait le compte.
 */
import { getDb } from "@/lib/db";
import { jellyfin } from "@/lib/clients/jellyfin";
import { rateKey } from "@/lib/rateLimiter";

/** Le nom d'un compte tel que les compteurs le rangent : Jellyfin compare les noms sans la casse. */
export function loginAccountKey(name: string): string {
  return name.trim().toLowerCase();
}

// ─── Les adresses connues ─────────────────────────────────────────────────────

const KNOWN_MAX_AGE_MS = 90 * 24 * 60 * 60_000;
/** Assez pour une maison, un travail, un téléphone qui change de /64 ; pas une liste qui grandit. */
const KNOWN_PER_ACCOUNT = 10;

let tableReady = false;

/**
 * Sa propre table, créée ici plutôt que dans `migrate()` : rien d'autre ne la lit. Seule une connexion
 * réussie y écrit — un inconnu ne peut pas la faire grandir.
 */
function loginDb() {
  const db = getDb();
  if (!tableReady) {
    db.exec(`CREATE TABLE IF NOT EXISTS login_addresses (
      account    TEXT    NOT NULL,
      address    TEXT    NOT NULL,
      last_ok_at INTEGER NOT NULL,
      PRIMARY KEY (account, address)
    )`);
    tableReady = true;
  }
  return db;
}

/** L'adresse telle que les compteurs la comptent ; aucune pour une connexion sans adresse connue. */
function addressKey(ip: string): string | null {
  if (!ip || ip === "unknown") return null;
  return rateKey(ip);
}

/**
 * Ce compte s'est-il déjà connecté avec succès depuis cette adresse ? Gardé : une base illisible rend
 * « inconnue » — les limites s'appliquent comme à tout le monde, ce qui était la règle d'avant.
 */
export function isKnownLoginAddress(name: string, ip: string, now = Date.now()): boolean {
  const address = addressKey(ip);
  const account = loginAccountKey(name);
  if (!address || !account) return false;
  try {
    return !!loginDb()
      .prepare("SELECT 1 FROM login_addresses WHERE account = ? AND address = ? AND last_ok_at >= ?")
      .get(account, address, now - KNOWN_MAX_AGE_MS);
  } catch {
    return false;
  }
}

/**
 * Retenir l'adresse d'une connexion réussie, sous chacun des noms donnés (celui tapé, celui que
 * Jellyfin renvoie). Ne lève jamais : une connexion réussie ne doit pas échouer pour un registre.
 */
export function rememberLoginAddress(names: readonly string[], ip: string, now = Date.now()): void {
  const address = addressKey(ip);
  if (!address) return;
  const accounts = [...new Set(names.map(loginAccountKey).filter(Boolean))];
  if (accounts.length === 0) return;
  try {
    const db = loginDb();
    const upsert = db.prepare(
      "INSERT INTO login_addresses (account, address, last_ok_at) VALUES (?, ?, ?) ON CONFLICT(account, address) DO UPDATE SET last_ok_at = excluded.last_ok_at"
    );
    const keepRecent = db.prepare(
      "DELETE FROM login_addresses WHERE account = ? AND address NOT IN (SELECT address FROM login_addresses WHERE account = ? ORDER BY last_ok_at DESC LIMIT ?)"
    );
    const dropOld = db.prepare("DELETE FROM login_addresses WHERE last_ok_at < ?");
    db.transaction(() => {
      for (const account of accounts) {
        upsert.run(account, address, now);
        keepRecent.run(account, account, KNOWN_PER_ACCOUNT);
      }
      dropOld.run(now - KNOWN_MAX_AGE_MS);
    })();
  } catch {
    /* rien : la connexion est faite */
  }
}

// ─── Le crédit de Jellyfin ────────────────────────────────────────────────────

/**
 * Les comptes qui ont échoué chez Jellyfin depuis leur dernière connexion réussie — seuls ceux-là font
 * lire à Jellyfin où en est son compteur. Le premier essai d'un compte sans échec ne coûte donc aucun
 * appel de plus ; le second (la forme sans espace finale comprise) le lit. Bornée : pleine, tout nom
 * nouveau est traité comme ayant échoué (lu à chaque fois) plutôt que d'oublier un compte attaqué.
 */
const MAX_FAILED_ACCOUNTS = 20_000;
const failedSinceSuccess = new Map<string, number>();
let failedOverflow = false;
/** Les essais partis chez Jellyfin et pas encore revenus : une rafale parallèle ne lit pas le même compteur. */
const inFlight = new Map<string, number>();

/** Pour les tests : repartir de rien. */
export function resetLoginGuardForTests(): void {
  failedSinceSuccess.clear();
  inFlight.clear();
  failedOverflow = false;
  tableReady = false;
}

interface LockoutState {
  /** Le seuil de verrouillage du compte, `null` quand Jellyfin n'en applique aucun. */
  threshold: number | null;
  /** Ses échecs depuis sa dernière connexion réussie, selon Jellyfin. */
  count: number;
}

type JellyfinPolicy = { IsAdministrator?: boolean; InvalidLoginAttemptCount?: number; LoginAttemptsBeforeLockout?: number };

/**
 * Où en est le verrouillage de ce compte chez Jellyfin. `undefined` : la liste des comptes est illisible
 * (on ne sait pas) ; `null` : aucun compte de ce nom (Jellyfin ne comptera rien).
 *
 * `LoginAttemptsBeforeLockout` : -1 désactive, 0 vaut le défaut de Jellyfin (trois essais, cinq pour un
 * administrateur), sinon le seuil lui-même — le compte est désactivé quand le compteur l'atteint.
 */
async function lockoutState(name: string): Promise<LockoutState | null | undefined> {
  let users: { Name?: string; Policy?: JellyfinPolicy }[];
  try {
    const listed: unknown = await jellyfin.getUsers();
    if (!Array.isArray(listed)) return undefined;
    users = listed as typeof users;
  } catch {
    return undefined;
  }
  const key = loginAccountKey(name);
  const user = users.find((u) => typeof u.Name === "string" && loginAccountKey(u.Name) === key);
  if (!user) return null;
  const raw = user.Policy?.LoginAttemptsBeforeLockout;
  const count = Math.max(0, user.Policy?.InvalidLoginAttemptCount ?? 0);
  if (typeof raw !== "number" || raw < 0) return { threshold: null, count };
  return { threshold: raw === 0 ? (user.Policy?.IsAdministrator ? 5 : 3) : raw, count };
}

/**
 * Cet essai peut-il partir chez Jellyfin depuis une adresse inconnue du compte ?
 *
 * Seulement tant que le compteur de Jellyfin, essais en vol compris, reste sous la moitié de son seuil :
 * l'autre moitié est gardée aux adresses connues. Une liste illisible laisse passer — Jellyfin injoignable
 * refusera de toute façon la connexion, et une clé d'administration en panne ne doit pas fermer la porte.
 */
export async function unknownAddressMayTry(name: string): Promise<boolean> {
  const key = loginAccountKey(name);
  if (!key) return true;
  if (!failedSinceSuccess.has(key) && !failedOverflow) return true;
  const state = await lockoutState(name);
  if (state === undefined) return true;
  if (state === null) {
    // Aucun compte de ce nom : Jellyfin ne comptera rien, inutile de relire sa liste au prochain essai.
    failedSinceSuccess.delete(key);
    return true;
  }
  if (state.threshold === null) return true;
  const ceiling = Math.floor(state.threshold / 2);
  return state.count + (inFlight.get(key) ?? 0) + 1 <= ceiling;
}

/** Un essai part chez Jellyfin : rend la fonction qui note sa réponse (réussi ou non). */
export function upstreamAttempt(name: string): (ok: boolean) => void {
  const key = loginAccountKey(name);
  inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
  let settled = false;
  return (ok: boolean) => {
    if (settled) return;
    settled = true;
    const left = (inFlight.get(key) ?? 1) - 1;
    if (left > 0) inFlight.set(key, left);
    else inFlight.delete(key);
    if (ok) {
      failedSinceSuccess.delete(key);
      return;
    }
    if (failedSinceSuccess.has(key)) return;
    if (failedSinceSuccess.size >= MAX_FAILED_ACCOUNTS) {
      failedOverflow = true;
      return;
    }
    failedSinceSuccess.set(key, Date.now());
  };
}
