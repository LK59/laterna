import { matchSeries, unmatched, type SeriesMatch } from "@/lib/seriesMatch";
import { saveLinks, seasonLinks } from "@/lib/seasonLinks";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { sonarr, type SonarrEpisode, type SonarrSeries } from "@/lib/clients/sonarr";
import { serviceConfigured } from "@/lib/serviceConfigured";
import { HttpError } from "@/lib/http";
import type { JellyseerrIdentity } from "@/lib/jellyseerrIdentity";
import { logError } from "@/lib/logger";
import { withRequestRefusalCode } from "@/lib/requestRefusal";
import { planSeasons, type PlannedSeason } from "@/lib/seasonPlan";
import { cachedSeries, invalidateByPrefix, invalidateLibrary } from "@/lib/server-cache";

/**
 * Lire l'état des saisons d'une série, et les demander (DECISIONS.md §215). La décision est dans `seasonPlan.ts` ;
 * ici, on lit les deux services et on agit.
 */

type TvMedia = Awaited<ReturnType<typeof jellyseerr.getTvMedia>>;
export interface SonarrView {
  series: SonarrSeries;
  episodes: SonarrEpisode[];
  queuedEpisodeIds: ReadonlySet<number>;
}

/** La série chez Sonarr, relue. `null` : il ne l'a pas. Lève s'il ne répond pas. */
export async function readSonarrSeries(seriesId: number): Promise<SonarrView | null> {
  let series: SonarrSeries;
  try {
    series = await sonarr.getSeriesById(seriesId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  }
  const [episodes, queue] = await Promise.all([sonarr.getEpisodes(seriesId), sonarr.getQueueForSeries(seriesId)]);
  return { series, episodes, queuedEpisodeIds: new Set(queue.flatMap((q) => (q.episodeId ? [q.episodeId] : []))) };
}

/**
 * Le numéro que garde Jellyseerr peut dater d'avant une réinstallation de Sonarr, ou venir d'un second Sonarr : il
 * désigne alors une autre série, dont on lirait l'état et changerait le suivi. Les deux identifiants, car TMDB en change.
 */
export function isSameSeries(series: SonarrSeries, tmdbId: number, tvdbId: number | null | undefined): boolean {
  return series.tmdbId === tmdbId || (!!tvdbId && series.tvdbId === tvdbId);
}

async function sonarrViewOf(tmdbId: number, media: TvMedia): Promise<SonarrView | null | undefined> {
  if (!serviceConfigured("sonarr")) return undefined;
  try {
    // La liste gardée peut avoir deux minutes : une série ajoutée à l'instant n'y est pas, Jellyseerr la nomme.
    const known = (await cachedSeries()).find((s) => s.tmdbId === tmdbId)?.id;
    const id = known ?? media.mediaInfo?.externalServiceId;
    if (!id) return null;
    const view = await readSonarrSeries(id);
    return known || !view || isSameSeries(view.series, tmdbId, media.mediaInfo?.tvdbId) ? view : undefined;
  } catch (err) {
    logError("season-plan.sonarr", err, { tmdbId });
    return undefined;
  }
}

export interface SeriesPlan {
  status: number;
  seasons: PlannedSeason[];
  sonarr: SonarrView | null | undefined;
}

/**
 * `hidden` : un titre que la vue du compte lui cache n'a aucun état pour lui (§54) — ses saisons, celles de TMDB,
 * comme s'il n'était nulle part.
 */
interface Visibility {
  hidden?: boolean;
  hiddenKeys?: ReadonlySet<string>;
}

interface InternalPlan extends SeriesPlan {
  match?: SeriesMatch;
}

// Les numéros restent ceux de Sonarr jusqu'à la sortie du plan. En particulier, une
// relance, un changement de suivi et une création utilisent tous la même traduction.
async function internalPlan(tmdbId: number, visibility: Visibility, wanted?: number[], current?: TvMedia): Promise<InternalPlan> {
  const media = current ?? await jellyseerr.getTvMedia(tmdbId);
  let known = media.seasons ?? [];
  const hidden = visibility.hidden || visibility.hiddenKeys?.has(`series:${tmdbId}`);
  const publicOnly = () => ({ status: 1, seasons: planSeasons({ known, sonarr: null, now: Date.now() }), sonarr: undefined });
  if (hidden && !wanted) return publicOnly();

  let source = media;
  let match: SeriesMatch | undefined;
  if (media.externalIds?.tvdbId === null && !media.mediaInfo?.tvdbId) {
    if (wanted) {
      const resolved = await matchSeries(tmdbId, media, wanted);
      source = resolved.parent;
      match = resolved.match;
    } else {
      // Ne pas lancer une recherche externe à chaque ouverture de fiche.
      const links = seasonLinks().filter((l) => l.tmdb === tmdbId);
      if (!links.length) return publicOnly();
      const parent = links[0].parent;
      match = { parent, numbers: new Map(links.filter((l) => l.parent === parent).map((l) => [l.season, l.target])) };
      source = await jellyseerr.getTvMedia(parent);
    }
    const numbers = match.numbers;
    known = known.flatMap((s) => {
      const target = numbers.get(s.seasonNumber);
      return target ? [{ ...s, seasonNumber: target }] : [];
    });
  }
  const id = match?.parent ?? tmdbId;
  const masked = hidden || visibility.hiddenKeys?.has(`series:${id}`);
  const view = masked ? undefined : await sonarrViewOf(id, source);
  if (match && view && view.series.tvdbId !== source.externalIds?.tvdbId) throw unmatched();
  const info = masked ? undefined : source.mediaInfo;
  const seasons = planSeasons({ known, mediaStatus: info?.status, mediaSeasons: info?.seasons, requests: info?.requests, sonarr: view, now: Date.now() });
  if (!match) {
    // Une saison qui a sa propre fiche TMDB ne se redemande pas sur la fiche parente.
    const extra = seasons.some((s) => !known.some((k) => k.seasonNumber === s.seasonNumber));
    const separate = extra ? seasonLinks().filter((l) => l.parent === tmdbId) : [];
    const visible = seasons.filter((s) => !separate.some((l) => l.target === s.seasonNumber));
    return { status: info?.status ?? 1, seasons: visible, sonarr: view };
  }
  const subset = seasons.filter((s) => known.some((k) => k.seasonNumber === s.seasonNumber));
  if (!wanted) {
    const rest = (media.seasons ?? []).filter((s) => !match.numbers.has(s.seasonNumber));
    const visible = subset.map((s) => ({ ...s, seasonNumber: original(match, s.seasonNumber) }));
    visible.push(...planSeasons({ known: rest, sonarr: null, now: Date.now() }));
    const status = visible.length && visible.every((s) => s.state === "available") ? 5 :
      visible.some((s) => s.state === "available" || s.state === "partial") ? 4 :
      visible.some((s) => s.state !== "requestable" && s.state !== "upcoming") ? 3 : 1;
    return { status, seasons: visible.sort((a, b) => a.seasonNumber - b.seasonNumber), sonarr: view };
  }
  // Mémoriser une correspondance vérifiée même si la saison est déjà présente.
  // Une panne de la base doit précéder toute écriture chez Jellyseerr ou Sonarr.
  saveLinks([...match.numbers].map(([season, target]) => ({
    tmdb: tmdbId, season, parent: match.parent, target, title: media.name ?? media.originalName ?? "",
  })));
  return { status: 1, seasons: subset, sonarr: view, match };
}

function original(match: SeriesMatch, number: number) {
  for (const [season, target] of match.numbers) if (target === number) return season;
  throw unmatched();
}

export function readSeriesPlan(tmdbId: number, visibility: Visibility = {}): Promise<SeriesPlan> {
  return internalPlan(tmdbId, visibility);
}

/** La fiche du lecteur garde son unique lecture habituelle pour les séries ordinaires. */
export async function seriesMediaStatus(tmdbId: number, hiddenKeys: ReadonlySet<string>) {
  const media = await jellyseerr.getTvMedia(tmdbId);
  if (media.externalIds?.tvdbId !== null || media.mediaInfo?.tvdbId) return media.mediaInfo?.status ?? null;
  return (await internalPlan(tmdbId, { hiddenKeys }, undefined, media)).status;
}

const EDITS = Symbol.for("cine.sonarr-edits");
const edits = ((globalThis as { [EDITS]?: Map<number, Promise<unknown>> })[EDITS] ??= new Map<number, Promise<unknown>>());

/**
 * Changer une série dans Sonarr : une écriture à la fois par série, sur une lecture du moment.
 *
 * Sonarr ne prend que la série entière. Une annulation et une demande simultanées partaient chacune de sa propre
 * lecture : la seconde écriture remettait l'état d'avant la première, et une saison confirmée n'était plus suivie.
 * `null` : rien à changer.
 */
function editSeries(seriesId: number, change: (series: SonarrSeries) => SonarrSeries | null): Promise<void> {
  const run = (edits.get(seriesId) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const next = change(await sonarr.getSeriesById(seriesId));
      if (next) await sonarr.updateSeries(seriesId, { ...next });
    });
  edits.set(seriesId, run);
  const forget = () => { if (edits.get(seriesId) === run) edits.delete(seriesId); };
  run.then(forget, forget);
  return run;
}

