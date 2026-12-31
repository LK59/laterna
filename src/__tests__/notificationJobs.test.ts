import { describe, it, expect, vi, beforeEach } from "vitest";
// Radarr et Sonarr supposés configurés : non configurés, ils ne sont plus interrogés (DECISIONS.md §89).
vi.mock("@/lib/serviceConfigured", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/serviceConfigured")>()),
  serviceConfigured: () => true,
}));

const mockAvailabilityNotifDb = {
  hasBeenNotified: vi.fn(),
  markNotified: vi.fn(),
  cleanupEpisodes: vi.fn(),
};
const mockKvCacheDb = { cleanup: vi.fn() };
const mockDb = { prepare: vi.fn() };
const mockPendingRequestDb = { getAll: vi.fn((): unknown[] => []), remove: vi.fn() };
vi.mock("@/lib/db", () => ({
  pendingRequestDb: mockPendingRequestDb,
  availabilityNotifDb: mockAvailabilityNotifDb,
  kvCacheDb: mockKvCacheDb,
  getDb: () => mockDb,
}));

const mockFindSeries = vi.fn();
const mockCachedMovies = vi.fn();
const mockCachedSeries = vi.fn();
const mockCachedJellyfinSeries = vi.fn(async () => [] as unknown[]);
vi.mock("@/lib/server-cache", () => ({
  cachedMovies: (...args: unknown[]) => mockCachedMovies(...args),
  cachedSeries: (...args: unknown[]) => mockCachedSeries(...args),
  cachedJellyfinSeriesAdmin: (...args: unknown[]) => mockCachedJellyfinSeries(...(args as [])),
  // L'appariement TVDB→Jellyfin est testé chez lui : ici on lui fait rendre la série qu'on veut.
  findJellyfinSeriesByTvdb: (items: { Id: string }[], ...rest: unknown[]) => {
    mockFindSeries(...rest);
    return items[0] ?? null;
  },
}));

const mockGetUsers = vi.fn();
const mockNextUp = vi.fn();
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getUsers: (...a: unknown[]) => mockGetUsers(...a),
    getNextUpGlobal: (...a: unknown[]) => mockNextUp(...a),
  },
}));

const mockSendPushToAll = vi.fn();
const mockSendPushToUser = vi.fn();
vi.mock("@/lib/push", () => ({
  sendPushToAll: (...args: unknown[]) => mockSendPushToAll(...args),
  sendPushToUser: (...args: unknown[]) => mockSendPushToUser(...args),
}));

vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
// Ce que la vue de chaque destinataire lui cache (audit de sécurité du 10/12/2026) : rien, sauf dans les
// tests qui le disent.
const mockHiddenKeys = vi.fn(async (_jfId?: string | null) => new Set<string>());
vi.mock("@/lib/blockedTags", () => ({ hiddenTmdbKeysFor: (jfId?: string | null) => mockHiddenKeys(jfId) }));
const mockTitleNames = vi.fn((): Record<string, string> => ({}));
vi.mock("@/lib/titleNames", async (orig) => ({
  ...(await orig<typeof import("@/lib/titleNames")>()),
  getTitleNames: () => mockTitleNames(),
}));

const mockSonarrHistory = vi.fn();
vi.mock("@/lib/clients/sonarr", () => ({
  sonarr: { getHistory: (...a: unknown[]) => mockSonarrHistory(...a) },
}));

/**
 * L'historique de Sonarr, source des imports récents.
 *
 * Ces tests fournissaient autrefois des lignes à la table `timeline_events` — que rien ne remplit
 * en production. C'est exactement pourquoi la notification pouvait passer tous ses tests et ne
 * jamais partir : le double disait ce que la vraie source ne disait pas.
 */
function importsInSonarr(records: unknown[]) {
  mockSonarrHistory.mockResolvedValue({ records });
}
const severanceImport = (over: Record<string, unknown> = {}) => ({
  id: 101,
  eventType: "downloadFolderImported",
  date: new Date(Date.now() - 10 * 60_000).toISOString(),
  series: { tmdbId: 7, title: "Severance" },
  episode: { seasonNumber: 2, episodeNumber: 1 },
  ...over,
});

