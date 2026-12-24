"use client";

import { useEffect, useRef } from "react";
import { useSWRConfig } from "swr";
import { isWatchingFullScreen } from "@/lib/playbackBusy";
import { afterForegroundCheck } from "@/lib/foregroundGate";
import { NEXT_UP_KEY, RESUME_KEY, revalidateWatchState, TO_WATCH_KEY } from "@/lib/swr";

/**
 * Les listes de la personne — et elles seules — redemandées quand on revient les regarder.
 *
 * Le catalogue est volontairement figé pendant une séance (voir CLAUDE.md, « Only
 * /api/jellyfin/resume and /api/cinema/next-up revalidate on focus »). Ma liste l'était avec lui :
 * un titre ajouté depuis l'ordinateur, l'application ouverte sur l'iPhone, n'y apparaissait ni en
 * changeant d'onglet ni en ouvrant une fiche — seulement en relançant l'application (25/09/2026).
 * Ce sont de petites réponses, qui changent au fil de la journée et parfois ailleurs que dans
 * cine-app (un « vu » marqué sur la télé) : on les redemande au retour de l'application au premier
 * plan et à chaque changement d'onglet Films/Séries. Pas le catalogue : lui se relit au retour au
 * premier plan passé un quart d'heure, par sa propre règle (`useCatalogueRefresh`, DECISIONS.md §96).
 *
 * `mutate(clé)` ne relance que les clés qu'un écran affiche : une liste que personne ne regarde
 * n'est pas demandée. Rien pendant un film en plein écran : SWR y est en pause, et une requête
 * mise en pause est perdue, pas reportée — la fermeture du lecteur relit déjà ce qu'elle a changé
 * (`refreshAfterPlayback`).
 *
 * Au retour au premier plan, la fiche restée ouverte aussi (24/12/2026) : sa position et ses épisodes sont
 * affirmés au lecteur, et un film avancé entre-temps sur la télé repartait de l'ancien endroit, que les
 * rapports de lecture réécrivaient ensuite par-dessus le bon. C'est `revalidateWatchState` qui sait tout ce
 * qui décrit « où en est ce titre ». Pas à un changement d'onglet, où rien n'a pu bouger ailleurs.
 */
export const PERSONAL_LIST_KEYS = [TO_WATCH_KEY, "/api/player/lists", RESUME_KEY, NEXT_UP_KEY] as const;

/** Deux retours rapprochés (un aller-retour entre deux applications) ne font qu'une demande. */
const MIN_INTERVAL_MS = 5000;

export function useFreshPersonalLists(tab: string): void {
  const { mutate } = useSWRConfig();
  const lastAt = useRef(0);
  const firstTab = useRef(true);

  useEffect(() => {
    const refresh = (returning: boolean) => {
      if (isWatchingFullScreen()) return;
      const now = Date.now();
      if (now - lastAt.current < MIN_INTERVAL_MS) return;
      lastAt.current = now;
      for (const key of PERSONAL_LIST_KEYS) {
        // Relues par `revalidateWatchState`, juste après : pas deux fois.
        if (!returning || (key !== RESUME_KEY && key !== NEXT_UP_KEY)) void mutate(key);
      }
      if (returning) void revalidateWatchState(null);
    };
    const onVisible = () => {
      // Après la question de version (DECISIONS.md §134) : rien pour une page qui se recharge.
      if (document.visibilityState === "visible") afterForegroundCheck(() => refresh(true));
    };
    // Un changement d'onglet — pas l'arrivée sur l'écran, où tout vient d'être demandé.
    if (firstTab.current) firstTab.current = false;
    else refresh(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [tab, mutate]);
}
