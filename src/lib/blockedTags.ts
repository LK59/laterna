// Les tags bloqués d'un compte, appliqués au catalogue (08/10/2026, DECISIONS.md §54).
//
// Le catalogue est construit une fois pour tout le monde, à partir de la vue serveur de Jellyfin
// (voir la note de `/api/cinema/movies`) : un titre caché à un compte par ses tags bloqués y
// figurait donc quand même — seule sa lecture était refusée (`assertVisible`). Pour qu'un titre
// réservé à certains comptes n'existe pas pour les autres, chaque réponse du catalogue retire ce que
// les tags bloqués du compte lui cachent. La règle reste celle de Jellyfin, et elle seule : les
// `BlockedTags` de sa politique, comparés aux tags de l'élément sans tenir compte de la casse et sans
// rien retoucher d'autre — une copie plus généreuse ou plus stricte montrerait un titre qui ne
// s'ouvre pas, ou cacherait un titre ouvrable.

import { NextRequest } from "next/server";
import { config } from "@/lib/config";
import { UpstreamUnreachableError } from "@/lib/http";
import { jellyfinAuthHeaders } from "@/lib/jellyfinAuth";
import { jellyfinFetch } from "@/lib/jellyfinBreaker";
import { jellyfinIdSegment } from "@/lib/jellyfinPath";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import type { SessionPayload } from "@/lib/auth";
import { cachedJellyfinMoviesAdmin, cachedJellyfinSeriesAdmin } from "@/lib/server-cache";
import { catalogueLinks } from "@/lib/sonarrLink";
import type { CatalogueLink } from "@/lib/catalogueMembers";
import { kvCacheDb } from "@/lib/db";

/** Relue toutes les deux minutes : un tag ajouté ou retiré par l'administrateur s'applique vite. */
const TTL_MS = 2 * 60 * 1000;
const TIMEOUT_MS = 5000;

/**
 * Ce que la politique Jellyfin d'un compte restreint en plus de ses tags bloqués (audit de sécurité du
 * 10/12/2026) : ses bibliothèques, ses tags autorisés, son contrôle parental. Lu dans la même réponse
 * que les tags (`/Users/{id}`), sans appel de plus.
 */
interface PolicyFacts {
  /** `EnableAllFolders` — vrai par défaut, comme Jellyfin. */
  allFolders: boolean;
  /** `EnabledFolders`, normalisés (`normId`). */
  folders: string[];
  /** `AllowedTags` non vide, une classification maximale, ou des films/séries non classés bloqués. */
  other: boolean;
}

interface KnownAccount {
  tags: string[];
  at: number;
  /** Absente pour une copie relue du disque : la politique entière n'y est pas gardée. */
  policy?: PolicyFacts;
  /** Quand la copie sur disque a été écrite pour la dernière fois (ms) — voir `DISK_REFRESH_MS`. */
  diskAt?: number;
}

const cache = new Map<string, KnownAccount>();

/**
 * La copie sur disque d'un compte est réécrite au moins une fois par jour tant qu'il sert, même
 * inchangée (audit du 10/12/2026). Elle n'était écrite qu'au changement : le ménage de `kv_cache`
 * (`notificationJobs.ts`, trente jours) l'effaçait au bout d'un mois de processus sans redémarrage,
 * et un redémarrage pendant une panne de Jellyfin rendait alors tous les comptes « inconnus » — sans
 * tags bloqués supposés. Une écriture par compte et par jour.
 */
const DISK_REFRESH_MS = 24 * 60 * 60 * 1000;

/** Pour les tests. */
export function forgetBlockedTags(): void {
  cache.clear();
  libraries = null;
  librariesLoad = null;
  visibleCache.clear();
  visibleLoads.clear();
  savedRestricted.clear();
}

/** Un identifiant Jellyfin sans tirets ni majuscules : la politique et les éléments ne l'écrivent pas pareil. */
const normId = (id: string) => id.replace(/-/g, "").toLowerCase();

/** Les types d'éléments non classés qui touchent le catalogue (`UnratedItem` de Jellyfin). */
const CATALOGUE_UNRATED = new Set(["movie", "series"]);

function policyFacts(policy: Record<string, unknown> | undefined): PolicyFacts {
  const p = policy ?? {};
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);
  return {
    allFolders: p.EnableAllFolders !== false,
    folders: strings(p.EnabledFolders).map(normId),
    other:
      strings(p.AllowedTags).length > 0 ||
      typeof p.MaxParentalRating === "number" ||
      strings(p.BlockUnratedItems).some((t) => CATALOGUE_UNRATED.has(t.toLowerCase())) ||
      // L'ancienne forme des bibliothèques interdites, que certaines versions renvoient encore.
      strings(p.BlockedMediaFolders).length > 0,
  };
}

