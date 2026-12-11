import { isIP } from "node:net";
import { rateKey } from "@/lib/rateLimiter";

/**
 * Le frein des essais ratés à l'entrée du passage (`/api/passage/redeem`, DECISIONS.md §119), route
 * publique.
 *
 * Seuls les **échecs** comptent : une personne qui recopie bien son code ne se bloque pas elle-même.
 * Par adresse cliente (`getClientIp`, qui ne croit `X-Forwarded-For` que d'un relais de confiance) :
 * cinq échecs en quinze minutes, et le sixième essai est refusé avant d'être regardé. Une IPv6 compte
 * par son préfixe /48 et non son /64 : un abonné peut recevoir un /48 entier, soit 65 536 /64 — autant
 * d'adresses neuves pour un seul attaquant (relecture de sécurité du 23/10/2026).
 *
 * Et pour toute l'installation, sur les codes seulement : 2 000 échecs en quinze minutes. Ce plafond
 * est aussi une porte qu'un anonyme peut fermer au foyer entier en l'atteignant exprès ; à cent, un
 * script modeste bloquait l'entrée par code en permanence. Relevé, il reste sans espoir pour qui
 * cherche un code :
 *   - un code a 32⁸ = 2⁴⁰ ≈ 1,1 × 10¹² valeurs (40 bits) ;
 *   - par fenêtre de 15 min, 2 000 essais touchent un code vivant avec une probabilité
 *     ≤ 2 000 × n / 2⁴⁰ ≈ 1,8 × 10⁻⁹ × n, n étant le nombre de codes vivants à cet instant (un ou
 *     deux au plus : un code vit quinze minutes et sert une fois) ;
 *   - même avec un code vivant en permanence, un an de saturation (35 040 fenêtres) donne
 *     35 040 × 2 000 / 2⁴⁰ ≈ 6,4 × 10⁻⁵.
 * Le jeton (256 bits) n'a pas besoin du plafond global ; il passe quand même par celui de l'adresse.
 *
 * L'état vit sur `globalThis` comme le cache du serveur : une copie du module par point d'entrée
 * compterait à part (CLAUDE.md, « The cache's state lives on globalThis »).
 */
export const PASSAGE_FAILURES_PER_ADDRESS = 5;
export const PASSAGE_CODE_FAILURES_GLOBAL = 2000;
export const PASSAGE_FAILURE_WINDOW_MS = 15 * 60_000;
/**
 * Au plus tant d'adresses suivies à la fois (audit du 10/12/2026, F23). La carte ne perdait une adresse
 * qu'une fois sa fenêtre passée, et chaque échec la parcourait **entière** au-delà de 5 000 : une adresse
 * cliente lue de `X-Forwarded-For` sans relais de confiance (le défaut, depuis un pair privé) en
 * fabriquait une neuve par requête, de 15 Ko chacune, et la boucle d'évènements y passait. Elle est
 * maintenant rangée par fin de fenêtre (une adresse renouvelée repasse en queue) : le ménage ne lit que
 * la tête, et au-delà de ce plafond la plus ancienne s'en va.
 */
export const PASSAGE_TRACKED_ADDRESSES = 10_000;

interface Counter {
  count: number;
  resetAt: number;
  /** Le blocage de cette fenêtre a déjà été écrit au journal (F44). */
  blockLogged?: boolean;
}
interface State {
  byAddress: Map<string, Counter>;
  global: Counter;
}

const KEY = Symbol.for("cine-app.passageAttempts");
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[KEY] ??= { byAddress: new Map(), global: { count: 0, resetAt: 0 } });
}

function live(c: Counter | undefined, now: number): number {
  return c && now < c.resetAt ? c.count : 0;
}

/**
 * La clé d'une adresse. Ce qui n'est pas une adresse IP — une valeur d'`X-Forwarded-For` crue sans
 * relais de confiance peut être n'importe quelle chaîne, jusqu'à 16 Ko — tombe dans **un seul**
 * compteur : qui en fabrique se freine lui-même, et aucune clé ne pèse plus qu'une adresse (F23).
 * `unknown` (pas d'adresse du tout, `getClientIp`) y tombe aussi, comme avant où il était déjà unique.
 */
function addressKey(ip: string): string {
  const bare = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  return isIP(bare) ? rateKey(ip, 48) : "non-ip";
}

/** Ce client — ou l'installation entière pour un code — a-t-il épuisé ses essais ? */
export function passageBlocked(ip: string, kind: "token" | "code", now = Date.now()): boolean {
  const s = state();
  if (live(s.byAddress.get(addressKey(ip)), now) >= PASSAGE_FAILURES_PER_ADDRESS) return true;
  return kind === "code" && live(s.global, now) >= PASSAGE_CODE_FAILURES_GLOBAL;
}

