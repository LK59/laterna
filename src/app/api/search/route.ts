import { NextRequest, NextResponse } from "next/server";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";
import { catalogueMembers } from "@/lib/catalogueMembers";
import { makeEntry, searchLibraryIndex } from "@/lib/searchLibraryIndex";
import { createTmdbClient, tmdb, TMDB_IMAGE_BASE, type TmdbMovie, type TmdbTv, type TmdbMultiResult } from "@/lib/clients/tmdb";
import { cachedMovies, cachedSeries, withCache, withPersistentCache, TTL } from "@/lib/server-cache";
import { SESSION_COOKIE } from "@/lib/auth"
import { verifySessionFull } from "@/lib/session";
import { residualTitle } from "@/lib/cinemaSearch";
import { isDirection } from "@/lib/filmographyOrder";
import { mapInBatches } from "@/lib/inBatches";
import { upstreamErrorResponse } from "@/lib/api-helpers";
import { createRateLimiter } from "@/lib/rateLimiter";
import { LOCALE_COOKIE, getTmdbLocale, type Locale } from "@/lib/i18n";
import {
  normalize,
  correctPersonName,
  bestTitleMatchScore,
  titleHoldsQuery,
  GENRE_ALIASES,
  parseNaturalQuery,
  parseNaturalQueryEN,
  parseNaturalQueryES,
  parseNaturalQueryDE,
  type NaturalQuery,
} from "@/lib/search-natural-query";

export const dynamic = "force-dynamic";

export interface UnifiedSearchResult {
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  type: "movie" | "series";
  overview: string;
  rating: number;
  // Local library status
  radarrId: number | null;
  sonarrId: number | null;
  inLibrary: boolean;
  /**
   * Dans la bibliothèque *et* regardable : un film avec son fichier, une série avec au moins un
   * épisode — la règle de `playableLibrary`. Un titre que Radarr suit sans l'avoir encore (un film
   * en salle) est `inLibrary` sans l'être : le cinéma ouvrait sa fiche de bibliothèque, qui ne le
   * trouvait pas dans le catalogue et se refermait aussitôt (L'Odyssée, 24/09/2026). La gestion,
   * elle, continue de le traiter comme un titre suivi.
   */
  available: boolean;
  // Provenance badges
  sources: Array<"radarr" | "sonarr" | "tmdb">;
}

export interface PersonResult {
  id: number;
  name: string;
  profilePath: string | null;
  department: string;
  knownFor: string[];
  libraryCount: number;
  libraryTitles: string[];
}

export interface SearchResponse {
  library: UnifiedSearchResult[];
  tmdb: UnifiedSearchResult[];
  persons: PersonResult[];
  debug?: SearchDebug;
}

export interface SearchDebug {
  query: string;
  normalizedQuery: string;
  type: "movie" | "series" | "all";
  natural: NaturalQuery & { movieGenreId: number | null; tvGenreId: number | null; castIds: number[]; directorIds: number[] };
  personQuery: string;
  results: Record<string, string[]>;
}

/**
 * Bornes de ce qu'une recherche peut coûter en appels TMDB (26/09/2026).
 *
 * Chaque nom de personne reconnu dans une requête en langage naturel (« films avec A et B… »)
 * coûtait une à deux recherches TMDB, sans limite de nombre : une seule adresse listant des
 * centaines de noms partait en autant d'appels, et la clé TMDB est partagée par toute la maison.
 * Personne ne croise plus de quatre personnes dans une requête ; au-delà, les noms suivants sont
 * ignorés plutôt que la requête refusée. Et une requête plus longue qu'une phrase est coupée.
 */
export const MAX_PERSON_NAMES = 4;
export const MAX_QUERY_LENGTH = 200;
/** Les fiches TMDB vérifiées ensemble (générique, genre) : la clé est partagée par toute la maison. */
const CREDITS_BATCH = 8;

async function resolvePersonIds(names: string[]): Promise<number[]> {
  const found = await Promise.all(
    names.slice(0, MAX_PERSON_NAMES).map(async (name) => {
      const corrected = correctPersonName(name);
      const primary = await tmdb.searchPerson(corrected).catch(() => ({ results: [] }));
      if (primary.results[0]?.id) return primary.results[0].id;
      if (corrected !== name) {
        const fallback = await tmdb.searchPerson(name).catch(() => ({ results: [] }));
        return fallback.results[0]?.id ?? null;
      }
      return null;
    })
  );
  return found.filter((id): id is number => Boolean(id));
}

