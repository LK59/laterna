import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

/**
 * L'optimiseur d'images ne peut plus servir de robinet à entrées de cache (audit F27, 11/12/2026).
 *
 * Toute session — lien de partage compris — pouvait demander
 * `/_next/image?url=https://image.tmdb.org/t/p/w92/x.jpg%3Fn%3D<compteur>` : `remotePatterns` ne fixait
 * pas `search`, Next acceptait donc n'importe quelle chaîne de requête, et la clé du cache hache l'adresse
 * entière — une entrée neuve sur `data/image-cache` à chaque compteur, par largeur et par format. Seule
 * borne : le LRU disque de Next, qui vaut par défaut la moitié de l'espace libre mesuré au démarrage et
 * ne compte que les octets de l'image, quand une entrée de 1 Ko occupe un dossier et un fichier.
 *
 * Ce test passe les adresses par le vrai comparateur de Next, sur la configuration réellement servie.
 */
const req = createRequire(import.meta.url);
type Pattern = { protocol?: string; hostname: string; pathname?: string; search?: string };
const config = req(resolve("next.config.js")) as {
  images: { remotePatterns: Pattern[]; localPatterns?: Pattern[]; maximumDiskCacheSize?: number };
};
const { hasRemoteMatch } = req("next/dist/shared/lib/match-remote-pattern") as {
  hasRemoteMatch: (domains: string[], patterns: Pattern[], url: URL) => boolean;
};
const { hasLocalMatch } = req("next/dist/shared/lib/match-local-pattern") as {
  hasLocalMatch: (patterns: Pattern[] | undefined, url: string) => boolean;
};

const remote = (url: string) => hasRemoteMatch([], config.images.remotePatterns, new URL(url));

describe("next.config.js — images", () => {
  it("accepte toutes les formes d'adresses que l'application émet réellement", () => {
    // Relevées dans le dépôt : TMDB_IMAGE_BASE + taille + fichier (catalogue, distribution, logos,
    // posterPrewarm, bannière), le `remoteUrl` de Radarr (TMDB, `original` redimensionné par
    // tmdbResize) et celui de Sonarr (TheTVDB, anciennes et nouvelles dispositions).
    for (const url of [
      "https://image.tmdb.org/t/p/w92/abc123.jpg",
      "https://image.tmdb.org/t/p/w342/AbCdEf0123456789xyz.jpg",
      "https://image.tmdb.org/t/p/original/AbCdEf.png",
      "https://image.tmdb.org/t/p/w500/logo.svg",
      "https://artworks.thetvdb.com/banners/posters/82459-1.jpg",
      "https://artworks.thetvdb.com/banners/fanart/original/82459-3.jpg",
      "https://artworks.thetvdb.com/banners/v4/series/82459/posters/5f1a2b3c.jpg",
    ]) {
      expect(remote(url), url).toBe(true);
    }
  });

  it("refuse une chaîne de requête, qui ferait une clé de cache neuve pour la même image", () => {
    expect(remote("https://image.tmdb.org/t/p/w92/abc123.jpg?n=1")).toBe(false);
    expect(remote("https://image.tmdb.org/t/p/w92/abc123.jpg?n=2")).toBe(false);
    expect(remote("https://artworks.thetvdb.com/banners/posters/82459-1.jpg?x")).toBe(false);
  });

  it("refuse chez TMDB tout chemin qui n'est pas « taille/fichier »", () => {
    // Un segment de plus ou vide est une autre adresse pour la même image (ou une erreur de TMDB) :
    // rien de ce que l'application émet n'a cette forme.
    expect(remote("https://image.tmdb.org/t/p/w92//abc123.jpg")).toBe(false);
    expect(remote("https://image.tmdb.org/t/p/w92/a/abc123.jpg")).toBe(false);
    expect(remote("https://image.tmdb.org/t/p/abc123.jpg")).toBe(false);
  });

  it("ne laisse passer aucune image locale par l'optimiseur, hors images importées", () => {
    // L'optimiseur demande une image locale par une requête interne sans cookie : `/api/jellyfin/image`
    // y répond par un refus, et `PosterImage` la sert donc sans lui (`skipOptimizer`). Le motif qui
    // l'autorisait, sans `search`, n'ouvrait qu'un chemin de plus à n'importe quelle chaîne de requête.
    // Next ajoute lui-même `/_next/static/media/**` (images importées) à toute liste fournie.
    const local = config.images.localPatterns;
    expect(Array.isArray(local)).toBe(true);
    expect(hasLocalMatch(local, "/api/jellyfin/image?itemId=a&kind=poster&tag=b")).toBe(false);
    expect(hasLocalMatch(local, "/api/jellyfin/image?itemId=a&kind=poster&tag=b&n=2")).toBe(false);
  });

  it("borne le cache disque de l'optimiseur à un budget fixe, et non à la moitié du disque libre", () => {
    const max = config.images.maximumDiskCacheSize;
    expect(typeof max).toBe("number");
    // Mesuré le 11/12/2026 : ~200 Mo pour ~6 200 entrées. Le budget laisse cinq fois cette marge, et
    // ne vaut jamais 0 (qui couperait le cache, donc chaque affiche ré-encodée à chaque demande).
    expect(max).toBeGreaterThanOrEqual(500 * 1024 * 1024);
    expect(max).toBeLessThanOrEqual(5 * 1024 * 1024 * 1024);
  });
});
