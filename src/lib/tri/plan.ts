// Ce qu'une suppression du tri emportera (DECISIONS.md §198) — calculé avant la confirmation, et de
// nouveau au moment d'agir : la suppression refuse un plan qui a changé entre-temps (`fingerprint`).
//
// **Les fichiers sont liés.** Ceux de la bibliothèque sont des liens physiques vers ceux que
// qBittorrent partage (et les cross-seeds, d'autres liens vers les mêmes octets) : supprimer le titre
// dans Radarr ou Sonarr ne libère rien tant qu'un torrent garde le même fichier. Le plan retrouve donc
// les torrents par les fichiers eux-mêmes — même périphérique et même inode, ce qui attrape les
// cross-seeds sans deviner sur les noms —, et par l'historique de Radarr ou Sonarr (l'identifiant du
// téléchargement, un torrent dont le fichier n'a jamais été importé).
//
// **Garde-fou** : un torrent dont un fichier est aussi lié dans la bibliothèque **ailleurs que sous ce
// titre** (un pack qui sert deux séries, un fichier partagé) n'est jamais emporté : il est écarté et
// le plan le dit. Laterna ne supprime rien lui-même — qBittorrent, Radarr et Sonarr le font ; il lit
// seulement le disque, monté en lecture seule.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { config } from "@/lib/config";
import { qbittorrentConfigured } from "@/lib/services";
import { ServiceNotConfiguredError } from "@/lib/serviceConfigured";
import { fsSlots } from "@/lib/fsSlots";
import { MEDIA_ROOT, MOVIES_PATH, SEEDS_PATH, TV_PATH } from "@/lib/media-paths";
import { qbittorrent, type QbTorrent } from "@/lib/clients/qbittorrent";
import { radarr } from "@/lib/clients/radarr";
import { sonarr } from "@/lib/clients/sonarr";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { logError } from "@/lib/logger";
import type { TriKind, TriPlan } from "./types";

/** Un fichier du disque : son chemin vu d'ici, son inode (« périphérique:numéro »), ses liens, sa taille. */
export interface DiskFile {
  path: string;
  inode: string;
  links: number;
  size: number;
}

/** « /media/movies/X » (vu de Radarr, Sonarr ou qBittorrent) → « /mnt/media/video/movies/X » (vu d'ici). */
export function localPath(remote: string): string {
  return remote.startsWith("/media/") ? `${MEDIA_ROOT}/${remote.slice("/media/".length)}` : remote;
}

/** Les fichiers de la bibliothèque et des partages, gardés dix minutes. */
interface DiskIndex {
  at: number;
  files: DiskFile[];
  byInode: Map<string, DiskFile[]>;
}
const indexState = ((globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.tri.disk")] ??= { index: null, pending: null, generation: 0 }) as {
  index: DiskIndex | null;
  pending: Promise<DiskIndex> | null;
  /** Avancée par chaque suppression : un parcours commencé avant ne publie pas son index périmé. */
  generation: number;
};

// Huit à la fois, pas trente-deux : un `stat` occupe un fil du pool de libuv (quatre en tout), que les
// résolutions DNS des services partagent. Mesuré le 19/11/2026 : parcours et appels en parallèle, les
// appels à qBittorrent ou Radarr dépassaient leurs 5 s, coincés derrière des milliers de `stat`.
const fsSlot = fsSlots(8);

/**
 * Tous les fichiers sous une racine, sous-titres et .nfo compris (un torrent les emporte aussi) —
 * pas `find -printf`, que le BusyBox de l'image ne connaît pas.
 */
async function walkAll(root: string, depth = 0): Promise<DiskFile[]> {
  if (depth > 10) return [];
  let entries;
  try {
    entries = await fsSlot(() => fs.readdir(root, { withFileTypes: true }));
  } catch {
    return [];
  }
  const nested = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => walkAll(path.join(root, e.name), depth + 1)));
  const files = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e): Promise<DiskFile | null> => {
        const full = path.join(root, e.name);
        try {
          const st = await fsSlot(() => fs.stat(full));
          return { path: full, inode: `${st.dev}:${st.ino}`, links: st.nlink, size: st.size };
        } catch {
          return null;
        }
      })
  );
  return [...nested.flat(), ...files.filter((f): f is DiskFile => f !== null)];
}

