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
 * faire monter le compteur de Jellyfin qu'à la moitié de son seuil (deux essais au moins quand le seuil
 * le permet, `unknownAddressCeiling`), lu chez Jellyfin et réservé d'un seul pas, essais en vol compris
 * (`reserveLoginAttempts`). Le propriétaire chez lui se connecte donc toujours ; un inconnu ne peut ni
 * désactiver le compte, ni le fermer à son propriétaire.
 *
 * Le prix, assumé : pendant une attaque — ou après la moitié du seuil d'échecs depuis des adresses
 * inconnues —, une connexion depuis une adresse jamais vue (un téléphone en itinérance) est refusée
 * jusqu'à une connexion réussie depuis une adresse connue, ou ailleurs chez Jellyfin (ce qui remet son
 * compteur à zéro). Avant, la même situation désactivait le compte. Réglez `LoginAttemptsBeforeLockout`
 * à dix ou plus chez Jellyfin : au défaut (trois), le propriétaire n'a qu'un essai après ceux d'un inconnu.
 */
import { getDb } from "@/lib/db";
import { jellyfin } from "@/lib/clients/jellyfin";
import { loginAccountKey, rateKey } from "@/lib/rateLimiter";
import { UpstreamUnreachableError } from "@/lib/http";

export { loginAccountKey };

/**
 * Le compte local (`.env` ou assistant), tel que les compteurs de connexion le rangent : à part des comptes
 * Jellyfin (revue R3, §6). Rangé sous son nom nu, un compte Jellyfin ordinaire du même nom rendait ses
 * propres adresses « connues » du compte local — et, depuis chez lui, essayait le mot de passe
 * administrateur sans compteur par compte. Le caractère nul ne peut figurer dans aucun nom que Jellyfin
 * accepte : aucun compte Jellyfin ne peut porter cette clé.
 */
