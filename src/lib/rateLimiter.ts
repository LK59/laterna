import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 10;

/**
 * Le nombre d'entrées qu'un compteur garde au plus (remédiation du 11/12/2026, F39, F59, F78).
 *
 * Chaque compteur gardait une entrée par clé jamais vue, une heure ou un quart d'heure, sans borne :
 * des noms de compte inventés (256 caractères chacun) ou des adresses tirées d'un /48 IPv6 faisaient
 * grossir le tas jusqu'à l'arrêt du processus — qui, en redémarrant, effaçait aussi tous les
 * compteurs. 20 000 entrées de ~200 octets : 4 Mo au pire par compteur.
 */
export const MAX_COUNTER_ENTRIES = 20_000;
/** Une clé plus longue est remplacée par son condensé : la mémoire d'une entrée ne dépend plus de l'appelant. */
const MAX_KEY_LENGTH = 128;
/** La case commune des clés arrivées compteur plein (`whenFull: "overflow"`). */
const OVERFLOW_KEY = "\u0000débordement";

export function boundedKey(key: string): string {
  return key.length <= MAX_KEY_LENGTH ? key : `#${createHash("sha256").update(key).digest("base64url")}`;
}

type Entry = { count: number; resetAt: number };

/**
 * Des compteurs à fenêtre fixe, bornés en nombre d'entrées.
 *
 * Plein, il balaie d'abord les entrées échues (au plus une fois par seconde : sous une rafale, ce
 * parcours ne doit pas se faire à chaque requête), puis, s'il l'est encore :
 *  - `evict` retire la plus ancienne — pour les compteurs par adresse, où l'expulsion ne profite qu'à
 *    qui dispose déjà d'assez d'adresses pour se passer de ce compteur ;
 *  - `overflow` range la nouvelle clé dans une case commune — pour le compteur par compte, dont une
 *    entrée vivante ne doit jamais pouvoir être poussée dehors : ce serait rendre à l'attaquant les
 *    essais de l'administrateur.
 */
class BoundedCounters {
  private readonly map = new Map<string, Entry>();
  private lastSweep = 0;

  constructor(
    private readonly windowMs: number,
    private readonly maxEntries: number,
    private readonly whenFull: "evict" | "overflow"
  ) {
    setInterval(() => this.sweep(Date.now()), windowMs).unref?.();
  }

  private sweep(now: number): void {
    this.lastSweep = now;
    for (const [key, entry] of this.map) if (now > entry.resetAt) this.map.delete(key);
  }

  /** La case où compter cette clé : la sienne, ou celle du débordement. */
  private slot(rawKey: string, now: number): string {
    const key = boundedKey(rawKey);
    if (this.map.has(key) || this.map.size < this.maxEntries) return key;
    if (now - this.lastSweep >= 1000) this.sweep(now);
    if (this.map.size < this.maxEntries) return key;
    if (this.whenFull === "evict") {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
      return key;
    }
    return OVERFLOW_KEY;
  }