export function indexFiles(files: DiskFile[]): Map<string, DiskFile[]> {
  const byInode = new Map<string, DiskFile[]>();
  for (const f of files) byInode.set(f.inode, [...(byInode.get(f.inode) ?? []), f]);
  return byInode;
}

/** Après une suppression, l'index ne vaut plus rien. */
export function forgetDiskIndex(): void {
  indexState.index = null;
  indexState.pending = null;
  indexState.generation++;
}

export async function diskIndex(force = false): Promise<DiskIndex> {
  if (!force && indexState.index && Date.now() - indexState.index.at < 10 * 60_000) return indexState.index;
  // Un seul parcours à la fois : un aperçu demandé pendant la préparation attend celle-ci.
  if (indexState.pending && !force) return indexState.pending;
  const generation = indexState.generation;
  const pending = (async () => {
    const files: DiskFile[] = [];
    for (const root of [MOVIES_PATH, TV_PATH, SEEDS_PATH]) files.push(...(await walkAll(root)));
    const index = { at: Date.now(), files, byInode: indexFiles(files) };
    if (indexState.generation === generation) indexState.index = index;
    return index;
  })();
  indexState.pending = pending;
  try {
    return await pending;
  } finally {
    if (indexState.pending === pending) indexState.pending = null;
  }
}

const under = (path: string, root: string) => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

export interface PlanInput {
  kind: TriKind;
  id: number;
  title: string;
  /** Le dossier du titre, vu d'ici. */
  folder: string;
  torrents: readonly QbTorrent[];
  /** Les identifiants de téléchargement de l'historique de Radarr/Sonarr (minuscules). */
  historyHashes: ReadonlySet<string>;
  index: { files: readonly DiskFile[]; byInode: ReadonlyMap<string, DiskFile[]> };
  jellyseerrMediaId: number | null;
  requests: number;
  /** Seulement ces saisons, et non le titre entier. */
  only?: SeasonScope;
}

/** Ce que Sonarr et Jellyseerr disent des saisons choisies. */
export interface SeasonScope {
  seasons: number[];
  /** Leurs fichiers, vus d'ici. */
  files: { id: number; path: string; size: number }[];
  /** Les téléchargements qui ont aussi servi une autre saison (minuscules). */
  otherHashes: ReadonlySet<string>;
  jellyseerrRequestIds: number[];
  downloading: number[];
}

/** « S01E01.fr.srt » ou « S01E01-thumb.jpg » suit « S01E01.mkv ». Jamais une vidéo : ce serait un autre épisode. */
function follows(file: string, episode: string): boolean {
  const stem = episode.slice(0, episode.length - path.extname(episode).length);
  return (file.startsWith(`${stem}.`) || file.startsWith(`${stem}-`)) && !/\.(mkv|mp4|m4v|avi|ts|m2ts|mov|wmv|webm|mpg|mpeg|iso)$/i.test(file);
}

