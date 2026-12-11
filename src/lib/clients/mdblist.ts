import { config } from "@/lib/config";
import { kvCacheDb } from "@/lib/db";

/**
 * MDBList — les notes de plusieurs sources (Rotten Tomatoes, Metacritic, Letterboxd, Trakt…) pour un
 * identifiant IMDb, sur la clé unique du foyer et son quota quotidien (~1 000 appels).
 *
 * Sorti de la route le 11/12/2026 (audit F72) avec ce qui protège ce quota : un compte qui bouclait sur
 * des identifiants inventés (tt0000001, tt0000002…) le vidait en ~17 minutes, et plus aucune fiche non
 * encore en cache n'avait ses notes jusqu'au lendemain, pour personne. Mesuré le 11/12/2026 sur une
 * copie de la base : 7 notes en cache, au plus une demandée par jour — les budgets ci-dessous sont des
 * centaines de fois au-dessus de l'usage, et ne comptent que les appels réels (une note en cache ne
 * coûte rien).
 */

export interface MdbRatings {
  imdb: number | null;        // 0–100, display as /10 (÷10)
  tomatoes: number | null;    // 0–100 %
  tomatoesAudience: number | null;
  metacritic: number | null;  // 0–100
  metacriticUser: number | null;
  letterboxd: number | null;  // 0–100, display as /5 (÷20)
  trakt: number | null;       // 0–100 %
  tmdb: number | null;        // 0–100 %
}

/**
 * Un identifiant IMDb : `tt` et sept chiffres au moins — IMDb complète par des zéros (tt0000001), les
 * plus récents en ont huit. L'ancienne règle (`tt\d{6,8}`) admettait six chiffres, qu'aucun titre ne
 * porte, et refusait le neuvième qui viendra. Dix au plus : un chemin de mille chiffres n'est pas un titre.
 */
export const IMDB_ID_RE = /^tt\d{7,10}$/;

/** Appels réels à MDBList par compte et par jour (UTC) : cent fiches jamais ouvertes en un jour. */
export const ACCOUNT_DAILY_LOOKUPS = 100;
/**
 * Et pour tout le foyer, sous le quota du fournisseur : plusieurs comptes ensemble ne peuvent pas
 * l'épuiser non plus — il en reste toujours pour le lendemain matin d'un fuseau en avance.
 */
export const GLOBAL_DAILY_LOOKUPS = 800;

/** Le budget du jour est épuisé : ni appel, ni valeur gardée en cache. */
export class MdblistBudgetError extends Error {
  constructor(readonly scope: "compte" | "foyer") {
    super(`mdblist : budget quotidien du ${scope} épuisé`);
  }
}

/** MDBList a refusé pour son quota (429, ou un 200 qui le dit) : rien n'est gardé. */
export class MdblistQuotaError extends Error {}

const budgetKey = (day: string) => `mdblist-budget:${day}`;
type Budget = { total: number; byAccount: Record<string, number> };

/**
 * Compte un appel réel pour ce compte, ou lève `MdblistBudgetError`. Gardé dans `kv_cache` (une ligne
 * par jour, que le ménage des 30 jours efface) et non en mémoire : le conteneur est recréé à chaque
 * déploiement, plusieurs fois par jour, et un compteur en mémoire repartait de zéro à chacun.
 */
export function spendLookup(account: string, now = Date.now()): void {
  const day = new Date(now).toISOString().slice(0, 10);
  const key = budgetKey(day);
  const stored = kvCacheDb.get(key)?.value as Budget | undefined;
  const budget: Budget = stored && typeof stored.total === "number" && stored.byAccount ? stored : { total: 0, byAccount: {} };
  const mine = budget.byAccount[account] ?? 0;
  if (mine >= ACCOUNT_DAILY_LOOKUPS) throw new MdblistBudgetError("compte");
  if (budget.total >= GLOBAL_DAILY_LOOKUPS) throw new MdblistBudgetError("foyer");
  budget.byAccount[account] = mine + 1;
  budget.total += 1;
  kvCacheDb.set(key, budget, now);
}

const EMPTY: MdbRatings = {
  imdb: null, tomatoes: null, tomatoesAudience: null, metacritic: null,
  metacriticUser: null, letterboxd: null, trakt: null, tmdb: null,
};

/**
 * Les notes d'un titre. Un titre que MDBList ne connaît pas (`response: false`) rend des notes vides —
 * gardées en cache par l'appelant comme une réponse, pour ne pas le redemander. Un quota épuisé, lui,
 * lève : avant, un 200 qui le disait aurait été gardé une semaine comme « aucune note », pour chaque
 * fiche ouverte pendant la panne. Une réponse d'une forme inconnue lève aussi.
 */
export async function fetchMdbRatings(imdbId: string, account: string): Promise<MdbRatings> {
  const key = config.mdblist.apiKey;
  if (!key) throw new Error("no key");
  spendLookup(account);
  const res = await fetch(`https://mdblist.com/api/?apikey=${key}&i=${imdbId}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 429) throw new MdblistQuotaError("mdblist 429");
  if (!res.ok) throw new Error(`mdblist ${res.status}`);
  const data = (await res.json()) as { response?: boolean; error?: unknown; ratings?: unknown } | null;
  if (!data || typeof data !== "object") throw new Error("mdblist : réponse illisible");
  if (!Array.isArray(data.ratings)) {
    if (data.response === false) {
      if (/limit|quota|exceed/i.test(String(data.error ?? ""))) throw new MdblistQuotaError(String(data.error));
      return { ...EMPTY };
    }
    throw new Error("mdblist : réponse sans notes");
  }
  const map: Record<string, number | null> = {};
  for (const r of data.ratings as { source?: unknown; score?: unknown }[]) {
    if (r && typeof r.source === "string" && typeof r.score === "number") map[r.source] = r.score;
  }
  return {
    imdb:             map["imdb"]             ?? null,
    tomatoes:         map["tomatoes"]         ?? null,
    tomatoesAudience: map["tomatoesaudience"] ?? null,
    metacritic:       map["metacritic"]       ?? null,
    metacriticUser:   map["metacriticuser"]   ?? null,
    letterboxd:       map["letterboxd"]       ?? null,
    trakt:            map["trakt"]            ?? null,
    tmdb:             map["tmdb"]             ?? null,
  };
}
