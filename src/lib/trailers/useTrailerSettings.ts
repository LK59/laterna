"use client";

import useSWR from "swr";
import { fetcher, playerBootstrapOptions } from "@/lib/swr";

export interface TrailerSettings {
  /** L'application lit les bandes-annonces ; sinon, le lecteur de YouTube. */
  enabled: boolean;
  /** Et les joue dans la bannière de l'accueil. */
  banner: boolean;
  /** Un échec ouvre le lecteur de YouTube. */
  fallback: boolean;
  /** Des sous-titres, nettoyés et traduits par l'IA. Absent d'une réponse gardée sur l'appareil : non. */
  subtitles?: boolean;
}

/**
 * Les réglages des bandes-annonces (DECISIONS.md §218), `undefined` tant qu'on ne sait pas. Même adresse que
 * `usePlayerEnabled`, par son propre type — voir `useOfflineDownloadsEnabled` : un champ de plus dans le
 * leur viderait le cache de tous les appareils.
 */
export function useTrailerSettings(): TrailerSettings | undefined {
  const { data, error } = useSWR<{ trailers?: TrailerSettings }>("/api/config/public", fetcher, playerBootstrapOptions);
  // Une configuration illisible n'empêche pas de regarder : le lecteur de YouTube n'a besoin de rien.
  if (!data) return error ? { enabled: false, banner: false, fallback: true } : undefined;
  return data.trailers ?? { enabled: false, banner: false, fallback: true };
}
