import { getTitleExtras } from "@/lib/titleNames";
import { removeTrailer } from "@/lib/trailers/files";

/**
 * Un titre vient de quitter la bibliothèque : ses bandes-annonces gardées partent avec lui (DECISIONS.md
 * §218). Dans toutes les langues : sans version originale ni anglaise, il peut en avoir une par langue d'interface. Redemandé un jour, il la
 * retéléchargera.
 */
export async function forgetTitleTrailers(tmdbId: number | null | undefined, type: "movie" | "series"): Promise<void> {
  const keys = new Set(Object.values(getTitleExtras(tmdbId, type)?.trailers ?? {}));
  for (const key of keys) if (key) await removeTrailer(key);
}
