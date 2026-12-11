import { NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { withPersistentCache } from "@/lib/server-cache";
import { createRateLimiter, rateKey } from "@/lib/rateLimiter";
import { getClientIp } from "@/lib/api-helpers";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { fetchMdbRatings, IMDB_ID_RE, MdblistBudgetError } from "@/lib/clients/mdblist";

export const dynamic = "force-dynamic";

export type { MdbRatings } from "@/lib/clients/mdblist";

/**
 * Par adresse, regroupée par `rateKey` (le /64 d'une adresse IPv6) depuis le 11/12/2026 (audit F72) :
 * l'adresse brute laissait un client IPv6 changer d'adresse à chaque demande et passer outre.
 */
const mdblistRateLimit = createRateLimiter(60, 60_000);

export async function GET(req: NextRequest, props: { params: Promise<{ imdbId: string }> }) {
  const params = await props.params;
  const ip = getClientIp(req);
  if (!mdblistRateLimit(rateKey(ip))) {
    return NextResponse.json({ ratings: null }, { status: 429 });
  }
  const { imdbId } = params;
  if (!IMDB_ID_RE.test(imdbId)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }
  if (!config.mdblist.apiKey) {
    return NextResponse.json({ ratings: null });
  }
  // Le compte qui paie l'appel, s'il y en a un (`lib/clients/mdblist.ts`) : le proxy n'ouvre cette route
  // qu'aux sessions, mais une session révoquée entre-temps n'a droit à rien.
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ ratings: null }, { status: 401 });
  try {
    // Une semaine, sur disque. Gardées un jour en mémoire seulement, ces notes étaient perdues à
    // chaque déploiement — plusieurs par jour — et chaque fiche rouverte coûtait une requête d'un
    // quota limité à mille (23/09/2026). Une note Rotten Tomatoes ne bouge pas en une semaine.
    // Seul un appel réel (absent du cache) compte au budget du compte et du foyer.
    const ratings = await withPersistentCache(`mdblist:${imdbId}`, 7 * 24 * 3600_000, () => fetchMdbRatings(imdbId, session.u));
    return NextResponse.json({ ratings });
  } catch (err) {
    // Le budget du compte épuisé est sa limite à lui (429, comme celle par adresse) ; celui du foyer,
    // une panne du service pour tous — pas de notes, comme quand MDBList ne répond pas.
    if (err instanceof MdblistBudgetError && err.scope === "compte") {
      return NextResponse.json({ ratings: null }, { status: 429, headers: { "Retry-After": "3600" } });
    }
    return NextResponse.json({ ratings: null });
  }
}
