/**
 * Les transcodages qu'un compte peut tenir ouverts en même temps chez Jellyfin, par le relais.
 *
 * Revue de sécurité du 20/10/2026 : le relais de flux (`/api/jellyfin/stream/…`) signe chaque
 * requête de la clé d'administration, et une adresse `master.m3u8?…&PlaySessionId=<nouveau>` y lance
 * un ffmpeg de plus — un par identifiant inventé, sans aucune borne, et hors de la politique de
 * transcodage que Jellyfin applique au compte (puisqu'il ne voit que l'administrateur). Un compte du
 * foyer pouvait ainsi occuper tout le processeur du serveur.
 *
 * Un transcodage, ici, c'est un `PlaySessionId` distinct sur une requête HLS (maître, variante,
 * segment) ou sur un flux progressif qui n'est pas `static=true` — voir `isTranscodeRequest`. Il
 * reste actif tant que ses segments sont demandés (`ACTIVE_MS`) ; une lecture qui s'arrête par la
 * route d'arrêt l'oublie tout de suite (`forgetTranscode`). Cinq par compte, administrateurs
 * compris : c'est large — une lecture, un changement de piste qui rouvre une séance, un téléviseur,
 * un second appareil — et ce n'est pas une politique d'usage, seulement un plafond contre l'abus
 * (décision du propriétaire, « très large genre 5 par compte simultané »).
 *
 * **Une place, un ffmpeg** (revue de sécurité du 10/12/2026, F112). Jellyfin range un transcodage
 * sous un dossier tiré du fichier, de l'appareil (`DeviceId`) et de la séance (`PlaySessionId`) :
 * compter les seuls `PlaySessionId` laissait un compte lancer autant de ffmpeg qu'il inventait
 * d'appareils, ou de titres, sous une même séance. La place porte donc les quatre — titre, source,
 * appareil, séance (`transcodeJobKey`) ; une lecture ordinaire les garde identiques du maître au
 * dernier segment, et n'occupe toujours qu'une place.
 *
 * **Une place ne se rend que contre un vrai arrêt** (F8) : la route d'arrêt l'oubliait avant toute
 * vérification, sur ses chemins `late`, `prewarm` inconnu ou paramètres invalides compris — qui
 * n'arrêtaient rien chez Jellyfin. « Un segment, puis un arrêt `late` » gardait le compte sous cinq
 * pendant que les ffmpeg s'empilaient. `forgetTranscode` rend désormais les séances oubliées, que la
 * route arrête chez Jellyfin (`stopTranscode`, par leur séance) ; elle n'est appelée qu'après un arrêt.
 *
 * Tout l'état vit sur `globalThis` : la route et `instrumentation.ts` sont empaquetées séparément et
 * ce module peut exister en plusieurs copies (CLAUDE.md, `server-cache.ts`) — deux copies auraient
 * chacune leurs cinq places.
 */

import { playSessionIdOf } from "@/lib/playSessionId";

export const TRANSCODE_LIMIT_PER_ACCOUNT = 5;
/** Une séance dont aucune requête n'est passée depuis trois minutes ne compte plus. */
export const ACTIVE_MS = 3 * 60_000;
/** Au plus tant de comptes suivis ; au-delà, les moins récemment vus partent d'abord. */
export const MAX_ACCOUNTS = 2_000;
/** Un refus journalisé au plus une fois par compte et par minute — un client qui réessaie en boucle ne remplit pas `server.log`. */
const REFUSAL_LOG_EVERY_MS = 60_000;
/** Un identifiant démesuré ne sert de clé qu'en partie : la mémoire reste bornée quoi qu'on envoie. */
const MAX_ID_LENGTH = 128;

/** Ce qui fait un ffmpeg chez Jellyfin, tel que le relais le transmet. */
export interface TranscodeJob {
  itemId: string;
  mediaSourceId: string;
  deviceId: string;
  playSessionId: string;
}

interface Slot {
  /** Dernière requête, ms. */
  seen: number;
  playSessionId: string;
  deviceId: string;
}

interface State {
  /** compte → (place → dernière requête). L'ordre d'insertion du `Map` extérieur sert de LRU. */
  accounts: Map<string, Map<string, Slot>>;
  /** compte → dernier refus journalisé. */
  refusalLogged: Map<string, number>;
}

// Clé neuve (10/12/2026) : la forme des places a changé, et une copie du module d'avant, encore
// chargée pendant un rechargement à chaud, n'y lirait pas la sienne.
const STATE_KEY = Symbol.for("cine-app.transcodeBudget.v2");

function state(): State {
  const holder = globalThis as unknown as Record<symbol, State | undefined>;
  return (holder[STATE_KEY] ??= { accounts: new Map(), refusalLogged: new Map() });
}

function prune(sessions: Map<string, Slot>, now: number): void {
  for (const [id, slot] of sessions) if (now - slot.seen >= ACTIVE_MS) sessions.delete(id);
}

const clip = (value: string) => value.slice(0, MAX_ID_LENGTH);

/**
 * La clé d'une place : les quatre éléments que Jellyfin distingue. Sans la casse pour les
 * identifiants (Jellyfin les compare ainsi), la séance telle quelle.
 */