function resolveGenreIds(name: string | null, movieGenres: { id: number; name: string }[], tvGenres: { id: number; name: string }[]) {
  if (!name) return null;
  const aliases = GENRE_ALIASES[name] ?? [name];
  const normalizedAliases = aliases.map(normalize);
  const findId = (genres: { id: number; name: string }[]) =>
    genres.find((g) => {
      const normalized = normalize(g.name);
      return normalizedAliases.some((a) => normalized.includes(a) || a.includes(normalized));
    })?.id ?? null;
  return { movie: findId(movieGenres), tv: findId(tvGenres) };
}

function makePersonCreditEntry(
  item: { id: number; title?: string; name?: string; poster_path?: string | null; release_date?: string; first_air_date?: string; vote_average?: number },
  mediaType: "movie" | "series",
  radarrByTmdb: Map<number, number>,
  sonarrByTmdb: Map<number, number>,
  playable?: Set<string>,
): UnifiedSearchResult {
  return makeEntry({ ...item, overview: "" }, mediaType, radarrByTmdb, sonarrByTmdb, "tmdb", playable);
}

function debugKey(entry: Pick<UnifiedSearchResult, "type" | "tmdbId">) {
  return `${entry.type}:${entry.tmdbId}`;
}

function hasAll(ids: Set<number>, required: number[]) {
  return required.every((id) => ids.has(id));
}

async function matchesNaturalPeople(mediaType: "movie" | "series", tmdbId: number, castIds: number[], directorIds: number[]) {
  if (castIds.length === 0 && directorIds.length === 0) return true;

  // The fallback lives outside the cache call: a transient TMDB failure must not get cached as
  // "this title doesn't match the cast/director filter" for 7 days — better to just retry next
  // time. Persisted to disk too, so it survives a redeploy (see findSharedSeriesByCast above).
  const details = await withPersistentCache<TmdbMovie | TmdbTv>(
    `search:credits-check:${mediaType}:${tmdbId}`,
    7 * 24 * 3600_000,
    () => (mediaType === "movie" ? tmdb.getMovie(tmdbId) : tmdb.getTv(tmdbId))
  ).catch(() => null);
  if (!details) return false;

  const credits = details.credits;
  const cast = new Set((credits?.cast ?? []).map((p) => p.id));
  if (!hasAll(cast, castIds)) return false;

  const crewDirectors = new Set((credits?.crew ?? []).filter((p) => p.job === "Director").map((p) => p.id));
  const creators = new Set("created_by" in details ? (details.created_by ?? []).map((p) => p.id) : []);
  const directorsAndCreators = new Set([...crewDirectors, ...creators]);
  return hasAll(directorsAndCreators, directorIds);
}

/**
 * La filmographie d'une personne, réduite à ce que la recherche lit (08/10/2026).
 *
 * La réponse `combined_credits` entière était gardée — 4 021 entrées, 41 Mo sur disque, 640 Ko pour
 * la plus grosse —, relue et analysée de façon synchrone, puis tenue en mémoire. Seuls l'identifiant,
 * la sorte, le titre et la popularité de chaque rôle servent. Nouvelle clé `v2` : les anciennes
 * entrées ne sont plus lues, et le ménage du cache les efface.
 *
 * `v3` (24/12/2026) : ce que la personne a **réalisé**, à part — la carte d'un réalisateur ne comptait
 * que ses apparitions à l'écran. À part, parce que `findSharedSeriesByCast` croise des distributions.
 */
interface PersonCreditLite { id: number; media_type: string; title?: string; name?: string; popularity: number }
interface PersonCreditsLite {
  cast: PersonCreditLite[];
  directed: PersonCreditLite[];
}
function liteCredit(c: { id: number; media_type: string; title?: string; name?: string; popularity?: number }): PersonCreditLite {
  return { id: c.id, media_type: c.media_type, ...(c.title ? { title: c.title } : {}), ...(c.name ? { name: c.name } : {}), popularity: c.popularity ?? 0 };
}
function personCredits(id: number): Promise<PersonCreditsLite> {
  return withPersistentCache<PersonCreditsLite>(`search:person-credits:v3:${id}`, 7 * 24 * 3600_000, async () => {
    const full = await tmdb.getPersonCredits(id);
    return {
      cast: (full.cast ?? []).map(liteCredit),
      directed: (full.crew ?? []).filter((c) => isDirection(c.job)).map(liteCredit),
    };
  });
}