/**
 * Suivre exactement ces saisons-là de plus.
 *
 * Réveiller une série que Sonarr ne suivait plus réveille aussi ses autres saisons restées cochées : demander la
 * saison 6 relançait les manques des cinq premières. Celles-là sont décochées avant — la série étant éteinte, elles
 * ne faisaient rien arriver. Une saison complète garde sa coche.
 */
function wakeOnly(series: SonarrSeries, episodes: SonarrEpisode[], wanted: ReadonlySet<number>): NonNullable<SonarrSeries["seasons"]> {
  const incomplete = new Set(episodes.filter((e) => !e.hasFile).map((e) => e.seasonNumber));
  return (series.seasons ?? []).map((s) =>
    !series.monitored && !wanted.has(s.seasonNumber) && incomplete.has(s.seasonNumber) ? { ...s, monitored: false } : s
  );
}

const sameFollowing = (a: SonarrSeries["seasons"], b: SonarrSeries["seasons"]) =>
  (a ?? []).every((s, i) => s.monitored === b?.[i]?.monitored);

/** Avant une demande ordinaire : Jellyseerr va rallumer la série entière, ses autres saisons ne doivent pas suivre. */
async function quietOtherSeasons({ series: { id }, episodes }: SonarrView, wanted: ReadonlySet<number>): Promise<void> {
  await editSeries(id, (series) => {
    const seasons = wakeOnly(series, episodes, wanted);
    return sameFollowing(series.seasons, seasons) ? null : { ...series, seasons };
  });
}

