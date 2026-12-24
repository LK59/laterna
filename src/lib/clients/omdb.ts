import { config } from "@/lib/config";
import { fetchJson } from "@/lib/http";

// Lu à chaque appel, et non recopié au chargement : réglable dans l'application (DECISIONS.md §48).
const cfg = config.omdb;

export interface OmdbRating {
  imdbRating: string;
  imdbVotes: string;
  Response: "True" | "False";
}

/**
 * Une heure de silence après un refus d'OMDb.
 *
 * Un échec n'était pas retenu : quota épuisé, chaque ouverture du catalogue des séries relançait
 * ses cent trente demandes de note, toutes refusées — le quota du lendemain commençait déjà
 * entamé par ceux qui ouvraient l'app le soir. Pendant la pause, on ne demande rien : les notes
 * déjà en cache restent affichées, les autres attendent.
 */
const PAUSE_MS = 3600_000;
/**
 * Une minute après un simple raté — délai dépassé, coupure, erreur 5xx (24/12/2026) : un seul coupait
 * les notes de toute la maison pendant une heure, alors qu'OMDb marchait. Une pause quand même : le
 * catalogue des séries attend une note par titre, et chacune paierait les huit secondes du délai.
 */
const HICCUP_PAUSE_MS = 60_000;
/** Clé refusée ou quota épuisé : insister ne sert à rien. */
const REFUSALS = new Set([401, 403, 429]);
let pausedUntil = 0;

/** Pour les tests. */
export function resetOmdbPause(): void {
  pausedUntil = 0;
}

export const omdb = {
  isEnabled: () => Boolean(cfg.apiKey),
  getRating: async (imdbId: string) => {
    if (Date.now() < pausedUntil) throw new Error("OMDb en pause après un échec");
    try {
      return await fetchJson<OmdbRating>(`https://www.omdbapi.com/?i=${imdbId}&apikey=${cfg.apiKey}`);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      pausedUntil = Date.now() + (status !== undefined && REFUSALS.has(status) ? PAUSE_MS : HICCUP_PAUSE_MS);
      throw err;
    }
  },
  // The Shawshank Redemption — a fixed, always-valid IMDb id used purely to
  // verify the API key works.
  checkKey: () => fetchJson<OmdbRating>(`https://www.omdbapi.com/?i=tt0111161&apikey=${cfg.apiKey}`),
};
