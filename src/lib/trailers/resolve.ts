import type { NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { assertVisible } from "@/lib/itemVisibility";
import { withCache } from "@/lib/server-cache";
import { catalogueMembers } from "@/lib/catalogueMembers";
import { getTitleExtras } from "@/lib/titleNames";
import { getTmdbLocale, localeOf, type Locale } from "@/lib/i18n";
import { createTmdbClient, pickTrailer } from "@/lib/clients/tmdb";
import { cachedTmdbMovieInfo, cachedTmdbTvInfo } from "@/lib/titleInfoCache";

/**
 * De quelle vidéo YouTube parle ce titre, pour ce compte (DECISIONS.md §218) — commun aux deux routes.
 *
 * Le navigateur donne le titre, jamais la vidéo : une clé venue de lui ferait de cette route un
 * téléchargeur pour n'importe quelle vidéo. Une `Response` : refusé, à rendre telle quelle ; `null` : le
 * titre n'a pas de bande-annonce connue.
 */
export async function trailerKeyFor(req: NextRequest, itemId: string): Promise<string | null | Response> {
  if (!isJellyfinId(itemId)) return new Response(null, { status: 400 });
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return new Response(null, { status: 401 });
  const refused = await assertVisible(session, itemId);
  if (refused) return refused;
  // La correspondance est commune à tous ; les droits sont relus à chaque demande.
  const catalogue = await withCache("trailer:catalogue", 30_000, async () => (await catalogueMembers()).byJellyfinId, { noFallback: true });
  const title = catalogue.get(itemId);
  if (!title?.tmdbId) return null;
  return trailerKeyOf(title.tmdbId, title.type, localeOf(req));
}

/** La vidéo YouTube d'un titre pour une langue d'interface (`pickTrailer`), ou `null` si TMDB n'en connaît pas. */
export async function trailerKeyOf(tmdbId: number, type: "movie" | "series", locale: Locale): Promise<string | null> {
  const known = getTitleExtras(tmdbId, type)?.trailers[locale];
  if (known) return known;
  const lang = getTmdbLocale(locale);
  const tmdb = createTmdbClient(lang);
  if (!tmdb.isEnabled()) return null;
  const info = await (type === "movie" ? cachedTmdbMovieInfo : cachedTmdbTvInfo)(tmdb, lang, tmdbId);
  return pickTrailer(info.videos.results, info.details.original_language, locale)?.key ?? null;
}
