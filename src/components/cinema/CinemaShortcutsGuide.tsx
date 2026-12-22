"use client";

import { useEffect, useState } from "react";
import { ArrowUp, ArrowDown, ArrowLeft, ArrowRight, CornerDownLeft, Undo2 } from "lucide-react";
import { useT } from "@/components/TranslationProvider";
import { useIsTouch } from "@/lib/useIsMobile";
import { isFireTv } from "@/lib/fireTv";

// TV-remote-style legend, browse screen only — CinemaMovieDetail intentionally shows nothing
// but its own backdrop/menu (see its doc comment), so this never renders there. Purely
// informational, never focusable/interactive itself.
/** Les touches qui disent « je me sers du clavier » sur l'accueil — celles que la légende nomme, et Tab. */
const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Tab", "/"]);

/**
 * Le clavier sert-il en ce moment ? Vrai dès une touche de navigation, faux dès que la souris bouge,
 * clique ou fait défiler. Un `pointermove` sans déplacement ne compte pas : le navigateur en envoie un
 * quand la page défile sous une souris immobile, et chaque flèche aurait aussitôt caché la légende. La
 * position dans la fenêtre est comparée à la dernière connue : le WebKit du banc laisse `movementX` et
 * `screenX` à 0 (mesuré le 22/12/2026), et la légende n'y partait jamais.
 */
function useKeyboardInUse(): boolean {
  const [inUse, setInUse] = useState(false);
  useEffect(() => {
    let last: { x: number; y: number } | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (NAV_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) setInUse(true);
    };
    const onMove = (e: PointerEvent) => {
      const moved = last !== null && (last.x !== e.clientX || last.y !== e.clientY);
      last = { x: e.clientX, y: e.clientY };
      if (moved) setInUse(false);
    };
    const onMouse = () => setInUse(false);
    // En capture : la grille et les rangées consomment leurs flèches avant la fenêtre.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onMouse, { passive: true });
    window.addEventListener("wheel", onMouse, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onMouse);
      window.removeEventListener("wheel", onMouse);
    };
  }, []);
  return inUse;
}

/**
 * Montrée seulement pendant qu'on se sert du clavier (22/12/2026, demandé par le propriétaire) : à la
 * souris, elle occupait le coin pour rien. Et elle ne dit que des touches vraies ici : « Retour » n'y
 * faisait rien (Échap ne ferme que les fiches et les panneaux), « / » ouvre la recherche et n'était dit
 * nulle part. La Fire TV garde « Retour », une vraie touche de sa télécommande, et sa légende permanente.
 *
 * Le bouton « Tous les films » occupe toujours le coin (13/10/2026) — la légende se range à sa gauche,
 * dans la même rangée que lui (`CinemaClient`) : posée à une distance fixe du bord, elle recouvrait le
 * bouton des téléchargements arrivé à côté de lui le 19/10/2026 (relevé par Victor le même jour).
 */
export function CinemaShortcutsGuide() {
  const t = useT();
  // Pas sur un appareil qu'on touche (15/10/2026, MOBILE-10) : sur un iPad en portrait (834 px, donc
  // au-delà de `md`), la légende recouvrait la moitié droite de la bascule Films/Séries — « Séries »
  // ne répondait plus au doigt. Et des flèches et une touche Entrée n'y décrivent rien. La Fire TV
  // garde la sienne : c'est sa télécommande qu'elle documente, quoi que Silk dise de son pointeur.
  const touch = useIsTouch();
  const keyboard = useKeyboardInUse();
  const remote = isFireTv();
  if (touch && !remote) return null;
  const shown = remote || keyboard;

  return (
    <div
      // hidden below md: this legend is ~330px of chrome pinned right, and the Films/Séries
      // toggle is centred at the same height — on a narrow window the two collide. The shortcuts
      // it documents are the arrow keys, which anyone on a window that small is least likely to
      // be driving the screen with anyway.
      // `md` (768 px) ne suffisait plus depuis que la bascule a gagné « Livres » : à 1024 px (un
      // portable courant), la légende chevauchait « Livres » de 6 px en français, davantage en
      // espagnol (« Películas », « Seleccionar »). Mesuré le 18/11/2026 : plus aucun contact dès
      // ~1 060 px en français ; 1 180 px laisse la marge des quatre langues.
      // Le coin haut-droit est de nouveau libre : la loupe qui l'occupait a rejoint le rail, à
      // gauche, avec le reste de la navigation.
      // `pointer-events-none` : purement informative, elle ne prend jamais un clic à ce qu'elle
      // chevaucherait encore (une fenêtre étroite de portable tactile, par exemple).
      aria-hidden={!shown}
      className={`pointer-events-none hidden items-center gap-3 rounded-full px-4 py-2 text-xs text-muted transition-opacity duration-200 player-bar min-[1180px]:flex ${shown ? "opacity-100" : "opacity-0"}`}
    >
      <span className="flex items-center gap-1">
        <ArrowUp size={12} />
        <ArrowDown size={12} />
        <ArrowLeft size={12} />
        <ArrowRight size={12} />
        {t("cinema.shortcutsNavigate")}
      </span>
      <span className="flex items-center gap-1">
        <CornerDownLeft size={12} />
        {t("cinema.shortcutsSelect")}
      </span>
      <span className="flex items-center gap-1">
        {remote ? (
          <>
            <Undo2 size={12} />
            {t("cinema.back")}
          </>
        ) : (
          <>
            <span aria-hidden className="w-3 text-center font-semibold leading-none">/</span>
            {t("cinema.shortcutsSearch")}
          </>
        )}
      </span>
    </div>
  );
}
