import { accountViewOf, hiddenByView } from "@/lib/blockedTags";
import { matchMovies } from "@/lib/catalogueMembers";
import { toCinemaMovie } from "@/lib/cinemaEntries";
import type { Locale } from "@/lib/i18n";
import { cachedJellyfinMoviesAdmin, cachedMovies } from "@/lib/server-cache";
import type { QuizTitle } from "./build";

/** Seules les images de TMDB entrent dans une partie : la route des images ne va chercher qu'elles. */
const tmdbImage = (url: string | null | undefined) => (typeof url === "string" && url.startsWith("https://image.tmdb.org/") ? url : null);

/**
 * Les films de la bibliothèque que **tous** ces comptes peuvent voir (DECISIONS.md §54, §203.1), sous la forme qu'il
 * faut à une partie. Toute la politique Jellyfin de chacun, pas ses seuls tags bloqués (24/12/2026) : la partie
 * montrait à un compte restreint par bibliothèque ou par âge des films que le catalogue lui cache. Un compte local
 * (l'administrateur sans identité Jellyfin, `local:…`) voit tout.
 */
export async function quizTitlesFor(subs: string[], locale: Locale): Promise<QuizTitle[]> {
  const [movies, jellyfinMovies] = await Promise.all([cachedMovies(), cachedJellyfinMoviesAdmin()]);
  const matched = matchMovies(movies, jellyfinMovies);
  const jfIds = subs.filter((sub) => !sub.startsWith("local:"));
  const views = await Promise.all(jfIds.map((id) => accountViewOf(id)));
  const visible = matched.filter((x) => !views.some((view) => hiddenByView(view, x.jfItem)));
  const cards = await Promise.all(visible.map(({ m, jfItem }) => toCinemaMovie(m, jfItem, locale)));
  return cards.map((c) => ({
    title: c.title,
    year: c.year ?? null,
    genres: c.genres ?? [],
    // L'affiche sans texte d'abord : l'autre porte le titre, qui finirait par se lire.
    poster: tmdbImage(c.posterTextlessUrl) ?? tmdbImage(c.posterUrl),
    backdrop: tmdbImage(c.backdropUrl),
    tagline: c.tagline || null,
    cast: c.castNames ?? [],
  }));
}