/**
 * Les tags bloqués d'un compte qu'on ne connaît pas — Jellyfin injoignable, et rien de gardé.
 *
 * Avant le 14/10/2026, ce cas rendait « aucun » : un compte jamais vu depuis le démarrage, pendant
 * une panne de Jellyfin, recevait le catalogue entier, titres réservés compris (§92). La première
 * réponse cachait alors *tout titre étiqueté* — mais Jellyfin range les mots-clés de TMDB dans les
 * tags (562 films sur 650 en portent), et le catalogue devenait presque vide. Décidé par Victor le
 * même jour, priorité au catalogue : faute de savoir, on applique les tags que l'installation pose
 * d'office aux nouveaux comptes (`NEW_ACCOUNT_BLOCKED_TAGS`, « prive » ici) ; sans réglage, aucun.
 * La copie gardée par compte (mémoire, puis disque) passe toujours avant.
 */
export function unknownBlockedTags(): readonly string[] {
  return config.accounts.newBlockedTags
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
}

/** La copie sur disque, pour qu'un redémarrage pendant une panne ne fasse pas tout oublier. */
const diskKey = (jfId: string) => `blocked-tags:${jfId}`;

function rememberTags(jfId: string, tags: string[], now: number, policy?: PolicyFacts): void {
  const before = cache.get(jfId);
  const entry: KnownAccount = { tags, at: now, policy, diskAt: before?.diskAt };
  cache.set(jfId, entry);
  // Écrite quand elle change (ou au premier passage depuis le démarrage), et une fois par jour sinon
  // (`DISK_REFRESH_MS`) : une ligne minuscule, pas une écriture toutes les deux minutes par compte.
  if (before?.diskAt !== undefined && before.tags.join(",") === tags.join(",") && now - before.diskAt < DISK_REFRESH_MS) return;
  try {
    kvCacheDb.set(diskKey(jfId), tags, now);
    entry.diskAt = now;
  } catch {
    // Un ornement : la mémoire suffit tant que le processus vit.
  }
}

function lastKnownTags(jfId: string): string[] | null {
  const known = cache.get(jfId);
  if (known) return known.tags;
  try {
    const disk = kvCacheDb.get(diskKey(jfId));
    if (disk && Array.isArray(disk.value) && disk.value.every((t) => typeof t === "string")) {
      const tags = disk.value as string[];
      // En mémoire, mais datée de son écriture : la prochaine occasion relira Jellyfin.
      cache.set(jfId, { tags, at: disk.fetchedAt, diskAt: disk.fetchedAt });
      return tags;
    }
  } catch {
    // Base illisible : on ne sait pas.
  }
  return null;
}

/**
 * Les tags bloqués du compte Jellyfin, en minuscules. Si Jellyfin ne répond pas : la dernière
 * réponse connue (mémoire, puis disque), sinon `unknownBlockedTags()`.
 *
 * Un refus (4xx) suit la même règle depuis l'audit du 10/12/2026 : il rendait « aucun » dès que la
 * mémoire était vide — après un redémarrage, un 401/403/429 de Jellyfin (ou d'un relais devant lui)
 * ouvrait tout le catalogue à un compte restreint, sans même lire sa copie sur disque. Un compte que
 * Jellyfin ne connaît plus (404) n'a plus rien à voir : ses derniers tags connus valent mieux qu'aucun.
 */
