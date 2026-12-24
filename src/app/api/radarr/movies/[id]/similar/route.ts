import { NextRequest, NextResponse } from "next/server";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";
import { verifySessionFull } from "@/lib/session";
import { SESSION_COOKIE } from "@/lib/auth";
import { radarr } from "@/lib/clients/radarr";
import { createTmdbClient, TMDB_IMAGE_BASE } from "@/lib/clients/tmdb";
import { getTmdbLocale } from "@/lib/i18n";
import { withCache, cachedMovies } from "@/lib/server-cache";

export const dynamic = "force-dynamic";

export interface SimilarMovie {
  tmdbId: number;
  radarrId: number | null;
  title: string;
  year: number | null;
  posterPath: string | null;
  voteAverage: number;
  inLibrary: boolean;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const lang = getTmdbLocale(req.cookies.get("cine-lang")?.value);
  const tmdb = createTmdbClient(lang);
  const id = Number(params.id);
  if (!tmdb.isEnabled()) return NextResponse.json({ items: [] });

  const movie = await radarr.getMovie(id).catch(() => null);
  if (!movie) return NextResponse.json({ error: "Film introuvable" }, { status: 404 });

  /**
   * Gardées six heures : les recommandations de TMDB seules, et par langue (24/12/2026). Une panne attrapée
   * *dans* la fonction gardée laissait la rangée vide six heures, un changement de langue rendait les titres
   * de la langue d'avant, et un film ajouté restait donné pour absent. L'échec sort du cache et la rangée est
   * vide cette fois-là seulement ; « déjà dans la bibliothèque » se lit à chaque réponse.
   */
  const recs = await withCache(`similar:movie:v2:${lang}:${movie.tmdbId}`, 6 * 60 * 60_000, async () =>
    ((await tmdb.movieRecommendations(movie.tmdbId)).results ?? [])
      .filter((r) => r.poster_path)
      .slice(0, 18)
      .map((r) => ({
        tmdbId: r.id,
        title: r.title ?? "",
        year: r.release_date ? Number(r.release_date.slice(0, 4)) : null,
        posterPath: r.poster_path ? `${TMDB_IMAGE_BASE}/w342${r.poster_path}` : null,
        voteAverage: r.vote_average ?? 0,
      }))
  ).catch(() => []);
  const byTmdbId = new Map((await cachedMovies().catch(() => [])).map((m) => [m.tmdbId, m.id]));
  const items = recs.map((r): SimilarMovie => {
    const radarrId = byTmdbId.get(r.tmdbId) ?? null;
    return { ...r, radarrId, inLibrary: radarrId !== null };
  });

  // Ce que les tags bloqués du compte lui cachent n'apparaît pas parmi les titres similaires (DECISIONS.md §54).
  const hidden = await hiddenTmdbKeysFor((await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value))?.jfId);
  return NextResponse.json({ items: items.filter((i) => !hidden.has(`movie:${i.tmdbId}`)) });
}
