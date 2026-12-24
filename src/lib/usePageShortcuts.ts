"use client";

import { useEffect, useRef } from "react";
import { usePlaybackMode } from "@/components/PlaybackProvider";
import { playerHoldsKeyboard } from "@/lib/playerKeyboard";

/**
 * Les raccourcis d'une page de gestion : les listes (`useListKeyNav`) et les fiches film et série.
 *
 * Chacune posait son écouteur avec pour seul silence « on écrit dans un champ » (24/12/2026) :
 *  - Ctrl+F ajoutait le titre à « À voir » pendant que la recherche du navigateur s'ouvrait, et
 *    Alt+← sélectionnait une carte au lieu de revenir en arrière ;
 *  - sous le film en plein écran, « f » modifiait « À voir » sans que rien ne se voie, et les flèches
 *    déplaçaient la sélection cachée (la page reste montée dessous, DECISIONS.md §7.3) ;
 *  - sous une fenêtre ouverte, les flèches parcouraient la grille qu'elle recouvre. La recherche
 *    (Ctrl+K) et la confirmation de suppression des fiches se signalent par `data-page-overlay`. Pas
 *    par `aria-modal` : la recherche laisse Échap à toute fenêtre qui en porte un, et ne se fermerait
 *    plus si elle le portait elle-même.
 *
 * Le gestionnaire est relu à l'appel : l'appelant n'a pas à le stabiliser.
 */
export function usePageShortcuts(onKey: (e: KeyboardEvent) => void): void {
  const handler = useRef(onKey);
  useEffect(() => {
    handler.current = onKey;
  }, [onKey]);

  const playerOwnsKeyboard = playerHoldsKeyboard({ mode: usePlaybackMode() });
  useEffect(() => {
    if (playerOwnsKeyboard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "")) return;
      if (document.querySelector('[aria-modal="true"], [data-page-overlay]')) return;
      handler.current(e);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [playerOwnsKeyboard]);
}
