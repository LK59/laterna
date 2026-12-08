/**
 * Les courbes de mouvement de l'interface, nommées une fois (08/12/2026).
 *
 * Elles étaient écrites en clair à chaque usage — 88 fois, 18 courbes, parfois la même sous deux
 * graphies —, si bien qu'une retouche voulait dire chercher partout. Chacune a ici un nom qui dit son
 * rôle, et sa jumelle CSS dans `globals.css` (`--motion-*`, même valeur — `motion-tokens.test.ts`
 * compare les deux et refuse qu'une courbe nommée réapparaisse en clair ailleurs).
 *
 * Les valeurs sont celles qui existaient, à l'identique : rien ne bouge autrement qu'avant. Elles
 * n'ont pas été fondues en quatre ou cinq, comme le propose la méthode « interface entièrement
 * animée » : mesurées l'une contre l'autre, les plus proches s'écartent encore de 3 à 10 % de leur
 * trajet à un instant donné, les autres de 15 à 70 % — ce sont des choix, pas des doublons.
 * Les courbes qui ne servent qu'à un seul endroit y restent écrites, avec leur raison.
 *
 * Pas `--ease-*` côté CSS : Tailwind 4 définit déjà `--ease-in`, `--ease-out` et `--ease-in-out`
 * pour ses classes `ease-*`, et les redéfinir changerait toutes ces classes.
 */

/** L'entrée ordinaire : vive puis se pose — fiches, fondus, rangées, menus. */
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Une feuille qui glisse ou revient en place, façon iOS — feuilles, panneaux, cadre du lecteur. */
export const EASE_SHEET = "cubic-bezier(0.32, 0.72, 0, 1)";

/** Une sortie : accélère en partant. */
export const EASE_IN = "cubic-bezier(0.4, 0, 1, 1)";

/** L'entrée plus franche encore (expo) — appuis et apparitions brèves du lecteur. */
export const EASE_OUT_EXPO = "cubic-bezier(0.16, 1, 0.3, 1)";

/** L'entrée douce (cubique) — l'épaississement de la barre de lecture. */
export const EASE_OUT_CUBIC = "cubic-bezier(0.33, 1, 0.68, 1)";

/** Un mouvement qui part et arrive doucement. */
export const EASE_IN_OUT = "cubic-bezier(0.45, 0, 0.25, 1)";

/** Un léger rebond au-delà de la cible. */
export const EASE_SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";

/** L'appui du verre liquide : la lentille gonfle un peu plus que sa taille, puis s'y pose. */
export const EASE_PRESS = "cubic-bezier(0.2, 0.9, 0.3, 1.25)";

/** Le carrousel qui se cale sur une affiche après le doigt. */
export const EASE_CAROUSEL = "cubic-bezier(0.25, 0.8, 0.25, 1)";

/** Les mêmes, sous le nom de leur variable CSS — pour le test qui les compare. */
export const MOTION_CSS_VARS: Record<string, string> = {
  "--motion-out": EASE_OUT,
  "--motion-sheet": EASE_SHEET,
  "--motion-in": EASE_IN,
  "--motion-out-expo": EASE_OUT_EXPO,
  "--motion-out-cubic": EASE_OUT_CUBIC,
  "--motion-in-out": EASE_IN_OUT,
  "--motion-spring": EASE_SPRING,
  "--motion-press": EASE_PRESS,
  "--motion-carousel": EASE_CAROUSEL,
};