/** Le plan, à partir de ce qui est déjà lu — pur, donc testable sur un faux disque. */
export function buildPlan(input: PlanInput): TriPlan {
  const libraryRoots = [MOVIES_PATH, TV_PATH];
  // Les fichiers triés par chemin : « tout ce qui est sous ce dossier » devient une plage, trouvée par
  // dichotomie — 4 000 torrents × des dizaines de milliers de fichiers, sinon.
  const sorted = [...input.index.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const byPath = new Map(sorted.map((f) => [f.path, f]));
  const filesUnder = (root: string): DiskFile[] => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].path < root) lo = mid + 1;
      else hi = mid;
    }
    const out: DiskFile[] = [];
    for (let i = lo; i < sorted.length && sorted[i].path.startsWith(root); i++) if (under(sorted[i].path, root)) out.push(sorted[i]);
    return out;
  };
  const only = input.only;
  // Un fichier que Sonarr annonce et que le disque ne montre pas reste au plan, sans lien connu : il ne
  // compte pas dans l'espace rendu.
  const libraryFiles: DiskFile[] = only
    ? only.files.map((f) => byPath.get(f.path) ?? { path: f.path, inode: `?:${f.path}`, links: 0, size: f.size }).sort((a, b) => (a.path < b.path ? -1 : 1))
    : filesUnder(input.folder);
  // Par saison, ce qui part se reconnaît au fichier d'épisode, et non au dossier : une série peut avoir
  // toutes ses saisons dans le même. Ses sous-titres et son .nfo le suivent.
  const gone = new Set(libraryFiles.map((f) => f.path));
  if (only) {
    for (const f of libraryFiles) for (const x of filesUnder(path.dirname(f.path))) if (follows(x.path, f.path)) gone.add(x.path);
  }
  const leaves = (p: string) => (only ? gone.has(p) : under(p, input.folder));
  const titleInodes = new Set([...gone].map((p) => byPath.get(p)?.inode).filter((i) => i !== undefined));

  // Sans `content_path` propre (métadonnées pas encore reçues), le dossier d'enregistrement serait celui
  // de toute la catégorie : tous les torrents passeraient pour les fichiers de celui-ci. Rien, alors.
  const filesOfTorrent = (t: QbTorrent) => {
    const content = (t.content_path ?? "").replace(/\/+$/, "");
    if (!content || content === (t.save_path ?? "").replace(/\/+$/, "")) return [];
    const local = localPath(content);
    // Ni une racine, ni un dossier de catégorie (enfant direct des partages) : ce serait les fichiers de
    // tous les torrents de la catégorie.
    if ([MEDIA_ROOT, MOVIES_PATH, TV_PATH, SEEDS_PATH].includes(local) || path.dirname(local) === SEEDS_PATH) return [];
    return filesUnder(local);
  };

  // Un fichier de ce torrent sert encore dans la bibliothèque — sous un autre titre, ou dans une saison qui
  // reste : on n'y touche pas.
  type Kept = TriPlan["skipped"][number]["reason"];
  const stillServes = (t: QbTorrent, files: readonly DiskFile[]): Kept | null => {
    const kept = files
      .flatMap((f) => input.index.byInode.get(f.inode) ?? [])
      .filter((link) => libraryRoots.some((r) => under(link.path, r)) && !leaves(link.path));
    if (kept.some((link) => !under(link.path, input.folder))) return "autre titre";
    return kept.length > 0 || only?.otherHashes.has(t.hash.toLowerCase()) ? "autre saison" : null;
  };
  const chosen = new Map<string, { t: QbTorrent; why: TriPlan["torrents"][number]["why"] }>();
  const skipped: TriPlan["skipped"] = [];
  for (const t of input.torrents) {
    const files = filesOfTorrent(t);
    const shares = files.some((f) => titleInodes.has(f.inode));
    const fromHistory = input.historyHashes.has(t.hash.toLowerCase());
    if (!shares && !fromHistory) continue;
    const reason = stillServes(t, files);
    if (reason) {
      skipped.push({ hash: t.hash, name: t.name, reason });
      continue;
    }
    chosen.set(t.hash, { t, why: shares ? "fichier commun" : "historique" });
  }
  // Le même contenu sous un autre torrent (même nom, même taille) : un cross-seed qui n'a pas encore de
  // lien commun, ou dont les fichiers sont ailleurs.
  for (const t of input.torrents) {
    if (chosen.has(t.hash)) continue;
    if (![...chosen.values()].some((c) => c.t.name === t.name && c.t.size === t.size)) continue;
    const reason = stillServes(t, filesOfTorrent(t));
    if (reason) {
      if (!skipped.some((s) => s.hash === t.hash)) skipped.push({ hash: t.hash, name: t.name, reason });
    } else chosen.set(t.hash, { t, why: "même contenu" });
  }

  // Ce que le disque récupère : un inode dont tous les liens partent avec la suppression.
  const removedPaths = new Set<string>(libraryFiles.map((f) => f.path));
  for (const { t } of chosen.values()) for (const f of filesOfTorrent(t)) removedPaths.add(f.path);
  let freed = 0;
  const counted = new Set<string>();
  for (const p of removedPaths) {
    const f = byPath.get(p);
    if (!f || counted.has(f.inode)) continue;
    counted.add(f.inode);
    const links = input.index.byInode.get(f.inode) ?? [f];
    const goneLinks = links.filter((l) => removedPaths.has(l.path)).length;
    if (goneLinks >= f.links) freed += f.size;
  }

  const torrents = [...chosen.values()]
    .map(({ t, why }) => ({ hash: t.hash, name: t.name, category: t.category, sizeBytes: t.size, why }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([input.kind, input.id, libraryFiles.map((f) => [f.path, f.size, f.links]), torrents.map((t) => t.hash), ...(only ? [only.seasons, only.downloading] : [])]))
    .digest("hex")
    .slice(0, 16);
  return {
    kind: input.kind,
    id: input.id,
    title: input.title,
    seasons: only?.seasons ?? null,
    libraryFiles: libraryFiles.map((f) => ({ path: f.path.slice(MEDIA_ROOT.length + 1), sizeBytes: f.size })),
    torrents,
    freedBytesEstimate: freed,
    jellyseerrMediaId: input.jellyseerrMediaId,
    requests: only ? only.jellyseerrRequestIds.length : input.requests,
    jellyseerrRequestIds: only?.jellyseerrRequestIds ?? [],
    episodeFileIds: only?.files.map((f) => f.id) ?? [],
    downloading: only?.downloading ?? [],
    skipped,
    fingerprint,
  };
}

