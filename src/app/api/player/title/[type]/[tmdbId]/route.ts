import { seriesMediaStatus } from "@/lib/seriesRequest";
import { NextRequest, NextResponse } from "next/server";
import { errorBody, renameNotFound } from "@/lib/apiErrorCodes";
import { createTmdbClient, TMDB_IMAGE_BASE } from "@/lib/clients/tmdb";
import { jellyseerr } from "@/lib/clients/jellyseerr";
import { playableLibrary, playableId } from "@/lib/playerLibrary";
import { getTmdbLocale, LOCALE_COOKIE, localeOf } from "@/lib/i18n";
import { getTitleArt, logoForScreen, namesWithDetail, type TitleArt } from "@/lib/title-art";
import { getTitleNames } from "@/lib/titleNames";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { watchlistDb, type WatchlistStatus } from "@/lib/db";
import { withErrorHandling } from "@/lib/api-helpers";
import { requestableAgain, resolveRequestState, isReleased, type PlayerRequestState } from "@/lib/playerRequestState";
import { config } from "@/lib/config";
import { titleDownloadProgress } from "@/lib/downloadProgress";
import { tvEpisodeRuntime } from "@/lib/tvRuntime";
import { isWatchedLocally } from "@/lib/watched";
import { canonicalGenres } from "@/lib/genres";
import { hiddenTmdbKeysFor } from "@/lib/blockedTags";
import { getImdbRating, imdbRatingsAvailable } from "@/lib/imdb-rating";
import { playerTitleReadAllowed, readLimitKey } from "@/lib/readLimits";

export const dynamic = "force-dynamic";

export interface PlayerTitleCast {
  id: number;
  name: string;
  character: string;
  profilePath: string | null;
}

export interface PlayerTitlePayload {
  tmdbId: number;
  type: "movie" | "series";
  title: string;
  year: number | null;
  releaseDate: string | null;
  overview: string;
  tagline: string | null;
  poster: string | null;
  backdrop: string | null;
  genres: string[];
  runtime: number | null;
  /** La note de TMDB : gardée avec un titre qu'on range, et montrée là où `imdbRating` n'existe pas. */
  rating: number;
  /** La note IMDb, `null` quand il n'y en a pas ; absente du corps quand le serveur n'a pas de quoi la demander (OMDb). */
  imdbRating?: string | null;
  /** La note IMDb se cherche encore (un titre jamais ouvert) : la fiche la redemande, comme le logo. */
  ratingPending: boolean;
  cast: PlayerTitleCast[];
  /** L'identifiant de la fiche cinéma quand le titre est déjà là — sinon `null`. */
  libraryId: number | null;
  requestState: PlayerRequestState | null;
  watchlistStatus: WatchlistStatus | null;
  /**
   * La part déjà téléchargée (0 à 1) d'un titre demandé qui arrive, `null` sinon. Seulement pour
   * un titre absent de la bibliothèque — voir `titleDownloadProgress`.
   */
  downloading: number | null;
  /**
   * Vu par ce compte (DECISIONS.md §51) : la copie locale, qui tient aussi les titres absents de
   * Jellyfin. Le bouton « Vu » de la fiche de découverte la lit et l'écrit.
   */
  watched: boolean;
  /** Le chemin TMDB de l'affiche, gardé avec un titre marqué vu (sa seule image s'il n'est pas chez nous). */
  posterPath: string | null;
  /**
   * Le logo du titre dans la langue de qui regarde (`logoForLocale`, DECISIONS.md §58), `null` sans
   * logo. Ajouté le 14/10/2026 : la fiche découverte du bureau se dessine désormais comme celle
   * d'un film de la bibliothèque, logo en tête de colonne, et n'avait que le titre écrit.
   */
  logo: string | null;
  /**
   * Le logo se choisit encore (un titre jamais vu, `TITLE_ART_WAIT_MS` dépassé) : la fiche redemande
   * la réponse un peu plus tard pour le recevoir, sans l'avoir attendu (06/11/2026, huitième film).
   */
  logoPending: boolean;
}

