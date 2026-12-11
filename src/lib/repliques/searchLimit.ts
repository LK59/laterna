import { boundedKey, createRateLimiter, MAX_COUNTER_ENTRIES } from "@/lib/rateLimiter";

/**
 * Ce qu'un compte peut demander à la recherche de répliques (DECISIONS.md §88), en plus de la borne
 * commune des recherches (120 par minute, la route) — audit du 10/12/2026, F74, arbitrages A10 b et P4
 * du 11/12/2026.
 *
 * Chaque recherche tient la boucle d'événements le temps de ses requêtes SQLite, synchrones. Une
 * question « mot rare + début de mot vague » (`zebra thi`) fait encore dérouler par FTS5 toute
 * l'expansion du début de mot : mesuré sur une copie de l'index réel, p50 32 ms, p95 107 ms, max 167 ms
 * — 13 à 20 s de boucle par minute et par compte sous la seule borne de 120. Le correctif à la source
 * (`f9d0366e`) faisait perdre des films à 71 puis 112 questions sur plus de 3 000 : il a été annulé
 * (`ed14cdda`). La borne porte donc sur ce qu'un compte consomme, deux façons :
 *
 * - **le nombre** : `DIALOGUE_SEARCHES_PER_MINUTE` recherches par minute (A10 b). Une question tapée en
 *   coûte quelques-unes (une par arrêt de frappe de 350 ms, `useDialogueSearch`) ;
 * - **le temps** : `DIALOGUE_TIME_PER_MINUTE_MS` de recherche par minute (P4), mesuré autour de
 *   `searchDialogue`. Le budget se juge avant la recherche, sur ce qui est déjà dépensé : une recherche
 *   commencée va à son terme (une requête SQLite ne s'interrompt pas — better-sqlite3 n'expose ni
 *   `sqlite3_interrupt` ni gestionnaire de progression), et c'est la suivante qui est refusée. Il ne mord
 *   qu'au-delà de 150 ms par recherche en moyenne sur une minute pleine — la forme pathologique, jamais
 *   une recherche ordinaire (« je suis », la plus lourde du banc, 106 ms). Au pire, un compte tient donc
 *   la boucle ~3 s par minute plus une recherche, au lieu de 20 s.
 *
 * Un budget **par recherche** a été écarté : la recherche stricte est la réponse, et la couper perdrait
 * des films (le critère qui a fait annuler `f9d0366e`) ; les rattrapages ont déjà le leur
 * (`EXTRA_BUDGET_MS`, search.ts), qui n'en laisse partir aucun passé 40 ms.
 *
 * Aucune recherche faite par le serveur pour lui-même ne passe par ici : `searchDialogue` n'a qu'un
 * appelant, `GET /api/repliques`, déclenché par un compte (les questions et « Jusqu'ici » lisent les
 * sous-titres par `src/lib/ask/`, jamais l'index des répliques).
 */

export const DIALOGUE_SEARCHES_PER_MINUTE = 20;
export const DIALOGUE_TIME_PER_MINUTE_MS = 3000;
const WINDOW_MS = 60_000;

const searches = createRateLimiter(DIALOGUE_SEARCHES_PER_MINUTE, WINDOW_MS);

type Spent = { ms: number; resetAt: number };

/**
 * Le temps dépensé par compte, par fenêtres fixes d'une minute — bornées comme les compteurs
 * (`rateLimiter.ts`, F39/F59) : plein, l'entrée échue part d'abord, sinon la plus ancienne.
 */
const spent = new Map<string, Spent>();

function current(key: string, now: number): Spent | undefined {
  const entry = spent.get(key);
  if (entry && now > entry.resetAt) {
    spent.delete(key);
    return undefined;
  }
  return entry;
}

/** Les secondes avant que le compte retrouve ses recherches — ce que dit `Retry-After`. */
export function dialogueRetryAfterSeconds(account: string, now = Date.now()): number {
  const entry = current(boundedKey(account), now);
  return entry ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : WINDOW_MS / 1000;
}

/**
 * Une recherche de plus pour ce compte ? Le temps d'abord (rien n'est pris quand il refuse), puis le
 * nombre, qui prend sa place.
 */
export function dialogueSearchAllowed(account: string, now = Date.now()): boolean {
  const entry = current(boundedKey(account), now);
  if (entry && entry.ms >= DIALOGUE_TIME_PER_MINUTE_MS) return false;
  return searches(account);
}

/** Ce qu'une recherche a coûté, compté sur la fenêtre du compte. */
export function noteDialogueSearchTime(account: string, ms: number, now = Date.now()): void {
  const key = boundedKey(account);
  const entry = current(key, now);
  if (entry) {
    entry.ms += ms;
    return;
  }
  if (spent.size >= MAX_COUNTER_ENTRIES) {
    for (const [k, e] of spent) if (now > e.resetAt) spent.delete(k);
    if (spent.size >= MAX_COUNTER_ENTRIES) {
      const oldest = spent.keys().next().value;
      if (oldest !== undefined) spent.delete(oldest);
    }
  }
  spent.set(key, { ms, resetAt: now + WINDOW_MS });
}

/** Pour les tests : repartir de zéro. */
export function resetDialogueSearchLimitsForTests(): void {
  spent.clear();
}