/** Remettre des saisons au suivi de Sonarr et chercher ce qui leur manque — ce que ferait une demande acceptée. */
async function followSeasons({ series: { id }, episodes }: SonarrView, wanted: ReadonlySet<number>, now: number): Promise<void> {
  await editSeries(id, (series) => ({
    ...series,
    monitored: true,
    seasons: wakeOnly(series, episodes, wanted).map((s) => (wanted.has(s.seasonNumber) ? { ...s, monitored: true } : s)),
  }));
  try {
    const absent = episodes.filter((e) => wanted.has(e.seasonNumber) && !e.hasFile);
    // Sonarr ne touche aux épisodes que si la saison change d'état : ceux écartés d'une saison déjà cochée le resteraient.
    if (absent.length > 0) await sonarr.monitorEpisodes(absent.map((e) => e.id));
    for (const n of wanted) {
      const aired = absent.filter((e) => e.seasonNumber === n && Date.parse(e.airDateUtc ?? e.airDate ?? "") <= now);
      // Rien de diffusé : il n'y a rien à chercher, l'épisode arrivera à sa diffusion.
      if (aired.length === 1) await sonarr.triggerEpisodeSearch([aired[0].id]);
      else if (aired.length > 1) await sonarr.triggerSearch(id, n);
    }
  } catch (err) {
    // Suivie sans avoir été cherchée, elle s'afficherait « Recherchée » et ne se redemanderait plus.
    await unfollowSeasons(id, wanted).catch((undo: unknown) => logError("series-request.undo", undo, { seriesId: id, seasons: [...wanted] }));
    throw err;
  }
}

/** Ne plus chercher ces saisons ; rien n'est supprimé. */
export async function unfollowSeasons(seriesId: number, stopped: ReadonlySet<number>): Promise<void> {
  await editSeries(seriesId, (series) => ({
    ...series,
    seasons: (series.seasons ?? []).map((s) => (stopped.has(s.seasonNumber) ? { ...s, monitored: false } : s)),
  }));
}

/** Droits Jellyseerr qui valent approbation d'office d'une série : administrateur, gérer les demandes, approbation auto. */
const APPROVES_SERIES = 2 | 16 | 128 | 512;

interface Requester {
  identity: JellyseerrIdentity;
  admin: boolean;
}

/** Agir sans que Jellyseerr en juge (Sonarr relancé, demande d'un autre renvoyée) : seulement pour qui n'attend aucune approbation. */
async function assertApproves({ identity, admin }: Requester): Promise<void> {
  if (admin) return;
  const user = identity.userId == null ? null : await jellyseerr.getUser(identity.userId);
  if (((user?.permissions ?? 0) & APPROVES_SERIES) === 0) {
    throw new HttpError("Cette saison doit être relancée par l'administrateur", 403, "request_needs_admin");
  }
}

/** Une relance directe ne crée aucune demande, donc Jellyseerr n'y compte rien : un quota épuisé la refuse quand même. */
async function assertQuota({ identity, admin }: Requester, seasons: number): Promise<void> {
  if (admin || identity.userId == null || seasons === 0) return;
  const { tv } = await jellyseerr.getQuota(identity.userId);
  if (tv.limit && (tv.remaining ?? 0) < seasons) throw new HttpError("Series Quota exceeded", 403, "request_quota");
}

export interface SeriesRequestOutcome {
  /** Celles qui sont parties. */
  seasons: number[];
  /** Celles qui n'ont pas pu l'être, alors que d'autres l'ont été. */
  missed: number[];
}

