import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { enrichRequests } from "@/lib/jellyseerr-enrich";
import { withErrorHandling } from "@/lib/api-helpers";
import { SESSION_COOKIE } from "@/lib/auth"
import { verifySessionFull } from "@/lib/session";
import { pendingRequestDb } from "@/lib/db";
import { resolveJellyseerrIdentity } from "@/lib/jellyseerrIdentity";
import { withRequestRefusalCode } from "@/lib/requestRefusal";
import { requestedSeasons } from "@/lib/requestSeasons";
import { requestSeries } from "@/lib/seriesRequest";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";

export async function GET(req: NextRequest) {
  const filter = (req.nextUrl.searchParams.get("filter") as "pending" | "approved" | "all") || "pending";
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifySessionFull(token);

  if (session && session.role !== "admin" && session.jfUser) {
    return withErrorHandling(async () => {
      // Who "mine" is — see `jellyseerrIdentity.ts`.
      const { userId, cookie, unreachable } = await resolveJellyseerrIdentity(session);
      if (unreachable) throw unreachable;
      if (userId == null) return { results: [], pageInfo: { results: 0 } };
      const data = await jellyseerr.getRequestsByUser(userId, cookie);
      return { ...data, results: await enrichRequests(data.results) };
    });
  }

  // L'administrateur : la clé d'API, pas le cookie de sa session (`jellyseerr-scope.ts`).
  return withErrorHandling(async () => {
    // Cent pour « en attente » (24/12/2026) : c'est une liste à traiter, et au-delà de 25 les plus anciennes
    // n'y étaient pas, sans que rien le dise.
    const data = filter === "pending" ? await jellyseerr.getRequests(filter, 100) : await jellyseerr.getRequests(filter);
    return { ...data, results: await enrichRequests(data.results) };
  });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const mediaType = body?.mediaType as "movie" | "tv" | undefined;
  const mediaId = body?.mediaId as number | undefined;
  // Required for "tv" — Jellyseerr's own request handler crashes without it (root cause of the
  // "Cannot read properties of undefined (reading 'filter')" 500 reported live: a tv request was
  // being sent with no seasons field at all). Never sent for "movie", which has no such concept.
  // The same rule as `/api/player/requests` (DECISIONS.md §215): whole numbers above 0, once each.
  const seasons = mediaType === "tv" ? requestedSeasons(body?.seasons) : undefined;

  if (!mediaType || !mediaId) {
    return NextResponse.json(errorBody("Paramètres invalides", "invalid_request"), { status: 400 });
  }
  if (seasons === null) {
    return NextResponse.json(errorBody("Sélectionne au moins une saison", "request_seasons_required"), { status: 400 });
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifySessionFull(token);

  // Recorded once the request actually succeeds below — this is what lets
  // checkRequestAvailability() later notify exactly this person (and only them) once it's ready,
  // without ever having to ask Jellyseerr itself "whose request was this" again.
  function trackForAvailability(accepted?: number[]) {
    if (!session?.u) return;
    pendingRequestDb.add(session.u, mediaType === "tv" ? "series" : "movie", mediaId!, accepted ?? null);
  }

  // Au nom de qui — see `jellyseerrIdentity.ts`. The local-admin login has no identity at all,
  // and its requests go out under the key's owner, which is that same administrator.
  const identity = session ? await resolveJellyseerrIdentity(session) : { userId: null };
  /**
   * Sans identité, la demande partait sous la clé d'API — au nom de l'administrateur de Jellyseerr :
   * approuvée d'office, hors quota, attribuée à lui (audit du 08/10/2026). Cela n'arrive que si
   * Jellyseerr ne répond pas sur ses comptes ou n'a pas pu importer celui-ci : un compte ordinaire
   * réessaie plus tard. L'administrateur, lui, *est* le propriétaire de la clé.
   */
  if (session?.role !== "admin" && !identity.cookie && identity.userId == null) {
    return NextResponse.json(errorBody("Jellyseerr ne reconnaît pas encore ce compte. Réessayez dans un instant.", "request_identity_pending"), { status: 503 });
  }

  return withErrorHandling(async () => {
    // Une série : saison par saison, chacune par son chemin (DECISIONS.md §215).
    if (seasons) {
      const hiddenKeys = session?.role !== "admin" ? await hiddenTmdbKeysFor(session?.jfId) : undefined;
      const outcome = await requestSeries(mediaId, seasons, { identity, admin: session?.role === "admin", hiddenKeys });
      trackForAvailability(outcome.seasons);
      return outcome;
    }
    const result = await jellyseerr.createRequest(
      mediaType,
      mediaId,
      identity.cookie ? undefined : identity.userId ?? undefined,
      identity.cookie,
    ).catch((err: unknown) => {
      // Déjà demandé, quota, droits : un refus que l'écran doit pouvoir dire — `withRequestRefusalCode`.
      throw withRequestRefusalCode(err);
    });
    trackForAvailability();
    return result;
  });
}
