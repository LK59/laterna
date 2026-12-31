import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/lib/config";
import { ensureTrailer, trailerGone } from "@/lib/trailers/download";
import { trailerKeyFor } from "@/lib/trailers/resolve";
import type { TrailerReady } from "@/lib/trailers/ready";

export const dynamic = "force-dynamic";

const answer = (body: TrailerReady) => NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });

/**
 * Prépare la bande-annonce d'un titre et répond quand elle est prête (DECISIONS.md §218) : son adresse, où
 * le film commence, et les bandes noires à cacher. Toujours 200 — « pas de bande-annonce lisible » est une
 * réponse, pas une panne. Fermer la demande l'annule si elle n'a pas commencé.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await params;
  try {
    const key = await trailerKeyFor(req, itemId);
    if (key instanceof Response) return key;
    const facts = key && config.trailers.enabled ? await ensureTrailer(key, req.signal) : null;
    // La clé dans l'adresse ne sert qu'au cache du navigateur : une autre vidéo, une autre adresse.
    if (facts) return answer({ state: "ready", src: `/api/cinema/trailer/${itemId}?v=${key}`, ...facts });
    return answer({ state: "unavailable", gone: key !== null && trailerGone(key) });
  } catch {
    // Ce qu'yt-dlp dit peut porter une adresse signée : rien n'en sort d'ici.
    return answer({ state: "unavailable", gone: false });
  }
}
