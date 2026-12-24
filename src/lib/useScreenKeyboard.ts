"use client";

import { useSyncExternalStore } from "react";
import { KEYBOARD_MIN_PX } from "@/lib/ask/viewport";

/**
 * Le clavier de l'écran est-il ouvert ?
 *
 * Né pour les barres flottantes du bas (la pilule du cinéma, celle de la gestion) : pendant la saisie dans
 * Recherche, elles restaient posées au-dessus du clavier — sur Android, ~68 px de résultats cachés dans une
 * fenêtre déjà réduite ; sur iPhone, une pilule collée au clavier (18/11/2026). Elles s'effacent tant qu'il
 * est ouvert et reviennent quand il se ferme.
 *
 * Aucun navigateur ne dit « clavier ». On le reconnaît comme `ask/viewport.ts` : un champ de saisie a le
 * focus **et** la vue visuelle a perdu au moins `KEYBOARD_MIN_PX` depuis la hauteur relevée au moment du
 * focus (avant que le clavier monte). Les deux sont nécessaires :
 * - le focus seul ne suffit pas : le Retour d'Android et le « OK » d'iOS ferment le clavier en laissant le
 *   focus au champ — la barre serait restée absente jusqu'au prochain appui ailleurs ;
 * - la vue seule non plus : une barre d'outils qui se replie, un pincement, une rotation la changent aussi.
 * Sur ordinateur la vue ne rétrécit pas : rien ne change. Un pincement-zoom (`scale` > 1) n'est pas un clavier.
 *
 * Un seul jeu d'écouteurs pour toute l'application, posé au premier abonné (`useSyncExternalStore`).
 */

/** Ce qui ouvre un clavier : un champ de texte, pas une case à cocher, un bouton ou un curseur. */
const TEXT_INPUT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

export function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has((el.getAttribute("type") ?? "").toLowerCase()) && !el.readOnly && !el.disabled;
  }
  return el.isContentEditable;
}

/** La hauteur de la vue relevée au focus d'un champ ; `null` sans champ actif. */
let baseline: number | null = null;
/** La largeur de la vue au même moment : elle change à la rotation, jamais avec un clavier. */
let baselineWidth: number | null = null;
/** Jusqu'à quand la rotation en cours peut encore envoyer ses `resize`. */
let rotatingUntil = 0;
/** Largeur et hauteur n'arrivent pas toujours dans le même `resize` pendant une rotation. */
const ROTATION_SETTLE_MS = 1000;
let open = false;
const listeners = new Set<() => void>();

/**
 * La référence relevée en portrait ne dit rien du paysage (24/12/2026) : clavier fermé, champ toujours actif, tourner
 * le téléphone fait perdre plusieurs centaines de pixels à la vue, et la barre du bas disparaissait. Pendant la
 * rotation, l'état d'avant est gardé et la référence refaite sur la nouvelle vue : fermé, sa hauteur ; ouvert, de quoi
 * rester ouvert jusqu'à ce qu'elle regrandisse.
 */
function followRotation(vv: VisualViewport): void {
  if (baseline === null || vv.scale > 1.05) return;
  const now = performance.now();
  if (baselineWidth !== null && Math.abs(vv.width - baselineWidth) > 1) rotatingUntil = now + ROTATION_SETTLE_MS;
  baselineWidth = vv.width;
  if (now < rotatingUntil) baseline = vv.height + (open ? KEYBOARD_MIN_PX : 0);
}

function measure(): void {
  const vv = window.visualViewport;
  if (vv) followRotation(vv);
  const next =
    baseline !== null && vv !== null && vv !== undefined && vv.scale <= 1.05 && baseline - vv.height >= KEYBOARD_MIN_PX;
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

function onFocusIn(e: FocusEvent): void {
  if (!isTextEntry(e.target)) return;
  // D'un champ à l'autre, le clavier reste ouvert : la référence prise au premier focus est la bonne —
  // la reprendre ici, vue déjà rétrécie, aurait fait revenir la barre par-dessus le clavier.
  if (baseline === null) {
    baseline = window.visualViewport?.height ?? null;
    baselineWidth = window.visualViewport?.width ?? null;
    rotatingUntil = 0;
  }
  measure();
}

function onFocusOut(e: FocusEvent): void {
  // Le focus passe à un autre champ : `focusin` suit, la référence est gardée.
  if (isTextEntry(e.relatedTarget)) return;
  baseline = null;
  measure();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    window.visualViewport?.addEventListener("resize", measure);
    // Un champ peut déjà avoir le focus quand la barre se monte : le clavier n'est pas mesuré pour lui
    // (aucune référence d'avant sa montée), il le sera à son prochain focus.
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      window.visualViewport?.removeEventListener("resize", measure);
      baseline = null;
      open = false;
    }
  };
}

const getSnapshot = () => open;
const getServerSnapshot = () => false;

export function useScreenKeyboard(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
