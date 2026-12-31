import { NextRequest, NextResponse } from "next/server";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import type { PlannedSeason } from "@/lib/seasonPlan";
import { readSeriesPlan } from "@/lib/seriesRequest";
import { hiddenTmdbKeysFor, requestSession } from "@/lib/blockedTags";

export const dynamic = "force-dynamic";

/** Une saison pour l'écran : son état (DECISIONS.md §215), sans le chemin que prendrait sa demande. */
export type SeasonInfo = Omit<PlannedSeason, "route">;

export async function GET(req: NextRequest) {
  const tmdbId = req.nextUrl.searchParams.get("tmdbId");
  const type = req.nextUrl.searchParams.get("type");

  if (!tmdbId || !type) {
    return NextResponse.json({ error: "Missing params" }, { status: 400 });
  }

  // Un titre que la vue du compte lui cache (tags bloqués, DECISIONS.md §54) n'a aucun état pour lui :
  // la réponse d'un titre que Jellyseerr ne connaît pas — ni « disponible », ni « en cours », saison par
  // saison —, comme `/api/player/title` (audit de sécurité du 10/12/2026). Cette route sert aussi la
  // fenêtre de demande de la recherche du cinéma, d'où le contrôle ici plutôt qu'une lecture réservée à
  // l'administrateur. L'administrateur voit tout.
  const session = await requestSession(req);
  const hiddenKeys = session && session.role !== "admin" ? await hiddenTmdbKeysFor(session.jfId) : undefined;
  const hidden = hiddenKeys?.has(`${type === "movie" ? "movie" : "series"}:${Number(tmdbId)}`);

  // L'état d'un titre est le même pour tout le monde : lu avec la clé d'API, et non avec le cookie
  // de session, qui peut avoir expiré — Jellyseerr répondait alors 403 (23/09/2026).
  try {
    if (type === "movie") {
      if (hidden) return NextResponse.json({ status: 1 });
      const data = await jellyseerr.getMovieMedia(Number(tmdbId));
      return NextResponse.json({ status: data.mediaInfo?.status ?? 1 });
    }

    // Les saisons restent (elles sont celles de TMDB, publiques) ; leur état, non.
    const plan = await readSeriesPlan(Number(tmdbId), { hiddenKeys });
    return NextResponse.json({ status: plan.status, seasons: plan.seasons.map(({ route: _route, ...season }) => season) });
  } catch {
    // `unavailable` : la fenêtre de demande dit alors « impossible de charger les saisons », et non « aucune
    // saison trouvée » (24/12/2026). Le reste ne change pas : les fiches de gestion ne lisent que `status`.
    return NextResponse.json({ status: 1, seasons: [], unavailable: true });
  }
}
