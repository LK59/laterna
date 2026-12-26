import type { NewsContentByLang } from "./content";

/**
 * La page « 10.73 » — les pastilles de qualité et les plaques de « Détails » (26/12/2026, §8 et §152).
 * **Discrète** (`seedQuietNewsPage`, §73) : dans Compte → Nouveautés, sans que la fenêtre s'ouvre pour personne.
 */
export const NEWS_1073_VERSION = "10.73";
/** Le marqueur dans `migrations_done` : posé une fois, la page n'est plus jamais réécrite. */
export const NEWS_1073_SEED = "news-seed-10.73-discrete";

export const NEWS_1073_CONTENT: NewsContentByLang = {
  fr: {
    sections: [
      {
        title: "Fiches",
        entries: [
          { icon: "sheets", title: "De nouvelles pastilles de qualité", text: "« 4K » en métal satiné, Dolby Vision et HDR plus élégants, et « Full HD » enfin indiqué.", badge: "" },
          { icon: "sheets", title: "Des plaques dans « Détails »", text: "chaque technologie de l'image et du son du film, d'un coup d'œil.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Cette mise à jour embellit les pastilles de qualité et la fenêtre « Détails ».",
    fixes: [],
  },
  en: {
    sections: [
      {
        title: "Title pages",
        entries: [
          { icon: "sheets", title: "New quality badges", text: "“4K” in satin metal, more elegant Dolby Vision and HDR, and “Full HD” now shown.", badge: "" },
          { icon: "sheets", title: "Plates in “Details”", text: "every picture and sound technology of the film, at a glance.", badge: "" },
        ],
      },
    ],
    fixesSummary: "This update refines the quality badges and the “Details” window.",
    fixes: [],
  },
  es: {
    sections: [
      {
        title: "Fichas",
        entries: [
          { icon: "sheets", title: "Nuevas etiquetas de calidad", text: "«4K» en metal satinado, Dolby Vision y HDR más elegantes, y «Full HD» por fin indicado.", badge: "" },
          { icon: "sheets", title: "Placas en «Detalles»", text: "cada tecnología de imagen y sonido de la película, de un vistazo.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Esta actualización embellece las etiquetas de calidad y la ventana «Detalles».",
    fixes: [],
  },
  de: {
    sections: [
      {
        title: "Titelseiten",
        entries: [
          { icon: "sheets", title: "Neue Qualitätsplaketten", text: "„4K“ in satiniertem Metall, eleganteres Dolby Vision und HDR, und „Full HD“ wird jetzt angezeigt.", badge: "" },
          { icon: "sheets", title: "Plaketten unter „Details“", text: "alle Bild- und Tontechnologien des Films auf einen Blick.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Dieses Update verschönert die Qualitätsplaketten und das Fenster „Details“.",
    fixes: [],
  },
};