export async function blockedTagsOf(jfId: string, now = Date.now()): Promise<readonly string[]> {
  const known = cache.get(jfId);
  if (known && now - known.at < TTL_MS) return known.tags;
  try {
    const res = await jellyfinFetch(`${config.jellyfin.url}/Users/${jellyfinIdSegment(jfId)}`, {
      headers: jellyfinAuthHeaders(config.jellyfin.apiKey),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return lastKnownTags(jfId) ?? unknownBlockedTags();
    }
    const user = (await res.json()) as { Policy?: { BlockedTags?: string[] | null } & Record<string, unknown> };
    const tags = (user.Policy?.BlockedTags ?? []).filter((t): t is string => typeof t === "string" && t.length > 0).map((t) => t.toLowerCase());
    rememberTags(jfId, tags, now, policyFacts(user.Policy));
    return tags;
  } catch {
    return lastKnownTags(jfId) ?? unknownBlockedTags();
  }
}

/** L'élément porte-t-il un des tags bloqués ? Même comparaison que Jellyfin : la casse seule est ignorée. */
export function carriesBlockedTag(itemTags: readonly string[] | null | undefined, blocked: readonly string[]): boolean {
  if (!itemTags?.length || blocked.length === 0) return false;
  return itemTags.some((tag) => blocked.includes(tag.toLowerCase()));
}

// ─── La vue d'un compte : tags bloqués, et le reste de sa politique ──────────────────────────────
//
// Audit de sécurité du 10/12/2026 : le catalogue, la recherche, les fiches et les répliques ne
// retiraient que ce que les `BlockedTags` cachent. Un compte limité à certaines bibliothèques
// (`EnabledFolders`), à des tags autorisés (`AllowedTags`) ou par classification parentale
// recevait la liste entière — titres, synopsis, affiches, identifiants — de ce que Jellyfin ne lui
// montre pas, la lecture seule restant refusée (`assertVisible`). Les livres appliquaient déjà tout
// cela (`books/rights.ts`).
//
// Aucune règle de Jellyfin n'est recopiée ici (comparer des classifications divergerait de la
// sienne) : pour un compte *restreint*, on demande à Jellyfin la liste de ce qu'il lui montre
// (`/Users/{id}/Items`, films et séries, identifiants seuls), et tout le reste est caché. Un compte
// qui voit toutes les bibliothèques, sans tags autorisés ni contrôle parental — tous les comptes ici au
// 11/12/2026, la plupart avec chaque bibliothèque cochée une à une plutôt que « toutes » — ne coûte
// rien de plus : sa vue reste ses tags bloqués.
//
// Mesuré le même jour sur Jellyfin 12.4 : la liste d'un compte sans restriction compte exactement les
// éléments de la vue serveur, à l'unité près, en ~270 ms. Sur Jellyfin 10.11, cette même
// énumération en perdait (voir la note de `/api/cinema/movies`) : un compte *restreint* y verrait
// quelques titres de moins qu'il n'en a le droit — jamais un de plus.

/** Les bibliothèques qui peuvent contenir un film ou une série — les autres ne touchent pas le catalogue. */
const NON_CATALOGUE_LIBRARIES = new Set(["books", "music", "photos", "playlists", "livetv", "musicvideos"]);
const LIBRARIES_TTL_MS = 10 * 60 * 1000;
let libraries: { ids: string[]; at: number } | null = null;

let librariesLoad: Promise<string[] | null> | null = null;

/**
 * Les bibliothèques du serveur qui portent le catalogue (clé d'administration), ou `null` si on ne sait
 * pas. Une liste périmée sert encore pendant qu'elle se relit en arrière-plan : aucune ouverture du
 * catalogue n'attend cette question une fois qu'elle a eu une réponse.
 */
async function catalogueLibraries(now: number): Promise<string[] | null> {
  if (libraries && now - libraries.at < LIBRARIES_TTL_MS) return libraries.ids;
  librariesLoad ??= loadLibraries(now).finally(() => (librariesLoad = null));
  return libraries ? libraries.ids : librariesLoad;
}

async function loadLibraries(now: number): Promise<string[] | null> {
  try {
    const res = await jellyfinFetch(`${config.jellyfin.url}/Library/VirtualFolders`, {
      headers: jellyfinAuthHeaders(config.jellyfin.apiKey),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return libraries?.ids ?? null;
    }
    const folders = (await res.json()) as { ItemId?: string; CollectionType?: string | null }[];
    const ids = folders
      .filter((f) => typeof f.ItemId === "string" && !NON_CATALOGUE_LIBRARIES.has((f.CollectionType ?? "").toLowerCase()))
      .map((f) => normId(f.ItemId!));
    libraries = { ids, at: now };
    return ids;
  } catch {
    return libraries?.ids ?? null;
  }
}

/**
 * Le compte est-il restreint au-delà de ses tags bloqués ? `null` : on ne connaît pas sa politique
 * (Jellyfin injoignable, rien en mémoire) — la règle des tags inconnus s'applique alors (§92,
 * priorité au catalogue), sauf si une copie de ses titres restreints est sur disque.
 */
async function restrictedPolicy(jfId: string, now: number): Promise<boolean | null> {
  const policy = cache.get(jfId)?.policy;
  if (!policy) return hasRestrictedCopy(jfId) ? true : null;
  if (policy.other) return true;
  if (policy.allFolders) return false;
  const libs = await catalogueLibraries(now);
  // Bibliothèques du serveur inconnues : au plus prudent, restreint — cela ne coûte qu'une question.
  if (!libs) return true;
  return libs.some((id) => !policy.folders.includes(id));
}

const visibleCache = new Map<string, { ids: Set<string>; at: number }>();
const VISIBLE_TTL_MS = 2 * 60 * 1000;
const VISIBLE_MAX = 200;

const visibleLoads = new Map<string, Promise<Set<string>>>();

/**
 * Ce que Jellyfin montre à ce compte, films et séries : ses identifiants (normalisés). Lève si on n'en
 * sait rien. Comme les bibliothèques (`catalogueLibraries`), une liste périmée sert encore pendant
 * qu'elle se relit en arrière-plan, et un seul appel par compte est en vol (revue du 11/12/2026, R2-I1) :
 * une relecture qui dépassait l'attente bornée de `hiddenTmdbKeysFor` cachait toute la bibliothèque
 * pour la requête, toutes les deux minutes.
 */
async function visibleItemIds(jfId: string, now: number): Promise<Set<string>> {
  const known = visibleCache.get(jfId);
  if (known && now - known.at < VISIBLE_TTL_MS) return known.ids;
  let load = visibleLoads.get(jfId);
  if (!load) {
    load = loadVisibleItemIds(jfId, now).finally(() => visibleLoads.delete(jfId));
    visibleLoads.set(jfId, load);
  }
  if (known) {
    load.catch(() => {});
    return known.ids;
  }
  return load;
}

async function loadVisibleItemIds(jfId: string, now: number): Promise<Set<string>> {
  const known = visibleCache.get(jfId);
  try {
    const res = await jellyfinFetch(
      `${config.jellyfin.url}/Users/${jellyfinIdSegment(jfId)}/Items?IncludeItemTypes=Movie,Series&Recursive=true&CollapseBoxSetItems=false` +
        "&EnableImages=false&EnableUserData=false&EnableTotalRecordCount=false&Limit=20000",
      { headers: jellyfinAuthHeaders(config.jellyfin.apiKey), signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" }
    );
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Jellyfin a répondu ${res.status}`);
    }
    const page = (await res.json()) as { Items?: { Id?: string }[] };
    const ids = new Set((page.Items ?? []).map((i) => i.Id).filter((id): id is string => typeof id === "string").map(normId));
    visibleCache.delete(jfId);
    visibleCache.set(jfId, { ids, at: now });
    while (visibleCache.size > VISIBLE_MAX) visibleCache.delete(visibleCache.keys().next().value as string);
    return ids;
  } catch (err) {
    // La dernière liste connue vaut mieux que rien ; sans elle, l'appelant cache tout.
    if (known) return known.ids;
    throw err;
  }
}

/**
 * Ce qu'un compte voit du catalogue, selon Jellyfin (audit du 10/12/2026) — **le** point de décision
 * « ce compte voit-il ce titre ? » de tout ce qui parle de la bibliothèque sans passer par Jellyfin
 * sous son identité : le catalogue (`hiddenForRequest`), les clés TMDB (`hiddenTmdbKeysFor`), les
 * répliques. Les routes qui servent des octets d'un élément gardent `assertVisible`, qui pose la
 * question à Jellyfin élément par élément.
 */
export interface AccountView {
  /** Ses `BlockedTags`, en minuscules. */
  blocked: readonly string[];
  /**
   * `null` : aucune restriction au-delà des tags (le cas de tous les comptes ici). Sinon les éléments
   * (films, séries) que Jellyfin lui montre — ou `"unknown"` : restreint, et Jellyfin n'a pas pu dire
   * quoi ; tout est alors caché.
   */
  visible: ReadonlySet<string> | null | "unknown";
}

export const OPEN_VIEW: AccountView = { blocked: [], visible: null };

export async function accountViewOf(jfId: string, now = Date.now()): Promise<AccountView> {
  const blocked = await blockedTagsOf(jfId, now);
  const restricted = await restrictedPolicy(jfId, now);
  if (!restricted) return { blocked, visible: null };
  const visible = await visibleItemIds(jfId, now).catch(() => "unknown" as const);
  return { blocked, visible };
}

/** Cet élément Jellyfin est-il caché par cette vue ? */
export function hiddenByView(view: AccountView, item: { Id?: string | null; Tags?: readonly string[] | null }): boolean {
  if (carriesBlockedTag(item.Tags, view.blocked)) return true;
  if (view.visible === null) return false;
  if (view.visible === "unknown" || !item.Id) return true;
  return !view.visible.has(normId(item.Id));
}

/** Ce que le catalogue voyage : des titres, et des listes d'identifiants qui y renvoient. */
interface CatalogueWire<T> {
  items: T[];
  rows: Record<string, number[]>;
  genres: string[];
  spotlight: number[];
  recentlyAdded: number[];
  top10: number[];
}

/**
 * Le catalogue sans les titres cachés, partout où ils figurent — titres, rangées, sélection,
 * derniers ajouts, classement — et sans les genres qui n'ont plus rien. Le reste de la charge utile
 * est gardé tel quel.
 */
export function withoutHidden<W extends CatalogueWire<unknown>>(wire: W, hidden: ReadonlySet<number>, idOf: (item: W["items"][number]) => number): W {
  if (hidden.size === 0) return wire;
  const keep = (ids: number[]) => ids.filter((id) => !hidden.has(id));
  const rows: Record<string, number[]> = {};
  for (const [genre, ids] of Object.entries(wire.rows)) {
    const kept = keep(ids);
    if (kept.length > 0) rows[genre] = kept;
  }
  return {
    ...wire,
    items: wire.items.filter((item) => !hidden.has(idOf(item))),
    rows,
    genres: wire.genres.filter((g) => rows[g]),
    spotlight: keep(wire.spotlight),
    recentlyAdded: keep(wire.recentlyAdded),
    top10: keep(wire.top10),
  };
}

/**
 * Le jeton de session d'une requête, lu **exactement comme le proxy le lit** (`req.cookies`, l'analyseur
 * de Next) — audit de sécurité du 10/12/2026.
 *
 * Ce module avait son propre analyseur de l'en-tête `Cookie`, qui gardait le *premier* `cine_session`,
 * quand celui de Next garde le *dernier*. Un compte aux tags bloqués envoyait
 * `cine_session=nimporte; cine_session=<son jeton>` : le proxy validait son vrai jeton, ce module lisait
 * l'autre, ne trouvait aucun compte, et le catalogue partait sans aucun retrait. Une seule lecture du
 * cookie dans toute l'application, celle de Next : les deux ne peuvent plus désigner deux comptes.
 */
export function sessionTokenOf(req: Request): string | undefined {
  // Une route reçoit un `NextRequest` : ses `cookies` sont ceux que le proxy a lus. Une simple
  // `Request` (un appel interne, un test) passe par le même analyseur.
  const own = (req as { cookies?: { get?: (name: string) => { value?: string } | undefined } }).cookies;
  if (typeof own?.get === "function") return own.get(SESSION_COOKIE)?.value;
  return new NextRequest(req.url, { headers: req.headers }).cookies.get(SESSION_COOKIE)?.value;
}

/** La session de la requête, lue comme le proxy l'a lue. */
export async function requestSession(req: Request): Promise<SessionPayload | null> {
  return verifySessionFull(sessionTokenOf(req));
}

/** L'identité Jellyfin du compte de la requête — la session seule, sans Jellyfin (§92 : utile pendant une panne). */
export async function requestJfId(req: Request): Promise<string | null> {
  const session = await requestSession(req);
  return session?.jfId ?? null;
}

/**
 * Un cookie de session présenté, que le proxy a laissé passer, mais qui ne se vérifie plus ici (une
 * révocation entre les deux) : le catalogue ne part pas sans retrait. Les routes répondent 401 ; la
 * requête suivante passe par le proxy, qui dit que la session a pris fin.
 */
export class CatalogueSessionError extends Error {
  constructor() {
    super("Session du catalogue introuvable");
    this.name = "CatalogueSessionError";
  }
}

/**
 * Ce que le compte de la requête ne doit pas voir dans le catalogue : les identifiants des titres que
 * sa vue cache (`accountViewOf` : ses tags bloqués, et pour un compte restreint ce que Jellyfin ne lui
 * montre pas), et une signature — pour que deux comptes aux mêmes blocages partagent la même réponse
 * préparée (`cachedJson`). Un compte restreint a la sienne : sa liste n'est qu'à lui.
 *
 * Sans session ni cookie, rien n'est retiré : c'est le préchauffage du serveur (`selfWarm.ts`), le seul
 * accès sans session que le proxy laisse passer vers ces routes. Un compte restreint dont Jellyfin ne
 * sait pas dire la vue lève une panne nommée : la route sert alors la copie de secours *de ce compte*
 * (§92), déjà filtrée, ou son 502.
 */
export async function hiddenForRequest<M>(
  req: Request,
  matched: readonly M[],
  tagsOf: (entry: M) => readonly string[] | undefined | null,
  idOf: (entry: M) => number,
  itemIdOf: (entry: M) => string,
): Promise<{ hidden: Set<number>; signature: string; jfId: string | null }> {
  const token = sessionTokenOf(req);
  const session = await verifySessionFull(token);
  if (token && !session) throw new CatalogueSessionError();
  // Le compte aussi : le catalogue des séries en tire ce que ce compte a déjà vu (§75), sans relire la session.
  const jfId = session?.jfId ?? null;
  const view = jfId ? await accountViewOf(jfId) : OPEN_VIEW;
  if (view.visible === "unknown") {
    throw new UpstreamUnreachableError("Jellyfin n'a pas dit ce que ce compte peut voir", "visibilite-inconnue");
  }
  if (view.blocked.length === 0 && view.visible === null) return { hidden: new Set(), signature: "", jfId };
  const hidden = new Set(matched.filter((entry) => hiddenByView(view, { Id: itemIdOf(entry), Tags: tagsOf(entry) })).map(idOf));
  const tags = [...view.blocked].sort().join(",");
  return { hidden, signature: view.visible === null ? tags : `${tags}|compte:${jfId}`, jfId };
}

/**
 * Combien de temps `hiddenTmdbKeysFor` attend Jellyfin — ses tags bloqués et ses listes — avant de se
 * rabattre sur ce qu'il a gardé (§92) : la recherche et les fiches attendaient sinon les cinq à treize
 * secondes d'un hôte figé. La même grâce que la recherche (`SEARCH_JELLYFIN_WAIT_MS`). L'appel
 * continue derrière et remplit les caches pour le suivant.
 */
export const HIDDEN_JELLYFIN_WAIT_MS = 1500;

/** `load` dans la limite de `ms` ; `null` passé ce délai ou en échec. L'appel n'est pas abandonné. */
function within<T>(ms: number, load: () => Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    (timer as { unref?: () => void }).unref?.();
    void Promise.resolve()
      .then(load)
      .then(
        (value) => resolve(value),
        () => resolve(null),
      )
      .finally(() => clearTimeout(timer));
  });
}

/**
 * L'index des titres étiquetés, par TMDB : pour chaque tag *surveillé*, les clés (`movie:603`,
 * `series:1399`) des titres qui le portent (14/10/2026, §54/§92).
 *
 * Pourquoi : `hiddenTmdbKeysFor` lit les tags des titres dans les listes Jellyfin de l'administrateur.
 * Jellyfin injoignable après un redémarrage de cine-app (ou au-delà de la copie périmée en mémoire),
 * ces listes manquaient, l'ensemble rendu était vide — et un titre « prive » réapparaissait dans la
 * recherche, la découverte et sa fiche pour un compte qui ne doit pas le voir. L'index est gardé sur
 * disque (`kv_cache`) à chaque calcul réussi, et relu quand les listes manquent.
 *
 * Petit exprès : seuls les tags bloqués de quelqu'un — ceux des comptes déjà lus (mémoire) et ceux
 * posés d'office (`unknownBlockedTags`) — et pas les mots-clés de TMDB que Jellyfin range aussi dans
 * les tags (562 films sur 650). Un tag présent dans `tags`, même sans clé, est un tag *connu* : sa
 * liste vide veut dire « aucun titre », pas « on ne sait pas ».
 */
interface TaggedIndex {
  tags: Record<string, string[]>;
}

const INDEX_KEY = "blocked-tags:tmdb-index";
let memoryIndex: TaggedIndex | null = null;
let savedIndexJson: string | null = null;
let savedIndexAt = 0;

/** Pour les tests : la mémoire d'un processus neuf (le disque, lui, reste). */
export function forgetTaggedIndex(): void {
  memoryIndex = null;
  savedIndexJson = null;
  savedIndexAt = 0;
  savedRestricted.clear();
}

/** Les tags dont l'index tient la liste : ceux que quelqu'un bloque, à notre connaissance. */
function watchedTags(extra: readonly string[]): Set<string> {
  const out = new Set<string>(unknownBlockedTags());
  for (const { tags } of cache.values()) for (const t of tags) out.add(t);
  for (const t of extra) out.add(t);
  return out;
}

function saveIndex(index: TaggedIndex, now: number): void {
  memoryIndex = index;
  const json = JSON.stringify(index);
  // Écrit quand il change : une ligne de quelques kilo-octets, pas une écriture par recherche — et une
  // fois par jour sinon, pour que le ménage de `kv_cache` (trente jours) ne l'efface pas sous un
  // processus qui dure (audit du 10/12/2026, voir `DISK_REFRESH_MS`).
  if (json === savedIndexJson && now - savedIndexAt < DISK_REFRESH_MS) return;
  try {
    kvCacheDb.set(INDEX_KEY, index, now);
    savedIndexJson = json;
    savedIndexAt = now;
  } catch {
    // La mémoire suffit tant que le processus vit.
  }
}

function lastKnownIndex(): TaggedIndex | null {
  if (memoryIndex) return memoryIndex;
  try {
    const disk = kvCacheDb.get(INDEX_KEY);
    const value = disk?.value as TaggedIndex | undefined;
    if (value && typeof value.tags === "object" && value.tags !== null) {
      memoryIndex = value;
      savedIndexJson = JSON.stringify(value);
      savedIndexAt = disk!.fetchedAt;
      return value;
    }
  } catch {
    // Base illisible : pas d'index.
  }
  return null;
}

/**
 * Les clés d'un titre : son TMDB selon Jellyfin, celui du catalogue (§89), et sa fiche
 * (`fiche:series:12` — l'identifiant Sonarr, Radarr ou de la plage réservée).
 *
 * La fiche depuis l'audit du 10/12/2026 : une série que Sonarr tient sans TMDB échappait au contrôle
 * des routes qui la nomment par son identifiant Sonarr (`/api/sonarr/series/<id>/info`, `…/missing`),
 * alors que la recherche la cachait sous le TMDB de Jellyfin. Elles demandent désormais sa fiche.
 */
function keysOf(type: "movie" | "series", item: { Id: string; ProviderIds?: { Tmdb?: string | null } | null }, links: Map<string, CatalogueLink>): string[] {
  const keys: string[] = [];
  const tmdb = item.ProviderIds?.Tmdb;
  if (tmdb) keys.push(`${type}:${tmdb}`);
  // Et le TMDB du titre que le catalogue range dans ce dossier (DECISIONS.md §89) : c'est sous
  // lui que la recherche et les rangées parlent de ce titre, quoi que Jellyfin en ait compris.
  const link = links.get(item.Id);
  if (link?.tmdbId) keys.push(`${link.type}:${link.tmdbId}`);
  if (link) keys.push(ficheKey(link.type, link.catalogueId));
  return keys;
}

/** La clé de la fiche d'un titre dans l'ensemble que rend `hiddenTmdbKeysFor`. */
export function ficheKey(type: "movie" | "series", catalogueId: number): string {
  return `fiche:${type}:${catalogueId}`;
}

/**
 * Les clés cachées à un compte *restreint* (au-delà des tags), gardées sur disque pour une panne : la
 * même raison que l'index des tags. Écrites quand elles changent, et une fois par jour sinon.
 */
const restrictedKey = (jfId: string) => `blocked-tags:restricted:${jfId}`;
const savedRestricted = new Map<string, { json: string; at: number }>();

function hasRestrictedCopy(jfId: string): boolean {
  if (savedRestricted.has(jfId)) return true;
  try {
    return Array.isArray(kvCacheDb.get(restrictedKey(jfId))?.value);
  } catch {
    return false;
  }
}

function saveRestricted(jfId: string, keys: string[], now: number): void {
  const json = JSON.stringify(keys);
  const before = savedRestricted.get(jfId);
  if (before && before.json === json && now - before.at < DISK_REFRESH_MS) return;
  try {
    kvCacheDb.set(restrictedKey(jfId), keys, now);
    savedRestricted.set(jfId, { json, at: now });
  } catch {
    // La mémoire du calcul suivant suffira.
  }
}

function forgetRestricted(jfId: string): void {
  if (!hasRestrictedCopy(jfId)) return;
  savedRestricted.delete(jfId);
  try {
    kvCacheDb.delete(restrictedKey(jfId));
  } catch {
    // Relue au prochain calcul libre.
  }
}

/**
 * Sans attendre Jellyfin : ce compte est-il restreint au-delà de ses tags, d'après ce qu'on sait déjà —
 * sa politique en mémoire (bibliothèques du serveur inconnues : restreint, comme `restrictedPolicy`),
 * sinon une copie gardée de ses titres restreints.
 */
function knownRestricted(jfId: string): boolean {
  const policy = cache.get(jfId)?.policy;
  if (!policy) return hasRestrictedCopy(jfId);
  if (policy.other) return true;
  if (policy.allFolders) return false;
  return !libraries || libraries.ids.some((id) => !policy.folders.includes(id));
}

function lastRestricted(jfId: string): string[] {
  try {
    const value = kvCacheDb.get(restrictedKey(jfId))?.value;
    return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Les mêmes titres, désignés par TMDB (`movie:603`, `series:1399`) et par fiche (`fiche:series:12`) :
 * la recherche et les rangées de découverte parlent en identifiants TMDB et marquaient ce titre « dans
 * la bibliothèque ». Un compte qui ne le voit pas dans le catalogue ne le voit nulle part (08/10/2026).
 * Depuis l'audit du 10/12/2026, ce que la politique d'un compte restreint lui cache aussi
 * (`accountViewOf`).
 *
 * Jellyfin en panne (§92) : au plus `HIDDEN_JELLYFIN_WAIT_MS` d'attente, puis les tags gardés du
 * compte et l'index gardé des titres étiquetés. Un tag que l'index ne connaît pas (jamais de calcul
 * réussi sur cette installation, ou un tag bloqué neuf pendant la panne) ne cache rien de plus : le
 * catalogue d'abord (Victor, 14/10/2026). « prive », posé d'office, est toujours dans l'index. Un
 * compte restreint garde de même sa dernière liste calculée.
 */
export async function hiddenTmdbKeysFor(jfId: string | null | undefined, now = Date.now()): Promise<Set<string>> {
  if (!jfId) return new Set();
  // Les listes partent en même temps que les tags : deux attentes bornées à la suite faisaient trois
  // secondes sur un hôte figé. Elles sont en cache (celui du catalogue) en temps normal.
  const listsPromise = Promise.all([
    within(HIDDEN_JELLYFIN_WAIT_MS, () => cachedJellyfinMoviesAdmin()),
    within(HIDDEN_JELLYFIN_WAIT_MS, () => cachedJellyfinSeriesAdmin()),
  ]);
  const computed = await within(HIDDEN_JELLYFIN_WAIT_MS, () => accountViewOf(jfId, now));
  const viewKnown = computed !== null && computed !== undefined;
  const view: AccountView = computed ?? {
    blocked: lastKnownTags(jfId) ?? unknownBlockedTags(),
    // Restreint et muet : la dernière liste visible en mémoire, sinon la copie gardée de ses titres
    // restreints dira quoi cacher (et, sans elle, tout est caché). « Restreint » se lit aussi dans la
    // politique déjà connue en mémoire : avant, seule la copie sur disque comptait, et elle n'existe
    // qu'après un premier calcul réussi — un compte qu'on venait de restreindre, dont la vue tardait,
    // voyait tout (revue du 11/12/2026, R2-I1).
    visible: knownRestricted(jfId) ? (visibleCache.get(jfId)?.ids ?? "unknown") : null,
  };
  const blocked = view.blocked;
  if (blocked.length === 0 && view.visible === null) {
    // Calculé libre (pas un repli muet) : sa copie restreinte ne doit plus rien cacher au prochain repli.
    if (viewKnown) forgetRestricted(jfId);
    return new Set();
  }
  const [movies, series] = await listsPromise;

  const keys = new Set<string>();
  let index: TaggedIndex | null;
  if (movies && series) {
    const links = await catalogueLinks();
    const watched = watchedTags(blocked);
    const tags: Record<string, Set<string>> = {};
    for (const tag of watched) tags[tag] = new Set();
    const restricted: string[] = [];
    // Le même film dans deux bibliothèques, dont une interdite au compte : la copie cachée emportait la clé
    // du titre, et la fiche d'un film présent au catalogue répondait « introuvable » (24/12/2026). Un titre
    // dont la copie reliée au catalogue est visible garde ses clés — celles du catalogue seulement (§89) :
    // le TMDB que Jellyfin a compris pourrait être celui d'un autre titre, caché.
    const shown = new Set<string>();
    for (const [type, items] of [["movie", movies], ["series", series]] as const) {
      for (const item of items) {
        if (view.visible !== null) {
          if (hiddenByView({ blocked: [], visible: view.visible }, item)) restricted.push(...keysOf(type, item, links));
          else if (!carriesBlockedTag(item.Tags, blocked)) for (const key of keysOf(type, { Id: item.Id }, links)) shown.add(key);
        }
        if (!item.Tags?.length) continue;
        const carried = item.Tags.map((t) => t.toLowerCase()).filter((t) => watched.has(t));
        if (carried.length === 0) continue;
        const itemKeys = keysOf(type, item, links);
        for (const tag of carried) for (const key of itemKeys) tags[tag].add(key);
      }
    }
    index = { tags: Object.fromEntries(Object.entries(tags).map(([tag, keys]) => [tag, [...keys].sort()])) };
    saveIndex(index, now);
    const hiddenKeys = restricted.filter((key) => !shown.has(key));
    for (const key of hiddenKeys) keys.add(key);
    // Gardée seulement quand Jellyfin a dit ce que le compte voit : « tout caché faute de réponse »
    // n'est pas une liste à garder.
    if (view.visible !== null && view.visible !== "unknown") saveRestricted(jfId, [...new Set(hiddenKeys)].sort(), now);
    else if (view.visible === null && viewKnown) forgetRestricted(jfId);
  } else {
    index = lastKnownIndex();
    if (view.visible !== null) for (const key of lastRestricted(jfId)) keys.add(key);
  }

  // Un tag absent de l'index ne cache rien : cacher toute la bibliothèque à un compte restreint
  // (la règle du premier jet, 14/10/2026) coûtait la recherche et la découverte entières pour un cas
  // qu'aucune installation ne rencontre en pratique. Choix de Victor : le fonctionnement d'abord.
  for (const tag of blocked) for (const key of index?.tags[tag] ?? []) keys.add(key);
  return keys;
}