/**
 * La fiche d'un titre vue depuis le lecteur, qu'on le possède ou non.
 *
 * C'est la route qui permet à un titre absent d'ouvrir une *vraie* fiche — affiche, synopsis,
 * distribution — au lieu d'une fenêtre à deux boutons. Elle répond aussi pour un titre présent,
 * parce qu'une filmographie mélange les deux et qu'il ne doit y avoir qu'un seul chemin.
 *
 * Aucune information d'outillage ne sort d'ici : ni identifiant Radarr nommé comme tel, ni
 * statut Jellyseerr brut. `libraryId` dit « on l'a, voilà où », `requestState` dit où en est
 * l'attente, et c'est tout ce que l'interface a besoin de savoir.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ type: string; tmdbId: string }> }) {
  const params = await props.params;
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const session = await verifySessionFull(token);
  if (!session) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
  // Avant toute validation : un compte qui boucle sur les identifiants paie chaque essai (P3,
  // `readLimits.ts` — neuf fois le pire usage relevé).
  if (!playerTitleReadAllowed(readLimitKey(session))) {
    return NextResponse.json({ error: "Trop de requêtes, réessayez dans un instant" }, { status: 429, headers: { "Retry-After": "60" } });
  }

  const type = params.type === "series" ? "series" : params.type === "movie" ? "movie" : null;
  const tmdbId = Number.parseInt(params.tmdbId, 10);
  if (!type || !Number.isFinite(tmdbId) || tmdbId <= 0) {
    return NextResponse.json(errorBody("Paramètres invalides", "invalid_request"), { status: 400 });
  }

  const tmdb = createTmdbClient(getTmdbLocale(req.cookies.get(LOCALE_COOKIE)?.value));
  if (!tmdb.isEnabled()) return NextResponse.json(errorBody("TMDB non configuré", "service_unavailable"), { status: 503 });

  return withErrorHandling(async () => {
    const userId = session.jfId ?? session.u ?? null;

    // L'état du titre chez Jellyseerr est le même pour tout le monde (`mediaInfo.status`) : il est
    // lu avec la clé d'API. Il l'était avec le cookie de session, qui peut avoir expiré alors que la
    // session cine-app, elle, glisse — Jellyseerr répondait alors 403, avalé en silence, et un titre
    // déjà demandé s'affichait « à demander » (23/09/2026). Sans Jellyseerr configuré, la fiche
    // s'affiche quand même : elle perd la demande, pas le reste.
    /**
     * Un titre que les tags bloqués du compte lui cachent n'existe pas pour lui (DECISIONS.md §54) :
     * ni « dans la bibliothèque », ni en cours de téléchargement, ni « disponible » chez Jellyseerr.
     * La fiche TMDB l'annonçait possédé — le seul écran qui le disait encore (08/10/2026).
     *
     * Tout ce qui ne dépend de rien part ensemble (06/11/2026, sixième film) : la fiche découverte
     * attendait ~1,3 s sur un écran noir — les tags bloqués, puis Jellyseerr, puis TMDB, la
     * bibliothèque et le logo, puis la progression du téléchargement, l'un après l'autre. Seuls
     * Jellyseerr et la progression attendent ce dont ils dépendent (le titre caché, la bibliothèque),
     * et rien d'autre : la règle des tags bloqués reste entière — un titre caché n'est ni demandé à
     * Jellyseerr, ni « dans la bibliothèque », ni en téléchargement.
     */
    const key = `${type}:${tmdbId}`;
    const keysP = hiddenTmdbKeysFor(session.jfId).catch(() => new Set<string>());
    const hiddenP = keysP.then((keys) => keys.has(key));
    const mediaP = keysP.then(async (keys) => {
      if (!config.jellyseerr.apiKey || keys.has(key)) return null;
      if (type === "series") return seriesMediaStatus(tmdbId, keys);
      return (await jellyseerr.getMovieMedia(tmdbId)).mediaInfo?.status ?? null;
    }).catch(() => null);
    // Ouvrable, pas seulement connu de Radarr : un film surveillé sans fichier n'a pas de fiche
    // à ouvrir, et lui donner un identifiant menait à un clic qui ne faisait rien.
    const libraryIdP = Promise.all([hiddenP, playableLibrary()]).then(([hidden, lib]) => (hidden ? null : playableId(lib, type, tmdbId)));
    const downloadingP = Promise.all([hiddenP, libraryIdP]).then(([hidden, libraryId]) =>
      libraryId === null && !hidden ? titleDownloadProgress(type, tmdbId) : null
    );
    // Le logo est un ornement : il n'attend pas plus que `TITLE_ART_WAIT_MS` — voir `titleArtWithin`.
    const artP = titleArtWithin(type, tmdbId, TITLE_ART_WAIT_MS);
    // La note IMDb non plus : gardée une semaine, elle est là aussitôt ; sinon la réponse part sans elle.
    const imdbP = imdbRatingsAvailable() ? getImdbRating(tmdbId, type) : null;

    if (type === "movie") {
      const [detail, media, libraryId, downloading, artWait] = await Promise.all([
        // Un titre que TMDB ne connaît plus (lien ancien) : « Titre introuvable », pas le corps de
        // TMDB — voir `renameNotFound` (ROBUSTESSE-7).
        renameNotFound(tmdb.getMovie(tmdbId), "Titre introuvable", "title_not_found"),
        mediaP,
        libraryIdP,
        downloadingP,
        artP,
      ]);
      return build({
        ...(await imdbWithin(imdbP, isReleased(detail.release_date || null))),
        tmdbId,
        type,
        title: detail.title ?? "",
        releaseDate: detail.release_date || null,
        overview: detail.overview ?? "",
        tagline: detail.tagline ?? null,
        posterPath: detail.poster_path,
        backdropPath: detail.backdrop_path,
        genres: (detail.genres ?? []).map((g) => g.name),
        runtime: detail.runtime ?? null,
        rating: detail.vote_average ?? 0,
        cast: detail.credits?.cast ?? [],
        libraryId,
        mediaStatus: media,
        watchlistStatus: userId ? watchlistDb.get(userId, "movie", tmdbId)?.status ?? null : null,
        downloading,
        logoPending: artWait.pending,
        watched: userId ? isWatchedLocally(userId, "movie", tmdbId) : false,
        logo: pickLogo(artWait.art, "movie", tmdbId, req, { shown: detail.title, original: detail.original_title, originalLanguage: detail.original_language }),
      });
    }

    const [detail, media, libraryId, downloading, artWait] = await Promise.all([
      renameNotFound(tmdb.getTv(tmdbId), "Titre introuvable", "title_not_found"),
      mediaP,
      libraryIdP,
      downloadingP,
      artP,
    ]);
    return build({
      ...(await imdbWithin(imdbP, isReleased(detail.first_air_date || null))),
      tmdbId,
      type,
      title: detail.name ?? "",
      releaseDate: detail.first_air_date || null,
      overview: detail.overview ?? "",
      tagline: detail.tagline ?? null,
      posterPath: detail.poster_path,
      backdropPath: detail.backdrop_path,
      genres: (detail.genres ?? []).map((g) => g.name),
      // La durée d'un épisode : c'est celle qu'on veut savoir d'une série. Elle était laissée vide.
      runtime: tvEpisodeRuntime(detail),
      rating: detail.vote_average ?? 0,
      cast: detail.credits?.cast ?? [],
      libraryId,
      mediaStatus: media,
      watchlistStatus: userId ? watchlistDb.get(userId, "series", tmdbId)?.status ?? null : null,
      downloading,
      logoPending: artWait.pending,
      watched: userId ? isWatchedLocally(userId, "series", tmdbId) : false,
      logo: pickLogo(artWait.art, "series", tmdbId, req, { shown: detail.name, original: detail.original_name, originalLanguage: detail.original_language }),
    });
  }, "player-title");
}

