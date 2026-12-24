"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * L'appui long d'un doigt, et son équivalent au bureau — le clic droit et la touche menu du
 * clavier, que le navigateur rend tous deux en `contextmenu`.
 *
 * Écrit pour « Retirer de Reprendre » (23/09/2026) : une action rare, qu'on ne veut pas voir sur la
 * carte, et qu'on trouve là où on la cherche. Un demi-seconde sans bouger ; un doigt qui glisse fait
 * défiler la rangée, pas le menu. Le clic qui suit l'appui long est avalé — sans quoi relâcher le
 * doigt ouvrirait aussi le film.
 */
const HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 10;
/** Le clic qui suit un appui long arrive dans cette fenêtre après le relâchement — comme `CLICK_ECHO_MS` de `useTap`. */
const ECHO_MS = 700;

export function useLongPress(onLongPress: (() => void) | undefined) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  /** L'instant où le doigt est parti : passé `ECHO_MS`, aucun clic n'est plus l'écho de cet appui. */
  const releasedAt = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const release = useCallback(() => {
    cancel();
    releasedAt.current = Date.now();
  }, [cancel]);

  if (!onLongPress) return {};

  return {
    onPointerDown: (e: React.PointerEvent) => {
      // Remis à zéro pour tout pointeur, souris comprise : un appui long resté « déclenché »
      // avalait sinon le prochain clic, même à la souris (23/09/2026).
      fired.current = false;
      releasedAt.current = null;
      // La minuterie d'un premier doigt encore posé (24/12/2026) : écrasée sans être arrêtée, elle ouvrait le menu une
      // demi-seconde plus tard, doigts levés ou page défilée. Et deux doigts ne sont pas un appui long.
      const secondFinger = origin.current !== null;
      cancel();
      if (secondFinger) return;
      // La souris a son clic droit ; l'appui long est celui du doigt et du stylet.
      if (e.pointerType === "mouse") return;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        fired.current = true;
        timer.current = null;
        onLongPress();
      }, HOLD_MS);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const from = origin.current;
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > MOVE_TOLERANCE_PX) cancel();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      // Le doigt déclenche aussi `contextmenu` sur certains navigateurs : une seule ouverture.
      if (fired.current && releasedAt.current === null) return;
      // Déclenché, comme par le minuteur : sur Android, `contextmenu` arrive souvent avant nos
      // 500 ms, et le clic qui suit le relâchement ouvrait la fiche en plus du menu. Seulement sous un
      // doigt posé (24/12/2026) : ni le clic droit ni la touche menu ne sont suivis d'un clic, et le
      // premier Entrée d'après, menu refermé, était avalé à sa place.
      fired.current = origin.current !== null;
      cancel();
      onLongPress();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current) return;
      fired.current = false;
      if (releasedAt.current !== null && Date.now() - releasedAt.current > ECHO_MS) return;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