/**
 * Demander des saisons, chacune par son chemin. Ce qui n'est plus demandable (déjà là, demandé entre-temps) est
 * écarté ; s'il ne reste rien, c'est un « déjà demandé ». Un chemin qui échoue n'annule pas les autres : la
 * réponse dit ce qui manque, et la saison reste demandable.
 */
export async function requestSeries(
  tmdbId: number,
  wanted: number[],
  who: Requester & Visibility
): Promise<SeriesRequestOutcome> {
  const { identity } = who;
  const plan = await internalPlan(tmdbId, who, wanted);
  const { match } = plan;
  const targets = match ? [...match.numbers.values()] : wanted;
  const chosen = plan.seasons.filter((s) => targets.includes(s.seasonNumber) && s.route);
  if (chosen.length === 0) throw new HttpError("409 Conflict: aucune de ces saisons n'est à demander", 409, "request_duplicate");

  const create = (seasons: number[]) =>
    jellyseerr
      .createRequest("tv", match?.parent ?? tmdbId, identity.cookie ? undefined : (identity.userId ?? undefined), identity.cookie, seasons)
      .catch((err: unknown) => {
        // Déjà demandé, quota, droits : un refus que l'écran doit pouvoir dire.
        throw withRequestRefusalCode(err);
      });
  /**
   * Une demande échouée se renvoie entière. La sienne, dont on ne veut plus qu'une partie, est refaite pour cette
   * partie. Celle d'un autre ne part que par qui approuve : ses autres saisons partent avec, son auteur les voulait.
   */
  const sendAgain = async (requestId: number, seasons: number[]) => {
    const request = await jellyseerr.getRequest(requestId);
    const mine = identity.userId != null && request.requestedBy?.id === identity.userId;
    if (match && (request.seasons ?? []).some((s) => !seasons.includes(s.seasonNumber))) throw unmatched();
    if (!mine) await assertApproves(who);
    else if ((request.seasons ?? []).some((s) => !seasons.includes(s.seasonNumber))) {
      await jellyseerr.deleteRequest(requestId);
      return create(seasons);
    }
    return jellyseerr.retryRequest(requestId);
  };
  const numbers = (keep: (s: PlannedSeason) => boolean) => chosen.filter(keep).map((s) => s.seasonNumber);
  const all = new Set(chosen.map((s) => s.seasonNumber));
  const view = plan.sonarr;

  const steps: { seasons: number[]; run: () => Promise<unknown> }[] = [];
  // Sonarr d'abord : Jellyseerr lui écrit en arrière-plan, série entière, après avoir répondu. Dans l'autre ordre,
  // la dernière des deux écritures effaçait le suivi posé par l'autre.
  const direct = numbers((s) => s.route?.by === "sonarr");
  if (direct.length > 0 && view) {
    const record = numbers((s) => s.route?.by === "sonarr" && s.route.record);
    steps.push({
      seasons: direct,
      run: async () => {
        await assertApproves(who);
        await assertQuota(who, direct.length - record.length);
        // Créée d'abord : un quota atteint ou un droit manquant refuse avant que Sonarr ne bouge.
        if (record.length > 0) await create(record);
        await followSeasons(view, new Set(direct), Date.now());
      },
    });
  }

  const ordinary = numbers((s) => s.route?.by === "jellyseerr");
  if (ordinary.length > 0) {
    steps.push({
      seasons: ordinary,
      run: async () => {
        // Relue si l'étape d'avant vient de changer la série.
        const fresh = view && steps.length > 1 ? await readSonarrSeries(view.series.id) : view;
        if (fresh) await quietOtherSeasons(fresh, all);
        await create(ordinary);
      },
    });
  }
  const retries = new Map<number, number[]>();
  for (const s of chosen) if (s.route?.by === "retry") retries.set(s.route.requestId, [...(retries.get(s.route.requestId) ?? []), s.seasonNumber]);
  for (const [requestId, seasons] of retries) steps.push({ seasons, run: () => sendAgain(requestId, seasons) });
  const seasons: number[] = [];
  const missed: number[] = [];
  let firstError: unknown = null;
  for (const step of steps) {
    try {
      await step.run();
      seasons.push(...step.seasons);
    } catch (err) {
      firstError ??= err;
      missed.push(...step.seasons);
    }
  }
  invalidateLibrary();
  if (view) invalidateByPrefix(`sonarr:episodes:${view.series.id}`);
  // Rien n'est parti : l'erreur remonte, et la route la journalise.
  if (seasons.length === 0) throw firstError;
  if (firstError) logError("series-request", firstError, { tmdbId, seasons: missed });
  const visible = (numbers: number[]) =>
    numbers.map((n) => match ? original(match, n) : n).sort((a, b) => a - b);
  return { seasons: visible(seasons), missed: visible(missed) };
}