/**
 * Ce qu'un logo peut faire attendre la réponse.
 *
 * Mesuré le 06/11/2026 (septième film) : la fiche découverte d'un titre jamais vu attendait ~1,5 s,
 * quand TMDB répond en ~270 ms et Jellyseerr en ~100 ms. Le reste était le logo : un titre que le cache
 * ne connaît pas encore se voit choisir le sien en téléchargeant et en mesurant chaque logo candidat,
 * langue après langue (`pickLogosByLang`, `logoLook`). Lu sur disque, il est là en quelques
 * millisecondes ; calculé, il continue en arrière-plan et sera là à la prochaine ouverture — la fiche
 * écrit le titre en attendant (`PhoneSheetTitle`, `CinemaDetailTitle`).
 */
const TITLE_ART_WAIT_MS = 150;

function titleArtWithin(type: "movie" | "series", tmdbId: number, ms: number): Promise<{ art: TitleArt | null; pending: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ art: null; pending: true }>((ok) => {
    timer = setTimeout(() => ok({ art: null, pending: true }), ms);
  });
  const ready = titleArt(type, tmdbId).then((art) => ({ art, pending: false }));
  return Promise.race([ready, late]).finally(() => clearTimeout(timer));
}

/** Une fois le reste prêt, juste de quoi lire une note gardée sur disque : OMDb, lui, n'est pas attendu. */
const IMDB_GRACE_MS = 50;