async function findSharedSeriesByCast(castIds: number[]) {
  if (castIds.length === 0) return [];

  // The fallback lives outside the cache call: a transient TMDB failure must not get cached as
  // "this person has no credits" for 7 days — better to just retry next time. Persisted to disk
  // too, so it survives a redeploy instead of refetching every actor again from scratch.
  const creditLists = await Promise.all(
    castIds.map((id) =>
      personCredits(id).catch((): PersonCreditsLite => ({ cast: [], directed: [] }))
    )
  );

  const [first, ...rest] = creditLists;
  const candidates = new Map(
    first.cast
      .filter((c) => c.media_type === "tv")
      .map((c) => [c.id, c])
  );

  for (const credits of rest) {
    const ids = new Set(credits.cast.filter((c) => c.media_type === "tv").map((c) => c.id));
    for (const id of [...candidates.keys()]) {
      if (!ids.has(id)) candidates.delete(id);
    }
  }

  return [...candidates.values()].sort((a, b) => b.popularity - a.popularity);
}

const searchAllowed = createRateLimiter(120, 60_000);

/**
 * Ce que la recherche accorde à Jellyfin (§92). Ses listes sont en mémoire en temps normal (deux
 * minutes) et répondent en quelques millisecondes ; seul un hôte figé dépassait — huit secondes de
 * recherche au lieu de 0,3 le 14/10/2026.
 */