export function localLoginAccount(user: string): string {
  return `\u0000local:${user}`;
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
 * Combien de temps une lecture du compteur de Jellyfin sert à toutes les connexions d'un même compte.
 *
 * Revue R3 du 11/12/2026, §2 : un compte « retenu » (sa moitié atteinte) relisait `/Users` à chaque
 * requête refusée, sans plafond — une lecture avec la clé d'administration par requête anonyme, vers le
 * serveur qui sert aussi la lecture. Relue au plus toutes les cinq secondes, et chaque échec réglé entre
 * deux lectures est ajouté à la main : la valeur gardée ne sous-estime que ce que d'autres clients de
 * Jellyfin (la télévision) ratent dans ces cinq secondes.
 */
const STATE_TTL_MS = 5_000;
/**
 * Les comptes suivis en même temps. Une entrée ne vit que tant qu'un essai est en vol ou que sa lecture
 * sert encore (`STATE_TTL_MS`) : la table ne retient que l'activité des dernières secondes. Pleine, tout
 * nom nouveau partage une case commune — ses essais en vol et ses échecs comptent pour tous les noms qui
 * la partagent, ce qui ne peut que freiner davantage, jamais oublier un compte attaqué.
 */
const MAX_TRACKED_ACCOUNTS = 20_000;
const OVERFLOW_KEY = "\u0000débordement";

interface LockoutState {
  /** Le seuil de verrouillage du compte, `null` quand Jellyfin n'en applique aucun. */
  threshold: number | null;
  /** Ses échecs depuis sa dernière connexion réussie, selon Jellyfin. */
  count: number;
}

interface Reading {
  /** `null` : aucun compte de ce nom chez Jellyfin (il ne comptera rien). */
  state: LockoutState | null;
  at: number;
  /** `failures` au moment où la lecture est *partie* : ce qui a échoué depuis est ajouté à son compte. */
  failuresAtRead: number;
}

interface Tracked {
  /** Les essais réservés et pas encore réglés — partis chez Jellyfin ou sur le point de l'être. */
  inFlight: number;
  /** Les échecs réglés depuis la création de l'entrée ; ne vaut que comparé à `failuresAtRead`. */
  failures: number;
  /** Les requêtes qui attendent une lecture : l'entrée ne doit pas être balayée sous elles. */
  waiting: number;
  reading: Reading | null;
  pending: Promise<Reading | undefined> | null;
  touchedAt: number;
}

const tracked = new Map<string, Tracked>();
let lastSweep = 0;

function sweep(now: number): void {
  lastSweep = now;
  for (const [key, t] of tracked) {
    if (t.inFlight === 0 && t.waiting === 0 && !t.pending && now - t.touchedAt >= STATE_TTL_MS) tracked.delete(key);
  }
}

function trackedFor(key: string, now: number): { key: string; t: Tracked } {
  let slot = key;
  if (!tracked.has(slot) && tracked.size >= MAX_TRACKED_ACCOUNTS) {
    if (now - lastSweep >= 1000) sweep(now);
    if (tracked.size >= MAX_TRACKED_ACCOUNTS) slot = OVERFLOW_KEY;
  }
  let t = tracked.get(slot);
  if (!t) {
    t = { inFlight: 0, failures: 0, waiting: 0, reading: null, pending: null, touchedAt: now };
    tracked.set(slot, t);
  }
  t.touchedAt = now;
  return { key: slot, t };
}

/** Pour les tests : repartir de rien. */
export function resetLoginGuardForTests(): void {
  tracked.clear();
  lastSweep = 0;
  tableReady = false;
}

/** Pour les tests : combien de comptes sont suivis. */
export function trackedAccountsForTests(): number {
  return tracked.size;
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
  } catch (err) {
    // Jellyfin lui-même ne répond pas : la connexion échouerait de toute façon, et l'essayer quand même
    // ajoutait son propre délai à celui de cette lecture — 8 s puis 10 s, quand un Jellyfin figé devait
    // répondre 502 en moins de 11 (`amont-delais.test.ts`). La panne remonte, la route répond 502.
    if (err instanceof UpstreamUnreachableError) throw err;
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
 * Jusqu'où les adresses inconnues peuvent faire monter le compteur de Jellyfin.
 *
 * La moitié du seuil — mais jamais moins de deux essais quand le seuil en laisse au moins un après eux
 * (revue R3, §5). Au seuil par défaut de Jellyfin (trois), la moitié valait **un** : une seule faute de
 * frappe, d'où que ce soit, fermait toute adresse jamais vue — le premier appareil, le nouveau
 * téléphone — jusqu'à un succès ailleurs, et la forme sans espace finale d'un mot de passe juste n'était
 * plus essayée. Trois → deux, cinq → deux, dix → cinq (inchangé), deux → un, un → aucun.
 */
export function unknownAddressCeiling(threshold: number): number {
  return Math.max(Math.floor(threshold / 2), Math.min(2, threshold - 1));
}

/** Les essais accordés à une connexion, et ce qu'elle en fait. */
export interface LoginAttempts {
  /** Combien de formes du mot de passe peuvent partir chez Jellyfin : 0, la connexion est retenue. */
  readonly granted: number;
  /** Un essai est revenu (réussi ou non) — à appeler une fois par essai parti. */
  settle(ok: boolean): void;
  /** Rend les essais accordés et pas faits (la première forme a réussi, ou une exception). */
  release(): void;
}

/** La lecture qui sert à ce compte : celle gardée, celle en cours, ou une nouvelle. */
function readingFor(t: Tracked, shared: boolean, name: string, now: number): Reading | Promise<Reading | undefined> {
  // La case commune du débordement mêle plusieurs noms : sa lecture ne vaut pour aucun autre.
  if (!shared) {
    if (t.reading && now - t.reading.at < STATE_TTL_MS) return t.reading;
    if (t.pending) return t.pending;
  }
  // Pris au départ de la lecture : un échec réglé pendant qu'elle court y est peut-être déjà, peut-être
  // pas — il est compté en plus. Compter deux fois freine un instant ; une fois de moins désactiverait.
  const failuresAtRead = t.failures;
  const pending = lockoutState(name).then((state) => (state === undefined ? undefined : { state, at: now, failuresAtRead }));
  if (shared) return pending;
  t.pending = pending;
  void pending.then(
    (r) => {
      // Une connexion réussie pendant la lecture l'a écartée : sa valeur date d'avant la remise à zéro.
      if (t.pending !== pending) return;
      t.pending = null;
      t.reading = r ?? null;
    },
    () => {
      // Jellyfin injoignable : chaque appelant reçoit la panne ; la prochaine connexion relira.
      if (t.pending === pending) t.pending = null;
    }
  );
  return pending;
}

/**
 * Réserve les essais d'une connexion avant qu'ils partent chez Jellyfin (F20, revue R3 §1).
 *
 * Depuis une adresse **connue**, tout est accordé sans lecture : le propriétaire chez lui garde la part du
 * seuil que les inconnus ne peuvent pas prendre. Ses essais sont tout de même comptés en vol, pour que
 * ceux d'une adresse inconnue les voient.
 *
 * Depuis une adresse **inconnue**, toujours d'après le compteur de Jellyfin — qui survit aux redémarrages,
 * lui : une mémoire d'ici qui repartait de zéro à chaque déploiement rouvrait un essai sans lecture à
 * chaque fois (revue R3, §1, défaut 3). Le contrôle et la réservation se font **dans le même pas
 * synchrone**, après la lecture : vérifier dans une fonction et compter dans l'appelant laissait toutes
 * les requêtes d'une rafale parallèle lire le même compteur avant qu'aucune ne l'incrémente — dix
 * `POST` simultanés d'une seule adresse partaient tous, et désactivaient le compte.
 *
 * Compté : le compteur de Jellyfin à la lecture, les échecs réglés depuis, les essais en vol. Une liste
 * illisible laisse passer — Jellyfin injoignable refusera de toute façon la connexion, et une clé
 * d'administration en panne ne doit pas fermer la porte. Les deux formes d'un mot de passe (`wanted` = 2,
 * celle sans espace finale) sont réservées ensemble ; s'il ne reste qu'une place, seule la forme donnée
 * part — jamais un essai au-delà du plafond.
 */
export async function reserveLoginAttempts(name: string, wanted: number, known: boolean, now = Date.now()): Promise<LoginAttempts> {
  const accountKey = loginAccountKey(name);
  if (!accountKey) return attemptsFor(null, wanted);
  if (known) {
    const { t } = trackedFor(accountKey, now);
    return attemptsFor(t, wanted);
  }
  const { key, t } = trackedFor(accountKey, now);
  t.waiting++;
  let reading: Reading | undefined;
  try {
    const r = readingFor(t, key === OVERFLOW_KEY, name, now);
    reading = r instanceof Promise ? await r : r;
  } finally {
    t.waiting--;
  }
  // ── Rien ne rend la main d'ici au retour : le contrôle et la réservation sont un seul pas. ──
  let granted = wanted;
  const state = reading?.state;
  if (reading && state && state.threshold !== null) {
    const used = state.count + Math.max(0, t.failures - reading.failuresAtRead) + t.inFlight;
    granted = Math.max(0, Math.min(wanted, unknownAddressCeiling(state.threshold) - used));
  }
  t.touchedAt = Date.now();
  return attemptsFor(t, granted);
}

function attemptsFor(t: Tracked | null, granted: number): LoginAttempts {
  if (t) t.inFlight += granted;
  let open = granted;
  const give = (n: number) => {
    if (!t || n <= 0) return;
    t.inFlight = Math.max(0, t.inFlight - n);
    t.touchedAt = Date.now();
  };
  return {
    granted,
    settle(ok: boolean) {
      if (open <= 0) return;
      open--;
      give(1);
      if (!t) return;
      if (ok) {
        // Jellyfin vient de remettre son compteur à zéro : la valeur gardée, et celle qu'une lecture en
        // cours rapporterait, datent d'avant.
        t.reading = null;
        t.pending = null;
      } else {
        // Sans réponse (Jellyfin injoignable) aussi : on ne sait pas s'il l'a compté.
        t.failures++;
      }
    },
    release() {
      give(open);
      open = 0;
    },
  };
}

// Les entrées refroidies partent d'elles-mêmes : sans quoi la table ne serait balayée que pleine.
setInterval(() => sweep(Date.now()), 60_000).unref?.();