/** Un titre pas encore sorti n'a pas de note : rien à redemander. */
async function imdbWithin(rating: Promise<string | null> | null, released: boolean): Promise<{ imdbRating?: string | null; ratingPending: boolean }> {
  if (!rating) return { ratingPending: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((ok) => (timer = setTimeout(() => ok(undefined), IMDB_GRACE_MS)));
  const found = await Promise.race([rating, late]).finally(() => clearTimeout(timer));
  return { imdbRating: found ?? null, ratingPending: found === undefined && released };
}

/**
 * Le logo, de la même entrée de cache que le catalogue (`getTitleArt`, une semaine sur disque).
 * Un ornement : un échec rend le titre écrit, jamais une fiche en erreur.
 */
async function titleArt(type: "movie" | "series", tmdbId: number): Promise<TitleArt | null> {
  try {
    return await getTitleArt(tmdbId, type);
  } catch {
    return null;
  }
}

/**
 * Le logo qui suit le titre affiché (DECISIONS.md §58).
 *
 * Les noms du titre viennent du cache (`getTitleNames`), qui rend `{}` pour un titre jamais vu et
 * lance leur calcul en arrière-plan : sans eux, `logoForLocale` prenait la langue de l'écran — le
 * logo québécois « Histoire de jouets 2 » au-dessus de *Toy Story 2*, à la première ouverture
 * seulement (15/10/2026, passe de nuit, BUREAU-6). La réponse de TMDB que la route a déjà en main
 * porte ces noms — titre dans la langue de l'écran, titre et langue d'origine : elle les donne
 * quand le cache n'a rien pour cette langue. Rien ne change quand il les a.
 */
function pickLogo(
  art: TitleArt | null,
  type: "movie" | "series",
  tmdbId: number,
  req: NextRequest,
  fromDetail: { shown?: string; original?: string; originalLanguage?: string }
): string | null {
  if (!art) return null;
  try {
    const locale = localeOf(req);
    return logoForScreen(art, namesWithDetail(getTitleNames(tmdbId, type), locale, fromDetail), locale);
  } catch {
    return null;
  }
}

function build(input: {
  tmdbId: number;
  type: "movie" | "series";
  title: string;
  releaseDate: string | null;
  overview: string;
  tagline: string | null;
  posterPath: string | null;
  backdropPath: string | null;
  genres: string[];
  runtime: number | null;
  rating: number;
  imdbRating?: string | null;
  ratingPending: boolean;
  cast: { id: number; name: string; character: string; profile_path: string | null }[];
  libraryId: number | null;
  mediaStatus: number | null;
  watchlistStatus: WatchlistStatus | null;
  downloading: number | null;
  watched: boolean;
  logo: string | null;
  logoPending: boolean;
}): PlayerTitlePayload {
  return {
    tmdbId: input.tmdbId,
    type: input.type,
    title: input.title,
    year: input.releaseDate ? Number.parseInt(input.releaseDate.slice(0, 4), 10) || null : null,
    releaseDate: input.releaseDate,
    overview: input.overview,
    tagline: input.tagline || null,
    poster: input.posterPath ? `${TMDB_IMAGE_BASE}/w500${input.posterPath}` : null,
    backdrop: input.backdropPath ? `${TMDB_IMAGE_BASE}/w1280${input.backdropPath}` : null,
    // Sous leur clé commune, comme le catalogue : TMDB en laisse la moitié en anglais (« Action & Adventure »,
    // « Kids »), et la fiche les écrit dans la langue de l'écran (`genreLabel`).
    genres: canonicalGenres(input.genres),
    runtime: input.runtime,
    rating: input.rating,
    imdbRating: input.imdbRating,
    ratingPending: input.ratingPending,
    cast: input.cast.slice(0, 16).map((c) => ({
      id: c.id,
      name: c.name,
      character: c.character,
      profilePath: c.profile_path ? `${TMDB_IMAGE_BASE}/w185${c.profile_path}` : null,
    })),
    libraryId: input.libraryId,
    // Pas de demande connue et pas encore dans la bibliothèque : il n'y a rien à dire, l'action
    // reste « Demander ». Une demande existante, elle, a toujours un état.
    requestState:
      input.mediaStatus == null || requestableAgain(input.mediaStatus, input.downloading)
        ? null
        : resolveRequestState({ mediaStatus: input.mediaStatus, released: isReleased(input.releaseDate) }),
    watchlistStatus: input.watchlistStatus,
    downloading: input.downloading,
    watched: input.watched,
    posterPath: input.posterPath,
    logo: input.logo,
    logoPending: input.logoPending,
  };
}
