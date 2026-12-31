"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { HeroTrailerTarget } from "@/components/cinema/HeroTrailer";
import { usePrefersReducedMotion } from "@/lib/reducedMotion";
import { useTrailerSettings } from "@/lib/trailers/useTrailerSettings";
import { useTrailerSubtitlesWanted } from "@/lib/trailers/useTrailerSubtitles";

/** Une affiche survolée ou choisie aux flèches : au plus tôt, puis dès que le début est prêt. 950 ms : jugé trop pressé (30/12/2026). */
const PREVIEW_DELAY_MS = 2000;

/** Le son des bandes-annonces de la bannière, retenu sur l'appareil : coupé tant qu'on ne l'a pas voulu. */
const SOUND_KEY = "cine:trailer-sound";
function soundWanted(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(SOUND_KEY) === "on";
  } catch {
    return false;
  }
}

/** Le navigateur a-t-il demandé d'économiser les données ? */
const savingData = () =>
  typeof navigator !== "undefined" && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/**
 * Ce que l'accueil du bureau retient de sa bande-annonce (DECISIONS.md §218) : celle qui vient de finir, et le son.
 *
 * Une bande-annonce finie ne repart pas sous les yeux de qui n'a pas bougé : il faut changer de titre.
 */
export function useHeroTrailer() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [muted, setMuted] = useState(() => !soundWanted());
  // Le navigateur refuse le son avant un premier geste sur la page : le choix tient, il attend ce geste.
  const [silenced, setSilenced] = useState(false);
  const [doneHere, setDoneHere] = useState<string | null>(null);

  const finish = useCallback((key: string) => setDoneHere(key), []);

  // Un autre titre est passé dans la bannière : celui d'avant peut se rejouer.
  const noteTitle = useCallback((key: string) => setDoneHere((done) => (done === key ? done : null)), []);

  const onSilenced = useCallback(() => setSilenced(true), []);
  const quiet = muted || silenced;
  const toggleMuted = useCallback(() => {
    setSilenced(false);
    setMuted(!quiet);
    try {
      localStorage.setItem(SOUND_KEY, quiet ? "on" : "off");
    } catch {
      /* Vaut pour cette séance. */
    }
  }, [quiet]);
  useEffect(() => {
    if (!silenced) return;
    const heard = (e: Event) => {
      // Échap ou une touche de combinaison ne lèvent pas ce refus : le son remis là mettrait la vidéo en pause.
      if (navigator.userActivation?.hasBeenActive === false) return;
      // Le bouton du son lui-même répond à son clic.
      if (!(e.target instanceof Element && e.target.closest("[data-trailer-sound]"))) setSilenced(false);
    };
    window.addEventListener("pointerdown", heard);
    window.addEventListener("keydown", heard);
    return () => {
      window.removeEventListener("pointerdown", heard);
      window.removeEventListener("keydown", heard);
    };
  }, [silenced]);

  return { playing, setPlaying, muted: quiet, toggleMuted, onSilenced, videoRef, finish, noteTitle, doneHere };
}

/**
 * La bande-annonce à jouer pour le titre de la bannière, ou `null`. Rien que des valeurs primitives en
 * entrée, pour la raison que donne `useHeroOrder`.
 */
export function useHeroTrailerTarget(
  key: string | null,
  /** Le titre chez Jellyfin ; `null` : pas de fichier, ou pas de bande-annonce. */
  itemId: string | null,
  /** L'accueil est-il l'écran du dessus, sans rien qui joue ? */
  onScreen: boolean,
  /** La bannière montre une affiche choisie. Le carrousel tourne seul : il ne joue jamais rien (30/12/2026). */
  chosen: boolean,
  { doneHere, noteTitle }: Pick<ReturnType<typeof useHeroTrailer>, "doneHere" | "noteTitle">,
): HeroTrailerTarget | null {
  const settings = useTrailerSettings();
  const reducedMotion = usePrefersReducedMotion();
  const subtitles = useTrailerSubtitlesWanted() && settings?.subtitles === true;
  useEffect(() => {
    if (key !== null) noteTitle(key);
  }, [key, noteTitle]);
  if (!settings?.banner || reducedMotion || !onScreen || !chosen || savingData()) return null;
  if (key === null || itemId === null || doneHere === key) return null;
  return { key, itemId, delayMs: PREVIEW_DELAY_MS, subtitles };
}