const SEARCH_JELLYFIN_WAIT_MS = 1500;

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, MAX_QUERY_LENGTH).trim();
  const type = req.nextUrl.searchParams.get("type") as "movie" | "series" | "all" | null ?? "all";
  const wantsDebug = req.nextUrl.searchParams.get("debug") === "1";
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  const includeDebug = wantsDebug && session?.role === "admin";
  // Une borne par compte (08/10/2026) : chaque texte distinct coûte trois appels TMDB et une entrée
  // de cache. Large pour qui tape — la saisie est déjà espacée côté écran —, elle arrête une boucle.
  if (q.length >= 2 && !searchAllowed(session?.jfId ?? session?.u ?? "anonyme")) {
    return NextResponse.json({ library: [], tmdb: [], persons: [], error: "Trop de recherches, réessayez dans une minute." }, { status: 429 });
  }
  const rawLang = req.cookies.get(LOCALE_COOKIE)?.value ?? "";
  const locale: Locale = (rawLang === "en" || rawLang === "es" || rawLang === "de") ? rawLang : "fr";
  // The module-level `tmdb` singleton is fixed to fr-FR; build a client that
  // actually matches the site's locale, plus an English one for title fallback
  // ("the hunt" typed in English should still find "La Chasse").
  const tmdbLocale = getTmdbLocale(locale);
  const tmdbPrimary = tmdbLocale === "fr-FR" ? tmdb : createTmdbClient(tmdbLocale);
  const tmdbEn = tmdbLocale === "en-US" ? tmdbPrimary : createTmdbClient("en-US");

  if (q.length < 2) return NextResponse.json({ library: [], tmdb: [], persons: [] } satisfies SearchResponse);
  if (!tmdbPrimary.isEnabled()) return NextResponse.json({ library: [], tmdb: [], persons: [] } satisfies SearchResponse);

  // v11 : la réponse gardée n'est plus filtrée par compte (voir `CachedSearch`) — une entrée v10
  // l'était déjà, pour le premier compte venu. v12 (15/10/2026) : la décennie est comprise
  // (DECISIONS.md §99) — une entrée v11 pour « horreur des années 80 » gardait les films de 2026.
  const cacheKey = `search:v12:${includeDebug ? "debug" : "normal"}:${locale}:${type}:${q}`;

  const search = async (): Promise<CachedSearch> => {
    const searchMovie = type === "all" || type === "movie";
    const searchSeries = type === "all" || type === "series";
    const natural = locale === "en" ? parseNaturalQueryEN(q, type)
                 : locale === "es" ? parseNaturalQueryES(q, type)
                 : locale === "de" ? parseNaturalQueryDE(q, type)
                 : parseNaturalQuery(q, type);
    const allowMovieResults = searchMovie && natural.mediaType !== "series";
    const allowSeriesResults = searchSeries && natural.mediaType !== "movie";

    const personQuery = correctPersonName(q);
    const titleSearches = tmdbEn === tmdbPrimary ? 1 : 2;
    const titleFailures: unknown[] = [];
    const titleSearchFailed = (err: unknown): { results: TmdbMultiResult[] } => {
      titleFailures.push(err);
      return { results: [] };
    };

    const [movies, series, members, multiResults, multiResultsEn, personResults] = await Promise.all([
      cachedMovies().catch(() => []),
      cachedSeries().catch(() => []),
      // Sans attendre plus d'une seconde et demie un Jellyfin qui ne répond pas (§92).
      catalogueMembers({ jellyfinWaitMs: SEARCH_JELLYFIN_WAIT_MS }),
      tmdbPrimary.searchMulti(q).catch(titleSearchFailed),
      tmdbEn === tmdbPrimary ? Promise.resolve({ results: [] }) : tmdbEn.searchMulti(q).catch(titleSearchFailed),
      tmdbPrimary.searchPerson(personQuery).catch(() => ({ results: [] })),
    ]);

    const { radarrByTmdb, sonarrByTmdb, playable } = searchLibraryIndex(movies, series, members);

    const library: UnifiedSearchResult[] = [];
    const tmdbNotInLib: UnifiedSearchResult[] = [];
    const seenResults = new Set<string>();
    const resultDebug: Record<string, string[]> = {};

    const addDebug = (entry: UnifiedSearchResult, reason: string) => {
      if (!includeDebug) return;
      const key = debugKey(entry);
      resultDebug[key] = [...(resultDebug[key] ?? []), reason];
    };

    function addResult(entry: UnifiedSearchResult, reason: string) {
      const key = `${entry.type}:${entry.tmdbId}`;
      if (seenResults.has(key)) {
        addDebug(entry, reason);
        return;
      }
      seenResults.add(key);
      addDebug(entry, reason);
      if (entry.inLibrary) library.push(entry);
      else tmdbNotInLib.push(entry);
    }

    let castIds: number[] = [];
    let directorIds: number[] = [];
    let genreIds: { movie: number | null; tv: number | null } | null = null;

    // Merge the site-locale and English searchMulti results so a query typed
    // in either language can match (e.g. "the hunt" ~ "La Chasse"), then rank
    // by best title match across locales/original title, TMDb popularity as tiebreak.
    const enResultKey = (item: TmdbMultiResult) => `${item.media_type}:${item.id}`;
    const enTitleByKey = new Map(
      multiResultsEn.results.map((item) => [enResultKey(item), item.title ?? item.name])
    );
    const mergedMulti = new Map<string, TmdbMultiResult>();
    for (const item of [...multiResults.results, ...multiResultsEn.results]) {
      if (item.media_type === "person") continue;
      const key = enResultKey(item);
      if (!mergedMulti.has(key)) mergedMulti.set(key, item);
    }

    const rankedMulti = [...mergedMulti.values()]
      .map((item) => {
        const titles = [item.title ?? item.name, item.original_title ?? item.original_name, enTitleByKey.get(enResultKey(item))];
        return { item, titles, score: bestTitleMatchScore(titles, q) };
      })
      .sort((a, b) => b.score - a.score || (b.item.popularity ?? 0) - (a.item.popularity ?? 0))
      .slice(0, 30);

    function addTitleMatch({ item, titles, score }: (typeof rankedMulti)[number]) {
      const isMovie = item.media_type === "movie";
      if (!(isMovie ? searchMovie : searchSeries)) return;
      // « The Truman Show » se lit « une série » : le mot de type n'écarte pas un titre qui porte
      // toute la requête, sinon ce film ne pouvait plus être trouvé ni demandé (24/12/2026).
      if (!(isMovie ? allowMovieResults : allowSeriesResults) && !titleHoldsQuery(titles, q)) return;

      const entry = makeEntry(item, isMovie ? "movie" : "series", radarrByTmdb, sonarrByTmdb, "tmdb", playable);
      if (score < 55) {
        addDebug(entry, `tmdb: rejected searchMulti title score ${score}`);
        return;
      }
      addResult(entry, `tmdb: searchMulti fallback; title score ${score}`);
    }

    // Les titres qui commencent par la requête passent avant les découvertes du genre : « La Guerre
    // des étoiles » arrivait après une page de films de guerre populaires (24/12/2026). Sauf quand la
    // requête n'est qu'un genre ou un type (« horreur ») : c'est alors bien le genre qu'on demande.
    if (natural.enabled && residualTitle(q, natural.genreName, null, natural.decade !== null)) {
      for (const match of rankedMulti) if (match.score >= 90) addTitleMatch(match);
    }

    if (natural.enabled) {
      const [resolvedCastIds, resolvedDirectorIds, movieGenres, tvGenres] = await Promise.all([
        resolvePersonIds(natural.castNames),
        resolvePersonIds(natural.directorNames),
        tmdbPrimary.movieGenres().catch(() => ({ genres: [] })),
        tmdbPrimary.tvGenres().catch(() => ({ genres: [] })),
      ]);
      castIds = resolvedCastIds;
      directorIds = resolvedDirectorIds;
      genreIds = resolveGenreIds(natural.genreName, movieGenres.genres, tvGenres.genres);
      const discoverCalls: Promise<{ results: any[] }>[] = [];
      const missingCast = natural.castNames.length > 0 && castIds.length === 0;
      const missingDirector = natural.directorNames.length > 0 && directorIds.length === 0;
      // Un genre demandé que TMDB n'a pas pour ce type — ni horreur, ni thriller, ni romance chez les
      // séries — ne se découvre pas : sans son identifiant, la requête partait sans filtre et ramenait
      // les séries populaires de tous les genres (24/12/2026).
      const noMovieGenre = natural.genreName !== null && !genreIds?.movie;
      const noTvGenre = natural.genreName !== null && !genreIds?.tv;

      if (!missingCast && !missingDirector && !noMovieGenre && allowMovieResults) {
        discoverCalls.push(tmdbPrimary.discover({
          mediaType: "movie",
          genreId: genreIds?.movie ?? undefined,
          castIds,
          crewIds: directorIds,
          decade: natural.decade ?? undefined,
        }));
      }
      if (!missingCast && !missingDirector && !noTvGenre && allowSeriesResults) {
        discoverCalls.push(tmdbPrimary.discover({
          mediaType: "tv",
          genreId: genreIds?.tv ?? undefined,
          castIds,
          crewIds: directorIds,
          decade: natural.decade ?? undefined,
        }));
      }

      const discovered = await Promise.allSettled(discoverCalls);
      for (const batch of discovered) {
        if (batch.status !== "fulfilled") continue;
        const items = batch.value.results.slice(0, 30).map((item) => ({ item, mediaType: "title" in item ? ("movie" as const) : ("series" as const) }));
        // Les génériques à vérifier par lots de huit, et non l'un après l'autre : une vingtaine
        // d'appels successifs à la première recherche d'un acteur (24/12/2026). L'ordre reste celui de TMDB.
        const personMatches = await mapInBatches(items, CREDITS_BATCH, ({ item, mediaType }) => matchesNaturalPeople(mediaType, item.id, castIds, directorIds));
        for (const [index, { item, mediaType }] of items.entries()) {
          const personMatch = personMatches[index];
          const entry = makeEntry(item, mediaType, radarrByTmdb, sonarrByTmdb, "tmdb", playable);
          if (!personMatch) {
            addDebug(
              entry,
              `natural: rejected by credits check; required cast=${castIds.join(",") || "none"}; director=${directorIds.join(",") || "none"}`
            );
            continue;
          }
          addResult(
            entry,
            `natural: discover ${mediaType}; credits verified; genre=${natural.genreName ?? "none"}; decade=${natural.decade ?? "none"}; cast=${natural.castNames.join(",") || "none"} -> ${castIds.join(",") || "none"}; director=${natural.directorNames.join(",") || "none"} -> ${directorIds.join(",") || "none"}`
          );
        }
      }

      if (!missingCast && castIds.length > 0 && directorIds.length === 0 && !noTvGenre && allowSeriesResults) {
        const sharedSeries = (await findSharedSeriesByCast(castIds)).slice(0, 30);
        const genreMatches = await mapInBatches(sharedSeries, CREDITS_BATCH, async (item) => {
          if (!genreIds?.tv) return true;
          // Same rule as matchesNaturalPeople above: don't let a transient TMDB failure get
          // cached as "wrong genre" for 7 days.
          const details = await withPersistentCache<TmdbTv>(
            `search:genre-check:series:${item.id}`,
            7 * 24 * 3600_000,
            () => tmdb.getTv(item.id)
          ).catch(() => null);
          return details?.genres?.some((g) => g.id === genreIds?.tv) ?? false;
        });
        for (const [index, item] of sharedSeries.entries()) {
          if (!genreMatches[index]) continue;
          const entry = makePersonCreditEntry(item, "series", radarrByTmdb, sonarrByTmdb, playable);
          addResult(
            entry,
            `natural: person credits intersection series; genre=${natural.genreName ?? "none"}; cast=${natural.castNames.join(",") || "none"} -> ${castIds.join(",") || "none"}`
          );
        }
      }
    }

    for (const match of rankedMulti) addTitleMatch(match);

    /**
     * Les personnes — et d'abord celles qui veulent dire quelque chose ici.
     *
     * TMDB rend les homonymes dans son propre ordre de popularité mondiale, ce qui donnait, pour
     * « Hann », cinq inconnus sans photo poussant vers le bas le seul film qu'on possédait
     * vraiment. Or il n'y a qu'une question qui vaille sur cet écran : *est-ce que je peux
     * regarder quelque chose de cette personne ce soir ?*
     *
     * Deux corrections, et elles vont ensemble.
     *
     * 1. **Le décompte était faux.** Il ne regardait que les cinq titres « connus pour » de TMDB,
     *    donc un acteur présent dans douze films d'ici n'en affichait jamais plus de trois. On lit
     *    maintenant sa filmographie complète, croisée avec Radarr et Sonarr — c'est le nombre que
     *    la carte annonce, et il est vrai.
     * 2. **Le classement suit ce décompte**, et qui n'a ni titre ici ni même un visage ne figure
     *    plus du tout : un nom seul, sur un écran de recherche, n'est pas un résultat.
     *
     * Le coût est borné : cinq filmographies au plus, en parallèle, et gardées sur disque une
     * semaine — le même cache persistant que la recherche par casting utilise déjà, donc un foyer
     * qui cherche toujours les mêmes acteurs cesse très vite d'appeler TMDB. L'échec reste hors du
     * cache : une panne passagère ne doit pas se figer en « cette personne n'a rien ici ».
     */
    const candidates = personResults.results.slice(0, 8);
    // Deux ou trois lettres (« Me », « Bat ») ne valent pas huit filmographies : sous quatre
    // lettres, seules les trois premières personnes sont enrichies (08/10/2026) — les autres
    // gardent le décompte de repli ci-dessous.
    const enriched = q.length >= 4 ? candidates.length : 3;
    const credits = await Promise.all(
      candidates.map((p, i) => (i < enriched ? personCredits(p.id).catch(() => null) : Promise.resolve(null)))
    );

    const scored = candidates.map((p, i) => {
      const knownForItems = p.known_for?.slice(0, 5) ?? [];
      const owned = [...(credits[i]?.cast ?? []), ...(credits[i]?.directed ?? [])].filter((c) =>
        c.media_type === "tv" ? sonarrByTmdb.has(c.id) : radarrByTmdb.has(c.id)
      );
      // Le repli quand TMDB n'a pas répondu : l'ancien décompte, sous-évalué mais jamais faux
      // dans l'autre sens — mieux vaut annoncer moins que d'effacer une personne qu'on possède.
      const fallback = knownForItems.filter((k) => radarrByTmdb.has(k.id) || sonarrByTmdb.has(k.id));
      const libraryItems: { id: number; media_type?: string; title?: string; name?: string }[] = credits[i] ? owned : fallback;
      // Chaque titre garde sa clé TMDB (`movie:603`) : le décompte se fait après le cache, sur ce
      // que le compte qui demande a le droit de voir (`personsFor`).
      const library = [
        ...new Map(
          libraryItems.map((k) => {
            // Un « connu pour » sans sorte déclarée : celle sous laquelle on le possède.
            const isSeries = k.media_type ? k.media_type === "tv" : !radarrByTmdb.has(k.id);
            const key = `${isSeries ? "series" : "movie"}:${k.id}`;
            return [k.id, { key, title: k.title ?? k.name ?? "" }] as const;
          })
        ).values(),
      ].filter((entry) => entry.title);
      return {
        id: p.id,
        name: p.name,
        profilePath: p.profile_path ? `${TMDB_IMAGE_BASE}/w185${p.profile_path}` : null,
        department: p.known_for_department ?? "",
        knownFor: knownForItems.map((k: { title?: string; name?: string }) => k.title ?? k.name ?? "").filter(Boolean),
        library,
        rank: i,
      } satisfies CachedPerson;
    });

    // TMDB injoignable et rien à montrer : un échec, jamais « aucun résultat » (DECISIONS.md §7
    // cinquies, 24/12/2026). Levé dans le cache : il n'est pas gardé, la prochaine frappe redemande.
    if (titleFailures.length === titleSearches && !library.length && !tmdbNotInLib.length && !personsFor(scored, new Set()).length) {
      throw titleFailures[0];
    }

    const debug = includeDebug
      ? {
          query: q,
          normalizedQuery: normalize(q),
          type,
          natural: {
            ...natural,
            movieGenreId: genreIds?.movie ?? null,
            tvGenreId: genreIds?.tv ?? null,
            castIds,
            directorIds,
          },
          personQuery,
          results: resultDebug,
        }
      : undefined;

    return { library, tmdb: tmdbNotInLib, persons: scored, debug };
  };
  let cached: CachedSearch;
  try {
    cached = await withCache<CachedSearch>(cacheKey, TTL.MEDIUM, search);
  } catch (err) {
    return upstreamErrorResponse(err, "search", { status: 502 });
  }

  // Ce que les tags bloqués du compte lui cachent n'apparaît pas non plus ici (DECISIONS.md §54) —
  // et le filtre passe **après** le cache. Il était appliqué dedans, sous une clé sans compte : le
  // premier compte à chercher « Dieudonné » décidait pour tous pendant trente secondes, si bien
  // qu'un compte à qui le tag est bloqué recevait les titres d'un compte qui les voit (et l'inverse).
  // Même ordre que les rangées « similaires » : la réponse commune d'abord, le compte ensuite.
  const hidden = await hiddenTmdbKeysFor(session?.jfId);
  const visible = (entry: UnifiedSearchResult) => !hidden.has(`${entry.type}:${entry.tmdbId}`);
  const result: SearchResponse = {
    library: cached.library.filter(visible),
    tmdb: cached.tmdb.filter(visible),
    persons: personsFor(cached.persons, hidden),
    ...(cached.debug ? { debug: cached.debug } : {}),
  };
  return NextResponse.json(result);
}

