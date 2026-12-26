"use client";

import { bannerQualityBadges, qualityBadges, type VideoQuality } from "@/lib/videoQuality";

/**
 * Les étiquettes de qualité, à côté de l'année et de la durée.
 *
 * Un seul composant pour les cinq endroits qui décrivent un titre — deux bannières, deux fiches et
 * la fiche mobile. Cinq copies d'une même liste finiraient par ne plus dire la même chose du même
 * film selon l'écran où on le regarde.
 *
 * Rien sur l'audio, que le lecteur ré-encode — voir `videoQuality`.
 *
 * **L'aspect** (Victor, 26/12/2026, choisi au Lab, lot K) : « 4K » en argent satiné, « Dolby Vision » et
 * « HDR » sans cadre, « Full HD » en contour fin, « 720p » et « SD » plus effacés. Avant, toutes avaient le même
 * contour gris : la meilleure image et la moins bonne se ressemblaient. Les matières sont dans `globals.css`
 * (`quality-*`). Jamais d'or : il dit ce qui est « à moi », et la note IMDb est jaune sur la même ligne.
 *
 * **Des pastilles nues, à poser dans une rangée.** Le fragment est délibéré : les quatre appelants
 * les mêlent à d'autres informations — la note, la durée, les genres — et un conteneur imposé ici
 * casserait cet alignement. Le prix est qu'une colonne flex les étire chacune sur toute sa
 * largeur, ce qui est arrivé une fois, sur la bannière du téléphone en paysage.
 */
const LOOK: Record<string, string> = {
  "4K": "quality-metal px-1.5 py-px",
  "Dolby Vision": "quality-word",
  HDR: "quality-word quality-spectrum",
  "Full HD": "quality-outline px-1.5 py-px",
};

export function QualityBadges({
  quality,
  className = "",
  onOpen,
  openLabel,
  banner = false,
}: {
  quality: VideoQuality | null | undefined;
  className?: string;
  /**
   * Touchée, une pastille ouvre la fenêtre « Détails » du film (DECISIONS.md §152, 13/11/2026). **Fiches de
   * films seulement** : les bannières de l'accueil, les fiches de séries et la fiche d'un lien de partage ne la
   * passent pas, et leurs pastilles restent du texte. La zone de toucher est la pastille elle-même, sans marge
   * élargie : posée dans la ligne d'infos, à côté de l'année et de la durée, une cible plus grande s'ouvrait
   * au moindre défilement du doigt.
   */
  onOpen?: () => void;
  /** Le nom de ce que la pastille ouvre, pour les lecteurs d'écran (« Détails »). */
  openLabel?: string;
  /** Sur une bannière de l'accueil : seulement 4K, Dolby Vision et HDR (`bannerQualityBadges`). */
  banner?: boolean;
}) {
  const badges = banner ? bannerQualityBadges(quality) : qualityBadges(quality);
  if (badges.length === 0) return null;
  const look = (badge: string) => `quality-badge ${LOOK[badge] ?? "quality-outline quality-low px-1.5 py-px"} ${className}`;
  return (
    <>
      {badges.map((badge) =>
        onOpen ? (
          <button
            key={badge}
            type="button"
            data-quality-open=""
            onClick={onOpen}
            aria-label={openLabel ? `${badge} — ${openLabel}` : badge}
            className={`${look(badge)} cursor-pointer transition-[filter] hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white`}
          >
            {badge}
          </button>
        ) : (
          <span key={badge} className={look(badge)}>
            {badge}
          </span>
        )
      )}
    </>
  );
}
