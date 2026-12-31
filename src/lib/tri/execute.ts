// La suppression d'un titre par le tri (DECISIONS.md §198), après la confirmation de l'administrateur.
//
// Dans cet ordre, chaque étape dans sa propre garde (une étape qui échoue est notée et n'empêche pas
// les suivantes, sauf la première vérification) :
//  0. le plan est recalculé et comparé à celui que l'administrateur a vu (`fingerprint`) : s'il a changé
//     — un torrent arrivé, un fichier remplacé —, rien ne part et l'aperçu est à refaire ;
//  1. qBittorrent : chaque torrent du plan, cross-seeds compris, **avec ses fichiers** ;
//  2. Radarr ou Sonarr : le titre et ses fichiers (sans exclusion : il pourra être redemandé), puis la
//     bande-annonce que Laterna en gardait (§218) ;
//  3. Jellyseerr : le média, et avec lui toutes ses demandes ;
//     (pour des saisons seules : Sonarr cesse d'abord de les suivre — un refus arrête tout, sinon il
//     reprendrait ce qu'on efface —, puis leurs torrents, leurs fichiers, et les demandes qui ne portaient
//     que sur elles ; la série et ses autres saisons restent) ;
//  4. Jellyfin : une actualisation de la bibliothèque ;
//  5. les caches de Laterna ;
//  6. l'espace rendu, mesuré au disque (qBittorrent efface en arrière-plan : on attend qu'il bouge).
// Des médias, Laterna n'efface rien elle-même : le disque des médias est monté en lecture seule ici.
import { dfStatsAsync } from "@/lib/diskUsage";
import { MEDIA_ROOT } from "@/lib/media-paths";
import { qbittorrent } from "@/lib/clients/qbittorrent";
import { radarr } from "@/lib/clients/radarr";
import { sonarr } from "@/lib/clients/sonarr";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { jellyfin } from "@/lib/clients/jellyfin";
import { invalidateByPrefix, invalidateJellyfinLibrary, invalidateLibrary } from "@/lib/server-cache";
import { taskLog } from "@/lib/taskLog";
import { logError } from "@/lib/logger";
import { unfollowSeasons } from "@/lib/seriesRequest";
import { forgetTitleTrailers } from "@/lib/trailers/forget";
import { planRemoval, forgetDiskIndex } from "./plan";
import { forgetTriPayload } from "./collect";
import { recordRemoval } from "./removals";
import type { TriKind, TriRemoval } from "./types";

export class PlanChangedError extends Error {}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Une seule suppression à la fois : deux à la fois mesureraient l'espace l'une de l'autre. */
let busy = false;