/** Une personne telle que le cache commun la garde : ses titres d'ici nommés par leur clé TMDB. */
interface CachedPerson {
  id: number;
  name: string;
  profilePath: string | null;
  department: string;
  knownFor: string[];
  library: { key: string; title: string }[];
  /** Le rang TMDB, pour départager deux décomptes égaux. */
  rank: number;
}

/** La réponse commune à tous les comptes — rien n'y est encore retiré pour personne. */
interface CachedSearch {
  library: UnifiedSearchResult[];
  tmdb: UnifiedSearchResult[];
  persons: CachedPerson[];
  debug?: SearchDebug;
}

/**
 * Les personnes pour un compte : décompte et titres cités sans ce qui lui est caché.
 *
 * « Une personne reste trouvable ; ses titres cachés, non » (§54) — or la carte annonçait « 2 titres
 * ici » et nommait le titre caché (`libraryTitles`), puisque le décompte se faisait sur toute la
 * bibliothèque. Le tri et la coupe à cinq suivent ce décompte, donc ils se font ici aussi.
 */
function personsFor(persons: CachedPerson[], hidden: Set<string>): PersonResult[] {
  return persons
    .map((p) => {
      const titles = p.library.filter((entry) => !hidden.has(entry.key)).map((entry) => entry.title);
      const person: PersonResult = {
        id: p.id,
        name: p.name,
        profilePath: p.profilePath,
        department: p.department,
        knownFor: p.knownFor,
        libraryCount: titles.length,
        libraryTitles: titles.slice(0, 3),
      };
      return { person, rank: p.rank };
    })
    .filter(({ person }) => person.libraryCount > 0 || person.profilePath !== null)
    .sort((a, b) => (b.person.libraryCount - a.person.libraryCount) || (a.rank - b.rank))
    .slice(0, 5)
    .map(({ person }) => person);
}