function prepareReturning<T>(rows: T) {
  mockDb.prepare.mockReturnValue({ all: vi.fn().mockReturnValue(rows) });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkWatchlistAvailability", () => {
  // Jusqu'au 21/09/2026 l'annonce partait à *tous* les abonnés, pour un titre de n'importe quelle
  // liste. Elle va maintenant à la personne qui l'a rangé, et une fois par personne.
  // Rangé le 1er septembre ; les fichiers des doubles arrivent le 10, donc après.
  const listedAt = Date.parse("2026-09-01T00:00:00Z");
  const dune = { user_id: "jf-victor", media_type: "movie", tmdb_id: 42, title: "Dune", created_at: listedAt };
  const arrived = { dateAdded: "2026-09-10T00:00:00Z" };
  beforeEach(() => {
    mockGetUsers.mockResolvedValue([
      { Id: "jf-victor", Name: "victor" },
      { Id: "jf-axel", Name: "axel" },
    ]);
  });

  it("does nothing when the watchlist is empty", async () => {
    prepareReturning([]);
    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();
    expect(mockCachedMovies).not.toHaveBeenCalled();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("prévient la personne dont c'est la liste, et elle seule", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: arrived }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith(
      "victor",
      expect.objectContaining({ category: "watchlist-available", tag: "watchlist-available" })
    );
    expect(mockSendPushToAll).not.toHaveBeenCalled();
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("watchlist:victor:movie", 42);
  });

  it("prévient chacun de ceux qui l'ont rangé, une fois chacun", async () => {
    prepareReturning([dune, { ...dune, user_id: "jf-axel" }]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: arrived }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((key: string) => key === "watchlist:victor:movie");

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser.mock.calls.map((c) => c[0])).toEqual(["axel"]);
  });

  it("ne répète pas ce que l'ancienne clé commune avait déjà annoncé", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: arrived }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((key: string) => key === "movie");

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("se tait sur un titre qui était déjà là quand on l'a rangé", async () => {
    // 27 films sur 33 ici : autant d'annonces qui n'annonçaient rien.
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: { dateAdded: "2026-08-01T00:00:00Z" } }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  // 24/12/2026 : la date du fichier change quand Radarr le remplace. Le film déjà là est noté « déjà dit »
  // dès le premier passage, sans rien envoyer : son remplacement ne l'annonce plus.
  it("un film déjà là, remplacé plus tard par une meilleure version, n'est jamais annoncé", async () => {
    prepareReturning([dune]);
    mockCachedSeries.mockResolvedValue([]);
    const marks = new Map<string, number>();
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((k: string, id: number, since = 0) => (marks.get(`${k}:${id}`) ?? -1) >= since);
    mockAvailabilityNotifDb.markNotified.mockImplementation((k: string, id: number) => void marks.set(`${k}:${id}`, Date.now()));
    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");

    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: { dateAdded: "2026-08-01T00:00:00Z" } }]);
    await checkWatchlistAvailability();
    await checkWatchlistAvailability();
    // Une écriture, pas une par passage.
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledTimes(1);

    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: arrived }]);
    await checkWatchlistAvailability();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
    mockAvailabilityNotifDb.markNotified.mockReset();
    mockAvailabilityNotifDb.hasBeenNotified.mockReset();
  });

  it("une marque ne vaut que pour le rangement en cours", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: arrived }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);
    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();
    expect(mockAvailabilityNotifDb.hasBeenNotified).toHaveBeenCalledWith("watchlist:victor:movie", 42, listedAt);
  });

  it("se tait aussi quand la date d'arrivée est inconnue", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true }]);
    mockCachedSeries.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("skips items not yet available", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: false }]);
    mockCachedSeries.mockResolvedValue([]);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("checks series availability via episodeFileCount, and links to the player", async () => {
    prepareReturning([{ user_id: "jf-victor", media_type: "series", tmdb_id: 7, title: "Severance", created_at: listedAt }]);
    mockCachedMovies.mockResolvedValue([]);
    mockCachedSeries.mockResolvedValue([{ tmdbId: 7, added: "2026-09-10T00:00:00Z", statistics: { episodeFileCount: 3 } }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();

    expect(mockSendPushToUser).toHaveBeenCalledWith("victor", expect.objectContaining({ url: "/#decouverte=7&type=series" }));
  });

  it("swallows cachedMovies/cachedSeries failures instead of throwing", async () => {
    prepareReturning([dune]);
    mockCachedMovies.mockRejectedValue(new Error("tmdb down"));
    mockCachedSeries.mockResolvedValue([]);

    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await expect(checkWatchlistAvailability()).resolves.toBeUndefined();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });
});

