import { NextRequest, NextResponse } from "next/server";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";
import { verifySessionFull } from "@/lib/session";
import { SESSION_COOKIE } from "@/lib/auth";
import { sonarr } from "@/lib/clients/sonarr";
import { createTmdbClient, TMDB_IMAGE_BASE } from "@/lib/clients/tmdb";
import { getTmdbLocale } from "@/lib/i18n";
import { withCache, cachedSeries } from "@/lib/server-cache";

export const dynamic = "force-dynamic";

export interface SimilarSeries {
  tmdbId: number;
  sonarrId: number | null;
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

  const series = await sonarr.getSeriesById(id).catch(() => null);
  if (!series) return NextResponse.json({ error: "Série introuvable" }, { status: 404 });

  const tmdbId = series.tmdbId;
  if (!tmdbId) return NextResponse.json({ items: [] });

  // Les recommandations seules, par langue, et l'échec hors du cache : voir la route des films (24/12/2026).
  const recs = await withCache(`similar:series:v2:${lang}:${tmdbId}`, 6 * 60 * 60_000, async () =>
    ((await tmdb.tvRecommendations(tmdbId)).results ?? [])
      .filter((r) => r.poster_path)
      .slice(0, 18)
      .map((r) => ({
        tmdbId: r.id,
        title: r.name ?? "",
        year: r.first_air_date ? Number(r.first_air_date.slice(0, 4)) : null,
        posterPath: r.poster_path ? `${TMDB_IMAGE_BASE}/w342${r.poster_path}` : null,
        voteAverage: r.vote_average ?? 0,
      }))
  ).catch(() => []);
  const byTmdbId = new Map((await cachedSeries().catch(() => [])).map((s) => [s.tmdbId ?? -1, s.id]));
  const items = recs.map((r): SimilarSeries => {
    const sonarrId = byTmdbId.get(r.tmdbId) ?? null;
    return { ...r, sonarrId, inLibrary: sonarrId !== null };
  });

  // Ce que les tags bloqués du compte lui cachent n'apparaît pas parmi les titres similaires (DECISIONS.md §54).
  const hidden = await hiddenTmdbKeysFor((await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value))?.jfId);
  return NextResponse.json({ items: items.filter((i) => !hidden.has(`series:${i.tmdbId}`)) });
}