/** Le ménage : les fenêtres passées en tête, puis les plus anciennes au-delà du plafond. Amorti O(1). */
function trim(s: State, now: number): void {
  for (const [k, c] of s.byAddress) {
    if (now < c.resetAt && s.byAddress.size < PASSAGE_TRACKED_ADDRESSES) break;
    s.byAddress.delete(k);
  }
}

/** Un échec de plus. */
export function notePassageFailure(ip: string, kind: "token" | "code", now = Date.now()): void {
  const s = state();
  const key = addressKey(ip);
  const entry = s.byAddress.get(key);
  if (entry && now < entry.resetAt) entry.count += 1;
  else {
    // Supprimée puis remise : une fenêtre neuve passe en queue, la carte reste rangée par `resetAt`.
    s.byAddress.delete(key);
    trim(s, now);
    s.byAddress.set(key, { count: 1, resetAt: now + PASSAGE_FAILURE_WINDOW_MS });
  }
  if (kind === "code") {
    if (now >= s.global.resetAt) s.global = { count: 1, resetAt: now + PASSAGE_FAILURE_WINDOW_MS };
    else s.global.count += 1;
  }
}

export type PassageAttempt =
  | { blocked: true; /** Premier refus de la fenêtre pour cette adresse (ou pour le plafond global) : à écrire au journal. */ firstBlock: boolean }
  | { blocked: false; /** L'essai a réussi, ou n'a pas eu lieu (409) : rendu. */ refund: () => void };

/**
 * L'essai, compté **avant** d'être regardé (audit du 10/12/2026, F62 — comme `checkRateLimit` le fait
 * pour la connexion). La route ne comptait un échec qu'après `await verifySessionToken(...)` et
 * `await redeemPassage(...)` : un cookie bidon `x.AAAA` suffisait à faire attendre une vérification
 * WebCrypto, et toutes les requêtes d'une rafale passaient le contrôle avant que la première ne soit
 * comptée — au-delà des cinq par adresse et des 2 000 de l'installation. Ici le contrôle et le compte
 * sont un seul pas synchrone ; une réussite (ou un 409, rien d'essayé) rend sa place avec `refund`.
 *
 * Bloqué, `firstBlock` dit si c'est le premier refus de la fenêtre : le journal n'en garde qu'un par
 * adresse (et un pour le plafond global) et non un par requête — un anonyme faisait tourner les vingt
 * archives de `auth.log` à coups de 429, effaçant les vraies connexions (F44).
 */
export function reservePassageAttempt(ip: string, kind: "token" | "code", now = Date.now()): PassageAttempt {
  const s = state();
  const key = addressKey(ip);
  const entry = s.byAddress.get(key);
  if (entry && live(entry, now) >= PASSAGE_FAILURES_PER_ADDRESS) {
    const firstBlock = !entry.blockLogged;
    entry.blockLogged = true;
    return { blocked: true, firstBlock };
  }
  if (kind === "code" && live(s.global, now) >= PASSAGE_CODE_FAILURES_GLOBAL) {
    const firstBlock = !s.global.blockLogged;
    s.global.blockLogged = true;
    return { blocked: true, firstBlock };
  }
  notePassageFailure(ip, kind, now);
  const counted = s.byAddress.get(key)!;
  const global = kind === "code" ? s.global : null;
  let refunded = false;
  return {
    blocked: false,
    refund: () => {
      if (refunded) return;
      refunded = true;
      // Le même compteur seulement : une fenêtre renouvelée entre-temps ne doit rien à celle-ci.
      if (s.byAddress.get(key) === counted && counted.count > 0) counted.count -= 1;
      if (global && s.global === global && global.count > 0) global.count -= 1;
    },
  };
}

/**
 * La durée minimale d'une réponse de l'entrée, réussie ou non : un refus « inconnu » ne doit pas se
 * distinguer d'un refus « déjà servi » ou « session fermée » par son temps (ce dernier lit la base et
 * déchiffre). Un objet et non une constante : les tests la ramènent à zéro, sauf celui qui la mesure.
 */
export const passageTiming = { floorMs: 400 };

/** Pour les tests : combien d'adresses sont suivies. */
export function passageTrackedAddresses(): number {
  return state().byAddress.size;
}

/** Pour les tests. */
export function resetPassageAttempts(): void {
  const s = state();
  s.byAddress.clear();
  s.global = { count: 0, resetAt: 0 };
}
