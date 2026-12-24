"use client";

import { useState } from "react";
import type { CinemaRoute } from "@/lib/cinemaRoute";

/**
 * Films ou séries : ce que montre la grille complète (DECISIONS.md §39).
 *
 * L'onglet de l'adresse, tant qu'aucune fiche ne recouvre la grille ; celui d'avant la fiche ensuite. Une
 * série ouverte depuis la filmographie d'un acteur écrit `tab=series` (`openLibraryTitle`) : sous la fiche,
 * la grille des films changeait de clé, était démontée, et le retour la rendait neuve — tri, filtres,
 * recherche et défilement perdus sans que le spectateur ait changé d'onglet (24/12/2026). Une seule
 * fonction pour les deux écrans : la clé, le type et les titres de la grille en viennent ensemble.
 */
export function useBrowseTab(route: Pick<CinemaRoute, "tab" | "film" | "serie" | "discover" | "person">): CinemaRoute["tab"] {
  const covered = route.film !== null || route.serie !== null || route.discover !== null || route.person !== null;
  const [tab, setTab] = useState(route.tab);
  if (!covered && tab !== route.tab) setTab(route.tab);
  return covered ? tab : route.tab;
}