describe("checkNewEpisodes", () => {
  function aSeriesEveryoneCouldFollow() {
    mockCachedSeries.mockResolvedValue([{ tmdbId: 7, tvdbId: 700, title: "Severance", year: 2022 }]);
    mockCachedJellyfinSeries.mockResolvedValue([{ Id: "jf-severance" }]);
  }

  // Le fond de la correction : la tâche poussait vers tout le monde à chaque import. Une
  // notification qu'on n'attendait pas est une notification qu'on finit par couper, emportant
  // avec elle celles qui comptaient.
  it("tells only the people who were waiting for that episode", async () => {
    importsInSonarr([severanceImport()]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([
      { Id: "u1", Name: "victor" },
      { Id: "u2", Name: "axel" },
    ]);
    mockNextUp.mockImplementation(async (userId: string) =>
      userId === "u1" ? [{ SeriesId: "jf-severance" }] : [{ SeriesId: "jf-autre-chose" }]
    );
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();

    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith("victor", expect.objectContaining({ category: "new-episode" }));
    // Et plus jamais vers tout le monde.
    expect(mockSendPushToAll).not.toHaveBeenCalled();
  });

  // Le dédoublonnage est devenu par personne : le même épisode s'annonce à plusieurs comptes, et
  // une seule fois à chacun. Une clé globale faisait taire tous les autres dès le premier averti.
  it("dedupes per person rather than per episode", async () => {
    importsInSonarr([severanceImport()]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([
      { Id: "u1", Name: "victor" },
      { Id: "u2", Name: "axel" },
    ]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((kind: string) => kind === "episode:victor");

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();

    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith("axel", expect.anything());
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("episode:axel", 101);
  });

  it("says nothing about a series nobody has started", async () => {
    importsInSonarr([severanceImport()]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("does nothing when there are no recent imports", async () => {
    importsInSonarr([]);
    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
    // Et n'interroge même pas Jellyfin : rien n'est arrivé, il n'y a rien à demander.
    expect(mockGetUsers).not.toHaveBeenCalled();
  });

  it("n'annonce que les imports récents, et pas les recherches", async () => {
    importsInSonarr([
      severanceImport({ id: 1, eventType: "grabbed" }),
      severanceImport({ id: 2, date: new Date(Date.now() - 5 * 3600_000).toISOString() }),
      severanceImport({ id: 3, series: { title: "Sans TMDB" } }),
    ]);
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect(await recentEpisodeImports(Date.now() - 2 * 3600_000)).toEqual([]);
  });

  it("décrit l'épisode importé, clés de dédoublonnage comprises", async () => {
    importsInSonarr([severanceImport({ episodeId: 3514 })]);
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect(await recentEpisodeImports(Date.now() - 2 * 3600_000)).toEqual([
      { id: 101, episodeId: 3514, tmdb_id: 7, title: "Severance", detail: "S02E01" },
    ]);
  });

  // 13/11/2026 : une meilleure version du même épisode (1080p la nuit, 2160p quelques heures plus tard)
  // est un second import, avec un second identifiant d'enregistrement — « Nouvel épisode » repartait.
  // Constaté sur *Ted Lasso* S04E09 (deux fois) et S04E10 (trois fois) dans `notifications.log`.
  it("n'annonce pas une seconde fois un épisode dont le fichier a été remplacé", async () => {
    importsInSonarr([severanceImport({ id: 202, episodeId: 3514 })]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    // L'import de la nuit (enregistrement 101) a été annoncé, et l'épisode 3514 noté avec lui.
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((kind: string, id: number) =>
      (kind === "episode:victor" && id === 101) || (kind === "episode-id:victor" && id === 3514)
    );

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
  });

  it("deux imports du même épisode dans la même fenêtre font une notification d'un épisode", async () => {
    importsInSonarr([severanceImport({ id: 301, episodeId: 3514 }), severanceImport({ id: 302, episodeId: 3514 })]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith("victor", expect.objectContaining({ body: "Severance — S02E01 est disponible" }));
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("episode:victor", 301);
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("episode:victor", 302);
    expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("episode-id:victor", 3514);
  });

  // 24/12/2026 : Sonarr remplace le fichier d'un vieil épisode — il note la suppression de l'ancien, puis
  // l'import du nouveau. Rien n'est arrivé.
  it("n'annonce pas un vieil épisode dont Sonarr remplace le fichier", async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    importsInSonarr([
      severanceImport({ id: 402, episodeId: 9, date: at(10) }),
      severanceImport({ id: 401, episodeId: 9, date: at(11), eventType: "episodeFileDeleted", data: { reason: "Upgrade" } }),
      // Un fichier effacé à la main, puis importé : c'est un retour, il s'annonce.
      severanceImport({ id: 400, episodeId: 8, date: at(12) }),
      severanceImport({ id: 399, episodeId: 8, date: at(13), eventType: "episodeFileDeleted", data: { reason: "Manual" } }),
    ]);
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect((await recentEpisodeImports(Date.now() - 2 * 3600_000)).map((i) => i.id)).toEqual([400]);
  });

  it("garde l'arrivée d'un épisode nouveau, même remplacé dans la même fenêtre", async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    importsInSonarr([
      severanceImport({ id: 503, episodeId: 9, date: at(5) }),
      severanceImport({ id: 502, episodeId: 9, date: at(6), eventType: "episodeFileDeleted", data: { reason: "Upgrade" } }),
      severanceImport({ id: 501, episodeId: 9, date: at(60) }),
    ]);
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect((await recentEpisodeImports(Date.now() - 2 * 3600_000)).map((i) => i.id)).toEqual([501]);
  });

  it("une suppression notée juste avant la fenêtre compte encore", async () => {
    const since = Date.now() - 2 * 3600_000;
    importsInSonarr([
      severanceImport({ id: 602, episodeId: 9, date: new Date(since + 5_000).toISOString() }),
      severanceImport({ id: 601, episodeId: 9, date: new Date(since - 5_000).toISOString(), eventType: "episodeFileDeleted", data: { reason: "Upgrade" } }),
    ]);
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect(await recentEpisodeImports(since)).toEqual([]);
  });

  // 24/12/2026 : une grosse série récupérée après l'import de l'épisode suivi remplissait les cent lignes.
  it("lit l'historique au-delà de la première page, et s'arrête une fois la fenêtre couverte", async () => {
    const noise = (from: number, min: number) =>
      Array.from({ length: 100 }, (_, i) => severanceImport({ id: from - i, eventType: "grabbed", date: new Date(Date.now() - min * 60_000).toISOString() }));
    const pages = [noise(900, 5), [severanceImport({ id: 700, episodeId: 9, date: new Date(Date.now() - 50 * 60_000).toISOString() }), ...noise(699, 60 * 5).slice(1)], noise(500, 60 * 9)];
    mockSonarrHistory.mockImplementation(async (_size: number, page: number) => ({ records: pages[page - 1] ?? [] }));
    const { recentEpisodeImports } = await import("@/lib/notificationJobs");
    expect((await recentEpisodeImports(Date.now() - 2 * 3600_000)).map((i) => i.id)).toEqual([700]);
    expect(mockSonarrHistory).toHaveBeenCalledTimes(2);
  });

  // 24/12/2026 : une série que Jellyfin a mal identifiée ne se retrouve que par son dossier.
  it("cherche la série avec son dossier, comme le catalogue", async () => {
    importsInSonarr([severanceImport()]);
    aSeriesEveryoneCouldFollow();
    mockCachedSeries.mockResolvedValue([{ tmdbId: 7, tvdbId: 700, title: "Severance", year: 2022, path: "/tv/Severance" }]);
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([]);
    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockFindSeries).toHaveBeenCalledWith(700, "Severance", 2022, "/tv/Severance");
  });

  it("dit l'épisode dans la notification", async () => {
    importsInSonarr([severanceImport()]);
    aSeriesEveryoneCouldFollow();
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);
    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).toHaveBeenCalledWith(
      "victor",
      expect.objectContaining({ body: "Severance — S02E01 est disponible" })
    );
  });
});

describe("checkNewEpisodes — plusieurs épisodes d'un coup", () => {
  // Le 23/09/2026 : une série demandée en entier a importé quatorze épisodes, et chacun est parti
  // seul. Une série arrivée d'un coup s'annonce maintenant une fois.
  it("réunit les épisodes d'une même série en une seule notification", async () => {
    importsInSonarr([
      severanceImport({ id: 101, episode: { seasonNumber: 1, episodeNumber: 1 } }),
      severanceImport({ id: 102, episode: { seasonNumber: 1, episodeNumber: 2 } }),
      severanceImport({ id: 103, episode: { seasonNumber: 1, episodeNumber: 3 } }),
    ]);
    mockCachedSeries.mockResolvedValue([{ tmdbId: 7, tvdbId: 700, title: "Severance", year: 2022 }]);
    mockCachedJellyfinSeries.mockResolvedValue([{ Id: "jf-severance" }]);
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();

    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith(
      "victor",
      expect.objectContaining({ body: "Severance — 3 nouveaux épisodes sont disponibles" }),
    );
    // Chacun reste marqué : aucun ne repartira seul au passage suivant.
    for (const id of [101, 102, 103]) expect(mockAvailabilityNotifDb.markNotified).toHaveBeenCalledWith("episode:victor", id);
  });

  it("ne compte pas ce qui a déjà été annoncé", async () => {
    importsInSonarr([severanceImport({ id: 101 }), severanceImport({ id: 102, episode: { seasonNumber: 2, episodeNumber: 2 } })]);
    mockCachedSeries.mockResolvedValue([{ tmdbId: 7, tvdbId: 700, title: "Severance", year: 2022 }]);
    mockCachedJellyfinSeries.mockResolvedValue([{ Id: "jf-severance" }]);
    mockGetUsers.mockResolvedValue([{ Id: "u1", Name: "victor" }]);
    mockNextUp.mockResolvedValue([{ SeriesId: "jf-severance" }]);
    mockAvailabilityNotifDb.hasBeenNotified.mockImplementation((_k: string, id: number) => id === 101);

    const { checkNewEpisodes } = await import("@/lib/notificationJobs");
    await checkNewEpisodes();
    expect(mockSendPushToUser).toHaveBeenCalledWith("victor", expect.objectContaining({ body: "Severance — S02E02 est disponible" }));
  });
});

describe("isRequestedSeriesAvailable", () => {
  // 74 séries sur 137 ont une saison 0 sans épisode suivi : demandées en entier, elles n'auraient
  // jamais été annoncées disponibles.
  const season = (seasonNumber: number, episodeCount: number, episodeFileCount: number) => ({
    seasonNumber,
    statistics: { episodeCount, episodeFileCount },
  });

  it("ignore la saison des bonus et les saisons pas encore diffusées d'une demande entière", async () => {
    const { isRequestedSeriesAvailable } = await import("@/lib/notificationJobs");
    const show = { seasons: [season(0, 0, 0), season(1, 8, 8), season(2, 8, 8), season(3, 0, 0)] };
    expect(isRequestedSeriesAvailable(show, null)).toBe(true);
  });

  it("attend qu'il ne manque rien de ce qui est sorti", async () => {
    const { isRequestedSeriesAvailable } = await import("@/lib/notificationJobs");
    expect(isRequestedSeriesAvailable({ seasons: [season(1, 8, 8), season(2, 8, 5)] }, null)).toBe(false);
  });

  it("ne regarde que les saisons demandées, quand elles le sont", async () => {
    const { isRequestedSeriesAvailable } = await import("@/lib/notificationJobs");
    const show = { seasons: [season(1, 8, 8), season(2, 8, 0)] };
    expect(isRequestedSeriesAvailable(show, [1])).toBe(true);
    expect(isRequestedSeriesAvailable(show, [2])).toBe(false);
    // Une saison demandée qui n'est pas encore sortie n'est pas « disponible ».
    expect(isRequestedSeriesAvailable({ seasons: [season(3, 0, 0)] }, [3])).toBe(false);
  });

  it("ne dit rien d'une série sans saison diffusée", async () => {
    const { isRequestedSeriesAvailable } = await import("@/lib/notificationJobs");
    expect(isRequestedSeriesAvailable({ seasons: [season(0, 0, 0)] }, null)).toBe(false);
  });
});

// 25/10/2026 : « Votre demande est disponible » dans la langue de l'appareil, titre traduit compris —
// Radarr ne connaît que le titre anglais.
describe("checkRequestAvailability — dans la langue de chacun", () => {
  it("attend la saison liée et annonce le titre TMDB demandé", async () => {
    prepareReturning([{ tmdb: 7, season: 1, parent: 8, target: 3, title: "Suite" }]);
    mockPendingRequestDb.getAll.mockReturnValue([{ id: 9, userId: "ugo", mediaType: "series", tmdbId: 7, seasons: [1] }]);
    mockCachedMovies.mockResolvedValue([]);
    mockTitleNames.mockReturnValue({});
    const complete = { episodeCount: 2, episodeFileCount: 2 };
    const seasons = [{ seasonNumber: 1, statistics: complete }];
    mockCachedSeries.mockResolvedValue([{ tmdbId: 8, title: "Origine", seasons }]);
    const { checkRequestAvailability } = await import("@/lib/notificationJobs");
    await checkRequestAvailability();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
    seasons.push({ seasonNumber: 3, statistics: complete });
    await checkRequestAvailability();
    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser.mock.calls[0][1]("fr").body).toContain("Suite");
  });

  it("écrit le texte et le titre de chaque langue, et retire la demande", async () => {
    mockPendingRequestDb.getAll.mockReturnValue([{ id: 9, userId: "ugo", mediaType: "movie", tmdbId: 185, seasons: null }]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 185, title: "A Clockwork Orange", hasFile: true }]);
    mockCachedSeries.mockResolvedValue([]);
    mockTitleNames.mockReturnValue({ fr: "Orange mécanique", de: "Uhrwerk Orange" });
    const { checkRequestAvailability } = await import("@/lib/notificationJobs");
    await checkRequestAvailability();
    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    const [user, build] = mockSendPushToUser.mock.calls[0] as [string, (l: string) => { title: string; body: string; category: string }];
    expect(user).toBe("ugo");
    expect(build("fr")).toMatchObject({ title: "🎬 Votre demande est disponible", body: "Orange mécanique est maintenant disponible", category: "request-available" });
    expect(build("en").body).toBe("A Clockwork Orange is now available");
    expect(build("de")).toMatchObject({ title: "🎬 Ihre Anfrage ist verfügbar", body: "Uhrwerk Orange ist jetzt verfügbar" });
    expect(mockPendingRequestDb.remove).toHaveBeenCalledWith(9);
  });
});