export function transcodeJobKey(job: TranscodeJob): string {
  return [job.itemId.toLowerCase(), job.mediaSourceId.toLowerCase(), clip(job.deviceId), clip(job.playSessionId)].join("\n");
}

function asJob(job: TranscodeJob | string): TranscodeJob {
  return typeof job === "string" ? { itemId: "", mediaSourceId: "", deviceId: "", playSessionId: job } : job;
}

/**
 * Cette requête de transcodage peut-elle passer ? Oui pour une séance déjà active (sa date est
 * rafraîchie : ses segments la gardent en vie) ou pour une nouvelle tant que le compte en a moins de
 * cinq ; non sinon, et rien n'est noté.
 */
export function admitTranscode(account: string, job: TranscodeJob | string, now = Date.now()): boolean {
  const { accounts } = state();
  const full = asJob(job);
  const id = transcodeJobKey(full);
  const sessions = accounts.get(account) ?? new Map<string, Slot>();
  prune(sessions, now);
  if (!sessions.has(id) && sessions.size >= TRANSCODE_LIMIT_PER_ACCOUNT) return false;
  sessions.set(id, { seen: now, playSessionId: clip(full.playSessionId), deviceId: clip(full.deviceId) });
  // Remis en queue : le compte devient le plus récent, et le plafond retire les plus anciens.
  accounts.delete(account);
  accounts.set(account, sessions);
  while (accounts.size > MAX_ACCOUNTS) {
    const oldest = accounts.keys().next().value;
    if (oldest === undefined) break;
    accounts.delete(oldest);
  }
  return true;
}

/** Un ffmpeg tel que la route d'arrêt l'arrête chez Jellyfin : son appareil et sa séance. */
export type TranscodeStopTarget = { deviceId: string; playSessionId: string };

/**
 * Les places de cette séance pour ce compte, **sans les rendre** : la route d'arrêt arrête chaque
 * ffmpeg chez Jellyfin d'abord, et ne rend que les places dont l'arrêt a réussi (revue adverse R1 du
 * 11/12/2026, §4) — voir `forgetTranscode`. Une séance blanche ou mal formée n'en a aucune.
 */
export function sessionTranscodes(account: string | null | undefined, playSessionId: unknown): TranscodeStopTarget[] {
  const wanted = playSessionIdOf(playSessionId);
  if (!account || !wanted) return [];
  const sessions = state().accounts.get(account);
  if (!sessions) return [];
  const found: TranscodeStopTarget[] = [];
  for (const slot of sessions.values()) if (slot.playSessionId === clip(wanted)) found.push({ deviceId: slot.deviceId, playSessionId: slot.playSessionId });
  return found;
}

/**
 * La lecture est arrêtée : les places de cette séance — de ce seul appareil quand il est nommé —, pour
 * ce compte seulement, se libèrent tout de suite. Rend ce qui a été oublié — l'appareil et la séance de
 * chaque ffmpeg. À n'appeler qu'**après** un arrêt réel (voir l'en-tête, F8) : une place rendue avant
 * un `DELETE` qui échoue (délai dépassé, Jellyfin saturé) laissait tourner un ffmpeg hors du compte.
 *
 * Une séance blanche n'en est pas une (revue adverse R1 du 11/12/2026, §4, `playSessionIdOf`) : le relais
 * n'en admet aucune, et Jellyfin n'arrêterait rien sous elle.
 */
export function forgetTranscode(account: string | null | undefined, playSessionId: unknown, deviceId?: string): TranscodeStopTarget[] {
  const normalized = playSessionIdOf(playSessionId);
  if (!account || !normalized) return [];
  const { accounts } = state();
  const sessions = accounts.get(account);
  if (!sessions) return [];
  const wanted = clip(normalized);
  const forgotten: TranscodeStopTarget[] = [];
  for (const [id, slot] of sessions) {
    if (slot.playSessionId !== wanted) continue;
    if (deviceId !== undefined && slot.deviceId !== clip(deviceId)) continue;
    sessions.delete(id);
    forgotten.push({ deviceId: slot.deviceId, playSessionId: slot.playSessionId });
  }
  if (sessions.size === 0) accounts.delete(account);
  return forgotten;
}

/** Faut-il journaliser ce refus ? Une fois par compte et par minute. */
export function shouldLogRefusal(account: string, now = Date.now()): boolean {
  const { refusalLogged } = state();
  const last = refusalLogged.get(account);
  if (last !== undefined && now - last < REFUSAL_LOG_EVERY_MS) return false;
  refusalLogged.delete(account);
  refusalLogged.set(account, now);
  while (refusalLogged.size > MAX_ACCOUNTS) {
    const oldest = refusalLogged.keys().next().value;
    if (oldest === undefined) break;
    refusalLogged.delete(oldest);
  }
  return true;
}

/** Les séances actives d'un compte — pour les tests et le diagnostic. */
export function activeTranscodes(account: string, now = Date.now()): number {
  const sessions = state().accounts.get(account);
  if (!sessions) return 0;
  prune(sessions, now);
  return sessions.size;
}

/** Pour les tests. */
export function resetTranscodeBudget(): void {
  const s = state();
  s.accounts.clear();
  s.refusalLogged.clear();
}
