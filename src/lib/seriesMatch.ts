import { jellyseerr } from "@/lib/clients/jellyseerr";
import { sonarr, type SonarrSeries } from "@/lib/clients/sonarr";
import { tmdb } from "@/lib/clients/tmdb";
import { serviceConfigured } from "@/lib/serviceConfigured";
import { cachedSeries, withCache } from "@/lib/server-cache";
import { HttpError } from "@/lib/http";

type Media = Awaited<ReturnType<typeof jellyseerr.getTvMedia>>;
export interface SeriesMatch {
  parent: number;
  numbers: Map<number, number>;
}

export function unmatched() {
  return new HttpError("Aucune correspondance certaine pour cette saison", 422, "request_series_unmatched");
}

const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

type Episode = { tvdbId?: number; seasonNumber: number; episodeNumber: number };

// Identité, ordre et nombre exacts : Sonarr chercherait la saison entière.
function correspondance(items: Episode[], ids: Map<number, number[]>) {
  const numbers = new Map<number, number>();
  for (const [n, episodes] of ids) {
    const first = items.filter((e) => e.tvdbId === episodes[0] && e.episodeNumber === 1 && positive(e.seasonNumber));
    if (first.length !== 1) return null;
    const target = first[0].seasonNumber;
    const season = items.filter((e) => e.seasonNumber === target).sort((a, b) => a.episodeNumber - b.episodeNumber);
    if (season.length !== episodes.length || season.some((e, i) => e.episodeNumber !== i + 1 || e.tvdbId !== episodes[i])) return null;
    numbers.set(n, target);
  }
  if (new Set(numbers.values()).size !== numbers.size) return null;
  return numbers;
}

// La recherche par nom passe par Skyhook, même si Sonarr connaît déjà la série.
// Vérifier d'abord les épisodes locaux, sans balayer une grande bibliothèque.
// Le nombre d'épisodes réduit le travail, il ne prouve jamais l'identité.
async function local(id: number, ids: Map<number, number[]>) {
  const possibles = (await cachedSeries()).filter((s) =>
    positive(s.tvdbId) && positive(s.tmdbId) && s.tmdbId !== id &&
    [...ids.values()].every((episodes) => s.seasons?.some((season) =>
      season.seasonNumber > 0 && season.statistics?.totalEpisodeCount === episodes.length)));
  if (possibles.length > 12) return null;
  const matches = [];
  for (const series of possibles) {
    const numbers = correspondance(await sonarr.getEpisodes(series.id), ids);
    if (numbers && series.tmdbId) matches.push({ parent: series.tmdbId, tvdbId: series.tvdbId, numbers });
  }
  if (matches.length > 1) throw unmatched();
  return matches[0] ?? null;
}

async function resolve(id: number, media: Media, seasons: NonNullable<Media["seasons"]>) {
  const ids = new Map<number, number[]>();
  for (const { seasonNumber, episodeCount } of seasons) {
    if (!positive(episodeCount) || episodeCount > 500) throw unmatched();
    const episodes: number[] = [];
    for (let first = 1; first <= episodeCount; first += 5) {
      const batch = await Promise.all(Array.from({ length: Math.min(5, episodeCount - first + 1) },
        (_, i) => tmdb.getEpisodeIds(id, seasonNumber, first + i)));
      for (const { tvdb_id } of batch) {
        if (!positive(tvdb_id)) throw unmatched();
        episodes.push(tvdb_id);
      }
    }
    if (new Set(episodes).size !== episodes.length) throw unmatched();
    ids.set(seasonNumber, episodes);
  }
  const known = await local(id, ids);
  if (known) return known;

  const terms = new Set<string>();
  for (const name of [media.originalName, media.name]) {
    if (!name?.trim()) continue;
    terms.add(name.trim());
    const short = name.split(/[:,：–—]|\s-\s/)[0].trim();
    if (short.length >= 3) terms.add(short);
  }
  const candidates = new Map<number, number>();
  for (const term of terms) {
    const results: SonarrSeries[] = await sonarr.lookupSeries(term);
    for (const r of results.slice(0, 3)) {
      if (positive(r.tvdbId) && positive(r.tmdbId) && r.tmdbId !== id) candidates.set(r.tvdbId, r.tmdbId);
    }
  }
  if (!candidates.size) throw unmatched();
  const matches = await Promise.all([...candidates].map(async ([tvdbId, parent]) => {
    const show = await sonarr.lookupEpisodes(tvdbId);
    if (show.tvdbId !== tvdbId || show.tmdbId !== parent) return null;
    const numbers = correspondance(show.episodes, ids);
    if (!numbers) return null;
    return { parent, tvdbId, numbers };
  }));
  const found = matches.filter((m) => m !== null);
  if (found.length !== 1) throw unmatched();
  return found[0];
}

export async function matchSeries(id: number, media: Media, wanted?: number[]) {
  if (!serviceConfigured("sonarr") || !serviceConfigured("tmdb")) throw unmatched();
  const seasons = (media.seasons ?? []).filter((s) => positive(s.seasonNumber) && (!wanted || wanted.includes(s.seasonNumber)));
  if (!seasons.length) throw unmatched();
  const key = seasons.map((s) => `${s.seasonNumber}x${s.episodeCount}`).join(",");
  const match = await withCache(`series-match:${id}:${key}`, 3600_000, () => resolve(id, media, seasons), { noFallback: true });
  const parent = await jellyseerr.getTvMedia(match.parent);
  if (parent.externalIds?.tvdbId !== match.tvdbId || (parent.mediaInfo?.tvdbId && parent.mediaInfo.tvdbId !== match.tvdbId)) throw unmatched();
  return { match, parent };
}