type HistoryLine = { downloadId?: string; episodeId?: number };

/** Ce que Sonarr et Jellyseerr savent des saisons choisies, relu à l'instant. */
async function seasonScope(seriesId: number, title: string, tmdbId: number | undefined, seasons: number[]): Promise<Omit<SeasonScope, "otherHashes"> & { seasonOf: ReadonlyMap<number, number>; present: ReadonlySet<number> }> {
  const chosen = new Set(seasons);
  const [files, episodes, queue] = await Promise.all([sonarr.getEpisodeFiles(seriesId), sonarr.getEpisodes(seriesId), sonarr.getQueueForSeries(seriesId)]);
  const mine = files.filter((f) => chosen.has(f.seasonNumber));
  if (mine.length === 0) throw new Error("aucun fichier dans ces saisons");
  if (mine.some((f) => !f.path)) throw new Error("Sonarr ne dit pas où sont les fichiers de ces saisons");
  const seasonOf = new Map(episodes.map((e) => [e.id, e.seasonNumber]));
  const downloading = new Set(queue.map((q) => q.seasonNumber ?? (q.episodeId === undefined ? undefined : seasonOf.get(q.episodeId))).filter((n) => n !== undefined && chosen.has(n)) as number[]);
  // Une demande qui porte aussi une autre saison reste : la retirer ferait oublier celle-là. Un échec
  // n'empêche pas la suppression, comme pour le titre entier.
  let jellyseerrRequestIds: number[] = [];
  if (tmdbId) {
    try {
      const requests = (await jellyseerr.getTvMedia(tmdbId)).mediaInfo?.requests ?? [];
      jellyseerrRequestIds = requests.filter((r) => r.seasons?.length && r.seasons.every((s) => chosen.has(s.seasonNumber))).map((r) => r.id);
    } catch (e) {
      logError("tri", e, { step: "jellyseerr-requests", title });
    }
  }
  return {
    seasons,
    seasonOf,
    present: new Set(files.map((f) => f.seasonNumber)),
    files: mine.map((f) => ({ id: f.id, path: localPath(f.path!), size: f.size })),
    downloading: [...downloading].sort((a, b) => a - b),
    jellyseerrRequestIds,
  };
}

/**
 * Le plan d'un titre, lu en vrai : Radarr ou Sonarr, qBittorrent, l'historique, le disque.
 * `seasons` : seulement ces saisons d'une série.
 *
 * `freshDisk` : relire le disque plutôt que l'index des dix dernières minutes. L'aperçu s'en passe (un
 * parcours complet prend 15 à 25 s) ; la suppression l'exige, et refuse si le plan a changé depuis.
 */