// Audit de sécurité du 10/12/2026 (F51) : « X est disponible dans votre bibliothèque » annonçait l'arrivée
// d'un titre que la vue du destinataire lui cache — il suffisait de le ranger dans « À voir » avant.
describe("les annonces respectent la vue de chaque destinataire", () => {
  const CHILD = "c".repeat(32);
  const listedAt = Date.parse("2026-09-01T00:00:00Z");
  beforeEach(() => {
    mockHiddenKeys.mockReset().mockImplementation(async (jfId) => new Set(jfId === CHILD ? ["movie:42", "movie:185"] : []));
    mockAvailabilityNotifDb.hasBeenNotified.mockReturnValue(false);
    mockCachedSeries.mockResolvedValue([]);
  });

  it("« À voir » : rien n'est annoncé d'un titre caché, ni marqué annoncé", async () => {
    mockGetUsers.mockResolvedValue([{ Id: CHILD, Name: "enfant" }, { Id: "d".repeat(32), Name: "parent" }]);
    prepareReturning([
      { user_id: CHILD, media_type: "movie", tmdb_id: 42, title: "Réservé", created_at: listedAt },
      { user_id: "d".repeat(32), media_type: "movie", tmdb_id: 42, title: "Réservé", created_at: listedAt },
    ]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 42, hasFile: true, movieFile: { dateAdded: "2026-09-10T00:00:00Z" } }]);
    const { checkWatchlistAvailability } = await import("@/lib/notificationJobs");
    await checkWatchlistAvailability();
    expect(mockSendPushToUser).toHaveBeenCalledTimes(1);
    expect(mockSendPushToUser).toHaveBeenCalledWith("parent", expect.anything());
    expect(mockAvailabilityNotifDb.markNotified).not.toHaveBeenCalledWith("watchlist:enfant:movie", 42);
  });

  it("une demande arrivée d'un titre caché au demandeur : rien n'est annoncé, la demande attend", async () => {
    mockGetUsers.mockResolvedValue([{ Id: CHILD, Name: "enfant" }]);
    mockPendingRequestDb.getAll.mockReturnValue([{ id: 11, userId: "enfant", mediaType: "movie", tmdbId: 185, seasons: null }]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 185, title: "Réservé", hasFile: true }]);
    const { checkRequestAvailability } = await import("@/lib/notificationJobs");
    await checkRequestAvailability();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
    expect(mockPendingRequestDb.remove).not.toHaveBeenCalled();
  });

  it("Jellyfin muet sur ses comptes : rien n'est annoncé ce passage-ci, la demande attend", async () => {
    mockGetUsers.mockRejectedValue(new Error("down"));
    mockPendingRequestDb.getAll.mockReturnValue([{ id: 12, userId: "enfant", mediaType: "movie", tmdbId: 300, seasons: null }]);
    mockCachedMovies.mockResolvedValue([{ tmdbId: 300, title: "Visible", hasFile: true }]);
    const { checkRequestAvailability } = await import("@/lib/notificationJobs");
    await checkRequestAvailability();
    expect(mockSendPushToUser).not.toHaveBeenCalled();
    expect(mockPendingRequestDb.remove).not.toHaveBeenCalled();
  });
});

// 24/12/2026 : la mesure du cadre de l'image, prévue pour six mois, partait après deux semaines.
describe("le ménage du cache sur disque", () => {
  it("garde le cadre de l'image six mois", async () => {
    vi.useFakeTimers();
    try {
      const cleanupGlob = vi.fn();
      Object.assign(mockKvCacheDb, { cleanupGlob });
      prepareReturning([]);
      importsInSonarr([]);
      mockPendingRequestDb.getAll.mockReturnValue([]);
      const { startNotificationCron } = await import("@/lib/notificationJobs");
      startNotificationCron();
      await vi.advanceTimersByTimeAsync(60_000);
      const day = 24 * 3600_000;
      expect(cleanupGlob.mock.calls.filter(([pattern]) => pattern === "frame:*")).toEqual([["frame:*", 180 * day]]);
      expect(cleanupGlob).toHaveBeenCalledWith("search:*", 14 * day);
      expect(mockKvCacheDb.cleanup).toHaveBeenCalledWith(30 * day, "frame:*");
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