  /** Compte une tentative ; `false` quand la fenêtre en a déjà `max`. */
  take(rawKey: string, max: number, now = Date.now()): boolean {
    const key = this.slot(rawKey, now);
    const entry = this.map.get(key);
    if (!entry || now > entry.resetAt) {
      // Retirée puis remise : l'ordre de la table reste celui des fenêtres ouvertes, le plus ancien
      // en tête — c'est lui que `evict` retire.
      this.map.delete(key);
      this.map.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    if (entry.count >= max) return false;
    entry.count++;
    return true;
  }

  /** L'entrée d'une clé, sans rien créer (la case du débordement si la sienne n'existe pas). */
  peek(rawKey: string): Entry | undefined {
    return this.map.get(boundedKey(rawKey)) ?? (this.whenFull === "overflow" ? this.map.get(OVERFLOW_KEY) : undefined);
  }

  refund(rawKey: string): void {
    const entry = this.peek(rawKey);
    if (entry && entry.count > 0) entry.count--;
  }

  get size(): number {
    return this.map.size;
  }
}

const attempts = new BoundedCounters(WINDOW_MS, MAX_COUNTER_ENTRIES, "evict");

/**
 * La clé d'une adresse (revue de sécurité du 20/10/2026) : une adresse IPv4 telle quelle, une IPv6
 * par son préfixe /64 — un abonné en reçoit un entier, et changer d'adresse à chaque essai y est
 * gratuit : compter l'adresse exacte ne freinait rien. Une IPv4 notée en IPv6 (`::ffff:1.2.3.4`)
 * redevient l'IPv4. `prefix: 48` regroupe par /48 — ce qu'un fournisseur peut confier à un seul
 * client, et plusieurs /64 coûtent aussi peu qu'un (le passage, §119).
 */
export function rateKey(ip: string, prefix: 64 | 48 = 64): string {
  const raw = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(raw);
  if (mapped) return mapped[1];
  if (!raw.includes(":")) return raw;
  const [head, tail = ""] = raw.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = raw.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, prefix / 16).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/${prefix}`;
}

export function checkRateLimit(rawIp: string): boolean {
  return attempts.take(rateKey(rawIp), MAX_ATTEMPTS);
}

/**
 * Rendre la place qu'une connexion **réussie** avait prise (15/10/2026, passe de nuit, BUREAU-2).
 *
 * Le compteur prenait chaque tentative, réussites comprises : un foyer derrière une même box, dix
 * appareils connectés dans le quart d'heure, et la onzième connexion — avec le bon mot de passe —
 * répondait « Trop de tentatives ». Cette nuit-là, les agents de test l'ont épuisé en se connectant
 * correctement. Seuls les échecs comptent désormais.
 *
 * La place est toujours **prise avant** l'appel à Jellyfin et rendue après le succès, et non
 * comptée après l'échec : sinon une rafale de requêtes parallèles passerait toute la vérification
 * avant que le premier échec ne soit inscrit — c'est exactement ce que fait un bourrage
 * d'identifiants. Rendre sa seule place ne permet rien de plus : dix échecs par quart d'heure et
 * par adresse, quoi qu'on intercale de connexions réussies.
 */
export function refundRateLimit(rawIp: string): void {
  attempts.refund(rateKey(rawIp));
}

/** Les secondes qui restent avant que l'adresse retrouve ses tentatives — le message le dit. */
export function rateLimitRetryAfterSeconds(rawIp: string): number {
  const entry = attempts.peek(rateKey(rawIp));
  if (!entry) return 0;
  return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
}

/**
 * Le refus des écrans de connexion : un code et le vrai temps restant (BUREAU-2). Le message en
 * dur, en français, annonçait « 15 minutes » quelle que soit la langue — l'écran de connexion est
 * atteint avant toute préférence — et même quand il ne restait qu'une minute. Le message reste
 * rempli pour qui ne lirait pas le code (DECISIONS.md §80).
 */
export function rateLimitedResponse(ip: string): NextResponse {
  const retryAfterS = rateLimitRetryAfterSeconds(ip);
  return NextResponse.json(
    { error: "Trop de tentatives, réessayez plus tard", code: "rate_limited", retryAfterS },
    { status: 429, headers: { "Retry-After": String(retryAfterS) } }
  );
}

/**
 * Par compte, en plus de l'adresse (revue de sécurité du 20/10/2026) : vingt échecs par heure pour un
 * même nom. Des adresses tournantes passaient le freinage par adresse sans limite, contre
 * l'administrateur local (chaque essai tient le serveur ~50 ms de scrypt) ou contre un compte
 * Jellyfin, que son propre verrouillage aurait fini par bloquer. Comme pour l'adresse, la place est
 * prise avant l'essai et rendue au succès.
 *
 * **Seulement depuis une adresse inconnue du compte** (remédiation du 11/12/2026, F7/F83) : ce
 * compteur ne regardait pas qui essayait, et vingt essais par heure d'un inconnu suffisaient à
 * refuser au propriétaire son propre mot de passe, indéfiniment. Les routes de connexion ne
 * l'interrogent plus pour une adresse d'où le compte s'est déjà connecté (`loginGuard.ts`) — le
 * freinage par adresse reste, lui, appliqué à tous.
 *
 * Borné (F59) : un nom de compte est une donnée anonyme. Plein, les nouveaux noms partagent une case
 * commune plutôt que de pousser dehors le compteur d'un compte vivant.
 */
const ACCOUNT_WINDOW_MS = 60 * 60_000;
const ACCOUNT_MAX_FAILURES = 20;
const accountAttempts = new BoundedCounters(ACCOUNT_WINDOW_MS, MAX_COUNTER_ENTRIES, "overflow");

const accountKey = (name: string) => name.trim().toLowerCase();

export function checkAccountRateLimit(name: string, now = Date.now()): boolean {
  const key = accountKey(name);
  if (!key) return true;
  return accountAttempts.take(key, ACCOUNT_MAX_FAILURES, now);
}

/** Le refus d'un compte trop essayé : la même forme que celui d'une adresse. */
export function accountRateLimitedResponse(name: string, now = Date.now()): NextResponse {
  const entry = accountAttempts.peek(accountKey(name));
  const retryAfterS = entry ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 60;
  return NextResponse.json(
    { error: "Trop de tentatives, réessayez plus tard", code: "rate_limited", retryAfterS },
    { status: 429, headers: { "Retry-After": String(retryAfterS) } }
  );
}

export function refundAccountRateLimit(name: string): void {
  accountAttempts.refund(accountKey(name));
}

/** Pour les tests : combien d'entrées le compteur par compte garde. */
export function accountCounterSizeForTests(): number {
  return accountAttempts.size;
}

/** Pour les tests : combien d'entrées le compteur par adresse garde. */
export function addressCounterSizeForTests(): number {
  return attempts.size;
}

export type RateLimiter = ((key: string) => boolean) & {
  /** Rendre la place qu'une tentative réussie avait prise — seuls les échecs comptent alors. */
  refund(key: string): void;
  /** Pour les tests : combien d'entrées il garde. */
  readonly size: number;
};

/**
 * Un limiteur à fenêtre fixe. Borné depuis le 11/12/2026 (F39, F78) : plein, il retire la fenêtre la
 * plus ancienne — ses appelants comptent par adresse ou par compte, et l'expulsion ne profite qu'à qui
 * dispose déjà de milliers d'adresses.
 */
export function createRateLimiter(max: number, windowMs: number, maxEntries = MAX_COUNTER_ENTRIES): RateLimiter {
  const store = new BoundedCounters(windowMs, maxEntries, "evict");
  const limiter = (key: string): boolean => store.take(key, max);
  return Object.defineProperties(limiter, {
    refund: { value: (key: string) => store.refund(key) },
    size: { get: () => store.size },
  }) as RateLimiter;
}
