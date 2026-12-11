import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { libraryIndex, setWatched, type WatchedType } from "@/lib/watched";
import { UpstreamUnreachableError, UPSTREAM_UNREACHABLE } from "@/lib/http";
import { logError } from "@/lib/logger";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";

export const dynamic = "force-dynamic";

/**
 * Marquer ou démarquer un titre « vu » (DECISIONS.md §51) — depuis une fiche de la bibliothèque,
 * une fiche de découverte (titre absent de Jellyfin) ou « Ma liste ».
 *
 * `{ type, tmdbId, watched, title?, year?, posterPath? }`, ou `{ itemId, watched }` depuis une fiche
 * de la bibliothèque, qui connaît l'élément Jellyfin et pas toujours le titre TMDB. Une série n'est
 * marquée qu'au niveau de la série : aucun de ses épisodes n'est coché (`setWatched`).
 */
export async function POST(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof body?.watched !== "boolean") return NextResponse.json(errorBody("Paramètres invalides", "invalid_request"), { status: 400 });

  let type: WatchedType | null = body.type === "movie" || body.type === "series" ? body.type : null;
  let tmdbId = typeof body.tmdbId === "number" && Number.isInteger(body.tmdbId) && body.tmdbId > 0 ? body.tmdbId : null;
  if ((!type || !tmdbId) && isJellyfinId(body.itemId)) {
    const title = (await libraryIndex())?.byJellyfinId.get(body.itemId as string);
    // Un élément que la vue du compte lui cache n'est pas « trouvé » (DECISIONS.md §54).
    const hidden = title && (await hiddenTmdbKeysFor(session.jfId)).has(`${title.type}:${title.tmdbId}`);
    if (title && !hidden) ({ type, tmdbId } = title);
  }
  if (!type || !tmdbId) return NextResponse.json(errorBody("Titre introuvable", "title_not_found"), { status: 404 });

  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
  try {
    const result = await setWatched({ userId: session.jfId ?? session.u, jfId: session.jfId ?? null }, type, tmdbId, body.watched, {
      title: text(body.title, 300),
      year: typeof body.year === "number" ? body.year : null,
      posterPath: text(body.posterPath, 300) ?? null,
    });
    return NextResponse.json({ ok: true, type, tmdbId, ...result });
  } catch (error) {
    // Le détail reste au journal : le message de Jellyfin (jusqu'à 300 caractères de sa réponse) ou
    // l'adresse interne d'un hôte injoignable n'ont rien à faire sur l'écran (audit du 10/12/2026).
    logError("player-watched", error, { type, tmdbId });
    const unreachable = error instanceof UpstreamUnreachableError;
    return NextResponse.json({ error: "Erreur Jellyfin", ...(unreachable ? { code: UPSTREAM_UNREACHABLE } : {}) }, { status: 502 });
  }
}
