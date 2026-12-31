"use client";

import { useT } from "@/components/TranslationProvider";
import { ConfigurationPage, ConfigurationSection } from "@/components/settings/ConfigurationSection";
import { TrailersCard, TrailerSubtitlesCard } from "@/components/settings/TrailersCard";
import { CONFIG_LAYOUT } from "@/lib/settings/configLayout";

/**
 * Configuration → Bandes-annonces (DECISIONS.md §218) : où elles se lisent, ce que le serveur en garde, et
 * l'état d'yt-dlp qui va les chercher.
 */
export default function BandesAnnoncesPage() {
  const t = useT();
  return (
    <ConfigurationPage title={t("nav.config.trailers")} subtitle={t("config.trailers.hint")}>
      <ConfigurationSection cards={CONFIG_LAYOUT.trailers} />
      <TrailerSubtitlesCard />
      <TrailersCard />
    </ConfigurationPage>
  );
}
