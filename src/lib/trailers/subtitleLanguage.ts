import { isTargetLanguage } from "@/lib/subtitleGen/languages";
import { normaliseLanguage } from "@/lib/trackPreferences";

/** Ce que Jellyfin retient des sous-titres d'un compte (`Configuration`). */
export interface SubtitlePreferences {
  SubtitleLanguagePreference?: string | null;
  SubtitleMode?: string | null;
}

/**
 * La langue des sous-titres de bande-annonce d'un compte : la sienne chez Jellyfin, sinon celle de son interface ;
 * `null` : il n'en veut jamais. La même pour qui regarde et pour ce qu'on prépare à l'arrivée d'un titre.
 */
export function trailerSubtitleLanguage(preferences: SubtitlePreferences | undefined, displayed: string): string | null {
  if (preferences?.SubtitleMode === "None") return null;
  const wanted = normaliseLanguage(preferences?.SubtitleLanguagePreference);
  return isTargetLanguage(wanted) ? wanted : displayed;
}
