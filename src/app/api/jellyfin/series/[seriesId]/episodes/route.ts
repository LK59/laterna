import { NextRequest, NextResponse } from "next/server";
import { jellyfin } from "@/lib/clients/jellyfin";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { upstreamErrorResponse } from "@/lib/api-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ seriesId: string }> }) {
  const { seriesId } = await params;
  if (!isJellyfinId(seriesId)) {
    return NextResponse.json({ error: "seriesId invalide" }, { status: 400 });
  }

  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifySessionFull(token);
  if (!session?.jfId) {
    return NextResponse.json({ error: "Compte Jellyfin requis" }, { status: 403 });
  }

  try {
    const [episodes, nextUp] = await Promise.all([
      jellyfin.getSeriesEpisodes(session.jfId, seriesId),
      jellyfin.getNextUp(session.jfId, seriesId),
    ]);
    return NextResponse.json({ episodes, nextUp });
  } catch (err) {
    // Texte de l'amont au journal, jamais à un compte ordinaire (F65) — `upstreamErrorResponse`.
    return upstreamErrorResponse(err, "jellyfin-episodes", { status: 502 });
  }
}
