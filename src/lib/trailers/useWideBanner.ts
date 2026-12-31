"use client";

import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { requireDwell } from "@/lib/pointerHover";

/** Le temps sans rien toucher avant que les rangées descendent. */
export const STILL_MS = 1500;
/** La souris restée sur les rangées descendues : c'est elles qu'on veut. Moins, elle ne faisait que passer. */
export const LINGER_MS = 400;
/** Ce qui reste des rangées en bas de l'écran : le nom de la première et le haut de ses affiches. */
const PEEK_PX = 136;

/**
 * De combien les rangées et le texte de la bannière descendent pendant qu'une bande-annonce joue (DECISIONS.md
 * §218) : elles en couvraient la moitié. `0` : l'accueil ordinaire.
 *
 * Dès qu'on ne touche plus à rien. La molette, une touche, ou la souris qui s'arrête sur les rangées les ramène.
 * **Rien ne bouge sous une souris en route vers un bouton** : ni quand elle quitte les rangées, ni avant qu'elle
 * arrive, ni tant qu'elle y est posée. Au moindre mouvement, le bouton du son partait sous la main (30/12/2026).
 */
export function useWideBanner(
  /** Le titre dont la bande-annonce est à l'écran. */
  playing: string | null,
  heroRef: RefObject<HTMLElement | null>,
  rowsRef: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
): number {
  const [shift, setShift] = useState(0);
  if (playing === null && shift !== 0) setShift(0);

  useEffect(() => {
    if (playing === null) return;
    requireDwell(true);
    let wide = false;
    let timer: ReturnType<typeof setTimeout>;
    let lingering: ReturnType<typeof setTimeout> | undefined;
    const widen = () => {
      const rows = rowsRef.current;
      const video = videoRef.current;
      if (!rows || !video) return;
      if (heroRef.current?.querySelector("button:hover, a:hover")) return arm();
      // Sans dépasser le bas de l'image : un film en 2.39 finit bien avant celui de l'écran.
      const picture = video.offsetHeight * (1 - 2 * Number(video.dataset.bars));
      wide = true;
      setShift(Math.max(0, Math.round(Math.min(rows.offsetHeight - PEEK_PX, picture - rows.offsetTop))));
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(widen, STILL_MS);
    };
    const settle = () => {
      clearTimeout(lingering);
      lingering = undefined;
    };
    const back = () => {
      settle();
      wide = false;
      setShift(0);
      arm();
    };
    const onPointer = (e: PointerEvent) => {
      if (!wide) return arm();
      const rows = rowsRef.current;
      if (!rows || e.clientY < rows.getBoundingClientRect().top) settle();
      else lingering ??= setTimeout(back, LINGER_MS);
    };
    // Avant les flèches de la grille : elles mesurent où sont les affiches.
    const onKey = () => flushSync(back);
    arm();
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("wheel", back, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", back);
    return () => {
      requireDwell(false);
      clearTimeout(timer);
      settle();
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("wheel", back);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", back);
    };
  }, [playing, heroRef, rowsRef, videoRef]);

  return shift;
}
