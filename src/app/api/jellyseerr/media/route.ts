import { NextRequest, NextResponse } from "next/server";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { hiddenTmdbKeysFor, requestSession } from "@/lib/blockedTags";

export const dynamic = "force-dynamic";

export interface SeasonInfo {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  /** Jellyseerr's own MediaStatus for this season specifically (1=unknown/missing, 2=pending,
   *  3=processing, 4=partially available, 5=available) — null when Jellyseerr has no record for
   *  it yet (never requested), same meaning as 1/unknown. */
  status: number | null;
}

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
  const hidden =
    session && session.role !== "admin" && (await hiddenTmdbKeysFor(session.jfId)).has(`${type === "movie" ? "movie" : "series"}:${Number(tmdbId)}`);

  // L'état d'un titre est le même pour tout le monde : lu avec la clé d'API, et non avec le cookie
  // de session, qui peut avoir expiré — Jellyseerr répondait alors 403 (23/09/2026).
  try {
    if (type === "movie") {
      if (hidden) return NextResponse.json({ status: 1 });
      const data = await jellyseerr.getMovieMedia(Number(tmdbId));
      return NextResponse.json({ status: data.mediaInfo?.status ?? 1 });
    }

    const data = await jellyseerr.getTvMedia(Number(tmdbId));
    // Les saisons restent (elles sont celles de TMDB, publiques) ; leur état, non.
    const statusBySeason = new Map(hidden ? [] : (data.mediaInfo?.seasons ?? []).map((s) => [s.seasonNumber, s.status]));
    const seasons: SeasonInfo[] = (data.seasons ?? [])
      // Jellyseerr's own request modal excludes season 0 (specials) from "all" by convention —
      // matched here too rather than offering something Jellyseerr itself treats as edge-case.
      .filter((s) => s.seasonNumber > 0)
      .map((s) => ({
        seasonNumber: s.seasonNumber,
        name: s.name ?? `Saison ${s.seasonNumber}`,
        episodeCount: s.episodeCount ?? 0,
        status: statusBySeason.get(s.seasonNumber) ?? null,
      }));

    return NextResponse.json({ status: hidden ? 1 : (data.mediaInfo?.status ?? 1), seasons });
  } catch {
    // `unavailable` : la fenêtre de demande dit alors « impossible de charger les saisons », et non « aucune
    // saison trouvée » (24/12/2026). Le reste ne change pas : les fiches de gestion ne lisent que `status`.
    return NextResponse.json({ status: 1, seasons: [], unavailable: true });
  }
}