export async function executeRemoval(input: {
  kind: TriKind;
  id: number;
  /** Seulement ces saisons d'une série. */
  seasons?: number[];
  fingerprint: string;
  jellyseerrMediaId: number | null;
  requests: number;
  year: number | null;
  requestedBy: string[];
  sizeBytes: number;
  by: string;
}): Promise<TriRemoval> {
  if (busy) throw new Error("une suppression est déjà en cours");
  busy = true;
  try {
    const plan = await planRemoval(input.kind, input.id, { jellyseerrMediaId: input.jellyseerrMediaId, requests: input.requests }, true, input.seasons);
    if (plan.fingerprint !== input.fingerprint) throw new PlanChangedError("le titre a changé depuis l'aperçu");
    if (plan.downloading.length) throw new Error("un téléchargement de ces saisons est en cours : il les ramènerait");

    const steps: TriRemoval["steps"] = [];
    const step = async (name: string, fn: () => Promise<string | void>) => {
      try {
        const detail = await fn();
        steps.push({ step: name, ok: true, ...(detail ? { detail } : {}) });
      } catch (e) {
        steps.push({ step: name, ok: false, detail: message(e) });
        logError("tri", e, { step: name, title: plan.title });
      }
    };
    const before = await dfStatsAsync(MEDIA_ROOT);

    if (plan.seasons) {
      const chosen = new Set(plan.seasons);
      await unfollowSeasons(input.id, chosen);
      // Un épisode suivi seul dans une saison déjà décochée le resterait : Sonarr ne descend aux épisodes que
      // si la saison change d'état.
      const followed = (await sonarr.getEpisodes(input.id)).filter((e) => chosen.has(e.seasonNumber) && e.monitored);
      if (followed.length) await sonarr.monitorEpisodes(followed.map((e) => e.id), false);
      steps.push({ step: "sonarr", ok: true, detail: "suivi arrêté" });
    }

    if (plan.torrents.length) {
      await step("qbittorrent", async () => {
        await qbittorrent.remove(
          plan.torrents.map((t) => t.hash),
          true
        );
        return `${plan.torrents.length} torrent(s)`;
      });
    }
    await step(input.kind === "movie" ? "radarr" : "sonarr", async () => {
      if (plan.seasons) {
        await sonarr.deleteEpisodeFiles(plan.episodeFileIds);
        return `${plan.episodeFileIds.length} fichier(s)`;
      }
      if (input.kind === "movie") await radarr.deleteMovieWithFiles(input.id);
      else await sonarr.deleteSeriesWithFiles(input.id);
      // Seulement une fois le titre parti. Un fichier que Laterna a elle-même téléchargé, sans étape à lui :
      // un échec ne laisse que quelques Mo.
      await forgetTitleTrailers(plan.tmdbId, input.kind).catch((e) => logError("tri", e, { step: "trailer", title: plan.title }));
    });
    if (plan.jellyseerrMediaId !== null) {
      const mediaId = plan.jellyseerrMediaId;
      await step("jellyseerr", async () => {
        await jellyseerr.deleteMedia(mediaId);
      });
    }
    if (plan.jellyseerrRequestIds.length) {
      await step("jellyseerr", async () => {
        for (const id of plan.jellyseerrRequestIds) await jellyseerr.deleteRequest(id);
        return `${plan.jellyseerrRequestIds.length} demande(s)`;
      });
    }
    await step("jellyfin", async () => {
      await jellyfin.refreshLibrary();
    });
    invalidateLibrary();
    invalidateJellyfinLibrary();
    invalidateByPrefix("jellyseerr:");
    invalidateByPrefix("qbit:");
    forgetDiskIndex();
    forgetTriPayload();

    // L'espace rendu : qBittorrent et Radarr/Sonarr effacent en arrière-plan. On relit le disque jusqu'à
    // ce qu'il ait rendu l'estimation (à 95 %), ou au plus 30 s ; ce qui vient après n'est pas compté.
    let freed: number | null = null;
    if (before.total > 0) {
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const after = await dfStatsAsync(MEDIA_ROOT);
        // Un `df` qui échoue rend -1 : la différence valait alors tout l'espace occupé, inscrit pour toujours au
        // registre des suppressions (24/12/2026). On garde la dernière mesure valable.
        if (after.total <= 0) continue;
        freed = Math.max(0, before.used - after.used);
        if (freed >= plan.freedBytesEstimate * 0.95) break;
      }
    }

    const entry: TriRemoval = {
      at: new Date().toISOString(),
      kind: input.kind,
      title: plan.title,
      year: input.year,
      ...(plan.seasons ? { seasons: plan.seasons } : {}),
      requestedBy: input.requestedBy,
      sizeBytes: plan.seasons ? plan.libraryFiles.reduce((n, f) => n + f.sizeBytes, 0) : input.sizeBytes,
      freedBytes: freed,
      torrents: plan.torrents.length,
      steps,
    };
    recordRemoval(entry);
    // Une collecte partie pendant l'attente du disque n'a pas cette suppression à son registre.
    forgetTriPayload();
    taskLog("tri", `supprimé « ${plan.title} »`, {
      par: input.by,
      ...(plan.seasons ? { saisons: plan.seasons.join(",") } : {}),
      torrents: plan.torrents.length,
      rendu: freed === null ? "?" : `${(freed / 1e9).toFixed(1)} Go`,
      échecs: steps.filter((s) => !s.ok).map((s) => s.step).join(",") || "aucun",
    });
    return entry;
  } finally {
    busy = false;
  }
}
