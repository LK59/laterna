"use client";

import useSWR, { mutate as globalMutate } from "swr";
import { writeAccountPreference } from "@/lib/accountPreferenceWrite";
import { fetcher, followOnlyOptions, playerBootstrapOptions } from "@/lib/swr";
import { RECAPS_KEY } from "@/lib/useSeriesRecap";

/**
 * « Précédemment » (DECISIONS.md §137) : le choix d'un compte, gardé par le serveur
 * (`user_preferences.show_recap`), le même sur tous ses appareils — comme « Afficher les livres ».
 * Coupé, rien n'est affiché, et la tâche de fond ne prépare plus rien pour ce compte.
 * Le réglage n'est montré que l'option de l'installation allumée (`recapAvailable`).
 */
const PREFS = "/api/user/preferences";
const PUBLIC = "/api/config/public";

export function useShowRecapSetting(): { available: boolean; on: boolean } {
  const { data: pub } = useSWR<{ recapAvailable?: boolean }>(PUBLIC, fetcher, playerBootstrapOptions);
  const { data: prefs } = useSWR<{ showRecap?: boolean }>(PREFS, fetcher, followOnlyOptions);
  return { available: pub?.recapAvailable === true, on: prefs?.showRecap !== false };
}

export async function setShowRecap(on: boolean): Promise<void> {
  await writeAccountPreference("showRecap", () => on, { showRecap: on });
  // Les fiches relisent tout de suite : coupé, le synopsis revient sans attendre dix minutes.
  await globalMutate(RECAPS_KEY);
}
