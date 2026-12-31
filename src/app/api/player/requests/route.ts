import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { withRequestRefusalCode } from "@/lib/requestRefusal";
import { requestedSeasons } from "@/lib/requestSeasons";
import { requestSeries } from "@/lib/seriesRequest";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";
import { HttpError } from "@/lib/http";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { resolveJellyseerrIdentity } from "@/lib/jellyseerrIdentity";
import { withErrorHandling } from "@/lib/api-helpers";
import { getPlayerRequests, type PlayerRequest } from "@/lib/playerRequests";
import { pendingRequestDb } from "@/lib/db";
import { config } from "@/lib/config";

export const dynamic = "force-dynamic";

export interface PlayerRequestsPayload {
  requests: PlayerRequest[];
}

export async function GET(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  if (!config.jellyseerr.apiKey) return NextResponse.json({ requests: [] });

  return withErrorHandling(async () => ({ requests: await getPlayerRequests(session) }), "player-requests");
}

/**
 * Demander un titre : un film, ou des saisons précises d'une série (DECISIONS.md §215).
 *
 * Une série sans saisons est refusée. La route les demandait toutes à la place de la personne : un appui
 * téléchargeait neuf saisons, sans que rien ne l'annonce (29/12/2026). Et Jellyseerr, lui,
 * plante sans cette liste.
 */
export async function POST(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  if (!config.jellyseerr.apiKey) {
    return NextResponse.json(errorBody("Les demandes ne sont pas disponibles", "requests_unavailable"), { status: 503 });
  }

  const body = await req.json().catch(() => null);
  const type = body?.type === "series" ? "series" : body?.type === "movie" ? "movie" : null;
  const tmdbId = Number(body?.tmdbId);
  if (!type || !Number.isFinite(tmdbId) || tmdbId <= 0) {
    return NextResponse.json(errorBody("Paramètres invalides", "invalid_request"), { status: 400 });
  }

  const seasons = type === "series" ? requestedSeasons(body.seasons) : undefined;
  if (seasons === null) {
    return NextResponse.json(errorBody("Sélectionne au moins une saison", "request_seasons_required"), { status: 400 });
  }

  return withErrorHandling(async () => {
    // Au nom de qui : le cookie s'il tient encore, sinon le compte de la personne nommé à la clé
    // d'API. Sans les deux, la demande part au nom du propriétaire de la clé — voir le module.
    const identity = await resolveJellyseerrIdentity(session);
    // Jamais au nom de l'administrateur de Jellyseerr pour un compte ordinaire — voir la route
    // jumelle `/api/jellyseerr/requests` (audit du 08/10/2026).
    if (session.role !== "admin" && !identity.cookie && identity.userId == null) {
      throw new HttpError("Jellyseerr ne reconnaît pas encore ce compte. Réessayez dans un instant.", 503, "request_identity_pending");
    }

    if (seasons) {
      const hiddenKeys = session.role !== "admin" ? await hiddenTmdbKeysFor(session.jfId) : undefined;
      const outcome = await requestSeries(tmdbId, seasons, { identity, admin: session.role === "admin", hiddenKeys });
      if (session.u) pendingRequestDb.add(session.u, "series", tmdbId, outcome.seasons);
      return outcome;
    }

    const result = await jellyseerr.createRequest(
      "movie",
      tmdbId,
      identity.cookie ? undefined : identity.userId ?? undefined,
      identity.cookie
    ).catch((err: unknown) => {
      // Déjà demandé, quota, droits : un refus que l'écran doit pouvoir dire — `withRequestRefusalCode`.
      throw withRequestRefusalCode(err);
    });

    // Ce qui permettra de prévenir cette personne — et elle seule — quand le fichier arrivera,
    // sans avoir à redemander à Jellyseerr de qui était la demande.
    if (session.u) pendingRequestDb.add(session.u, "movie", tmdbId, null);
    return result;
  }, "player-request-create");
}
