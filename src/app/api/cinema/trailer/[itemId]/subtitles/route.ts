import { NextResponse, type NextRequest } from "next/server";
import { aiDailyTake } from "@/lib/aiFeatures";
import { SESSION_COOKIE } from "@/lib/auth";
import { jellyfin } from "@/lib/clients/jellyfin";
import { aiAudienceAllows } from "@/lib/featureAudience";
import { localeOf } from "@/lib/i18n";
import { withCache } from "@/lib/server-cache";
import { verifySessionFull } from "@/lib/session";
import { trailerKeyFor } from "@/lib/trailers/resolve";
import { trailerSubtitleLanguage, type SubtitlePreferences } from "@/lib/trailers/subtitleLanguage";
import { trailerSubtitles, trailerSubtitlesOn } from "@/lib/trailers/subtitles";
import type { TrailerSubtitles } from "@/lib/trailers/ready";

export const dynamic = "force-dynamic";

const answer = (body: TrailerSubtitles) => NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });
const NONE: TrailerSubtitles = { language: null, cues: [] };

async function subtitleLanguage(req: NextRequest, session: { jfId?: string; jfToken?: string }): Promise<string | null> {
  const { jfId, jfToken } = session;
  if (!jfId || !jfToken) return localeOf(req);
  const preferences = await withCache(`trailer:subtitle-language:${jfId}`, 60_000, async () => {
    const { Configuration } = await jellyfin.getUserConfiguration(jfId, jfToken);
    return { SubtitleLanguagePreference: Configuration?.SubtitleLanguagePreference, SubtitleMode: Configuration?.SubtitleMode } satisfies SubtitlePreferences;
  });
  return trailerSubtitleLanguage(preferences, localeOf(req));
}

/**
 * Les sous-titres de la bande-annonce d'un titre, dans la langue de sous-titres du compte (DECISIONS.md §218).
 * À part de `/ready` : la première fois ils demandent quelques secondes, que la vidéo n'attend pas. Toujours 200,
 * une liste vide quand il n'y en a pas. Un lien de partage n'a rien de l'IA (§139).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  try {
    const key = await trailerKeyFor(req, (await params).itemId);
    if (key instanceof Response) return key;
    const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
    if (!key || !session || !trailerSubtitlesOn() || !aiAudienceAllows("tous", session)) return answer(NONE);
    const language = await subtitleLanguage(req, session);
    if (!language) return answer(NONE);
    return answer({ language, cues: await trailerSubtitles(key, language, () => aiDailyTake(session.jfId ?? session.u)) });
  } catch {
    return answer(NONE);
  }
}