export async function planRemoval(kind: TriKind, id: number, meta: { jellyseerrMediaId: number | null; requests: number }, freshDisk = false, seasons?: number[]): Promise<TriPlan & { tmdbId?: number | null }> {
  // Le titre seul, relu à l'instant (pas la liste entière : 4,9 Mo chez Radarr).
  const item = await (kind === "movie" ? radarr.getMovie(id) : sonarr.getSeriesById(id)).catch(() => null);
  if (!item || !item.path) throw new Error("titre introuvable dans Radarr ou Sonarr");
  const folder = localPath(item.path);
  // Le dossier du titre doit être dans la bibliothèque, et pas la racine elle-même.
  if (!(under(folder, MOVIES_PATH) || under(folder, TV_PATH)) || folder === MOVIES_PATH || folder === TV_PATH) {
    throw new Error(`dossier hors de la bibliothèque : ${item.path}`);
  }
  const scope = seasons ? await seasonScope(id, item.title, item.tmdbId, seasons) : null;
  if (scope?.files.some((f) => !under(f.path, folder))) throw new Error("un fichier de ces saisons est hors du dossier de la série");
  // Le disque d'abord, les services ensuite — jamais en même temps (voir `fsSlot`).
  const index = await diskIndex(freshDisk);
  // L'historique ne sert qu'à retrouver des torrents. Seule l'absence des deux réglages
  // autorise un plan sans client : une configuration incomplète ou une panne doit bloquer.
  const { url, password } = config.qbittorrent;
  const withTorrents = qbittorrentConfigured({ url, password });
  if (!withTorrents && (url.trim() || password)) throw new ServiceNotConfiguredError("qbittorrent");
  const [torrents, history] = withTorrents
    ? await Promise.all([
        qbittorrent.getTorrents(),
        (kind === "movie" ? radarr.getMovieHistory(id) : sonarr.getSeriesHistory(id)).catch((e) => {
          // Pour des saisons, l'historique protège aussi les packs dont les fichiers ne sont pas liés : sans lui, rien ne part.
          if (scope) throw e;
          return [] as HistoryLine[];
        }),
      ])
    : [[], []];
  const hashesOf = (lines: readonly HistoryLine[]) =>
    new Set<string>(lines.map((h) => (h.downloadId ?? "").toLowerCase()).filter((h) => /^[0-9a-f]{40}$/.test(h)));
  if (scope) {
    // `history/series` ne rend que le numéro de l'épisode, même avec `includeEpisode` (Sonarr 4.0.20) : la saison
    // se lit dans la liste des épisodes. Un épisode inconnu compte pour une autre : dans le doute, le torrent reste.
    // Une saison qui n'a plus aucun fichier ne retient rien : supprimées l'une après l'autre, les saisons d'un même
    // pack l'auraient sinon gardé pour toujours, chacune au nom de la précédente.
    const { seasonOf, present, ...rest } = scope;
    const chosen = new Set(scope.seasons);
    const lines = (history as HistoryLine[]).map((h) => ({ ...h, season: h.episodeId === undefined ? undefined : seasonOf.get(h.episodeId) }));
    const mine = lines.filter((h) => h.season !== undefined && chosen.has(h.season));
    const others = lines.filter((h) => h.season === undefined || (!chosen.has(h.season) && present.has(h.season)));
    const only: SeasonScope = { ...rest, otherHashes: hashesOf(others) };
    return buildPlan({ kind, id, title: item.title, folder, torrents, historyHashes: hashesOf(mine), index, requests: 0, jellyseerrMediaId: null, only });
  }
  const historyHashes = hashesOf(history as HistoryLine[]);
  // La collecte ne connaît le média Jellyseerr que par une demande. Un titre ajouté directement dans Radarr
  // ou Sonarr n'en a pas, mais Jellyseerr le suit quand même (658 titres sur 1 292 le 29/12/2026) : l'étape
  // était sautée, et le titre y restait « disponible » après sa suppression. On le demande alors par TMDB,
  // comme le font les fiches. Un échec n'empêche pas la suppression : il est noté.
  let jellyseerrMediaId = meta.jellyseerrMediaId;
  if (jellyseerrMediaId === null && item.tmdbId) {
    try {
      const media = await (kind === "movie" ? jellyseerr.getMovieMedia(item.tmdbId) : jellyseerr.getTvMedia(item.tmdbId));
      jellyseerrMediaId = media.mediaInfo?.id ?? null;
    } catch (e) {
      logError("tri", e, { step: "jellyseerr-media", title: item.title });
    }
  }
  const plan = buildPlan({ kind, id, title: item.title, folder, torrents, historyHashes, index, requests: meta.requests, jellyseerrMediaId });
  return { ...plan, tmdbId: item.tmdbId || null };
}
