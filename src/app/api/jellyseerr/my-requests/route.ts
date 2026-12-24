import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth"
import { verifySessionFull } from "@/lib/session";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { enrichRequests } from "@/lib/jellyseerr-enrich";
import { resolveJellyseerrIdentity } from "@/lib/jellyseerrIdentity";
import { config } from "@/lib/config";
import { upstreamFailure } from "@/lib/upstreamResponse";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifySessionFull(token);

  try {
    // Admin without Jellyfin: return all pending
    if (!session?.jfUser) {
      if (session?.role === "admin") {
        const data = await jellyseerr.getRequests("all");
        const enriched = await enrichRequests(data.results);
        return NextResponse.json({ results: enriched });
      }
      return NextResponse.json({ results: [] });
    }

    // Who "mine" is — see `jellyseerrIdentity.ts`.
    const { userId, cookie, unreachable } = await resolveJellyseerrIdentity(session);
    if (unreachable) throw unreachable;
    if (userId == null) return NextResponse.json({ results: [] });

    const data = await jellyseerr.getRequestsByUser(userId, cookie);
    const enriched = await enrichRequests(data.results);
    return NextResponse.json({ results: enriched });
  } catch (err) {
    // Une panne se dit (24/12/2026) : rendue en liste vide, elle affichait « aucune demande », laissait vert
    // le test de la page Santé et faisait oublier aux avis d'arrivée les titres qu'ils attendaient. Un
    // Jellyseerr qui n'est pas configuré n'est pas une panne : il n'y a simplement aucune demande.
    if (!config.jellyseerr.apiKey) return NextResponse.json({ results: [] });
    return upstreamFailure(err, "my-requests");
  }
}
