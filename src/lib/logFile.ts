import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DATA_DIR } from "@/lib/dataDir";
import { rateKey } from "@/lib/ipPrefix";

/**
 * Écrire une ligne dans un journal, sans jamais faire échouer ce qui l'écrit.
 *
 * Le journal du lecteur a prouvé sa valeur : plusieurs pannes de cette application n'ont été
 * comprises que là, et nulle part ailleurs. Ce qu'il fait — un objet JSON par ligne, une taille
 * bornée, un fichier qu'on lit avec `tail` et `grep` — vaut pour tout ce qu'on veut retrouver
 * après coup. Le mécanisme est donc ici, et non recopié dans chaque journal : deux rotations
 * écrites séparément finissent par ne plus tourner pareil.
 *
 * Un fichier plutôt qu'une table : il se lit sans l'application, il survit à une base refaite, et
 * il n'ajoute pas une écriture SQLite synchrone sur le chemin d'une erreur — c'est-à-dire au pire
 * moment possible.
 */

export const LOG_DIR = path.join(DATA_DIR, "logs");

/** Tourné à cette taille. Borné à dessein : un carnet, pas une archive. */
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Combien de fichiers précédents un journal garde — un par défaut, chaque journal pouvant en
 * demander davantage (`appendJsonLine(fichier, ligne, { keep })`).
 *
 * Un seul suffisait tant qu'un journal ne se remplissait qu'au rythme des spectateurs. Le banc
 * d'essai a changé l'échelle : une série complète écrit des centaines de lignes `seek` portant
 * jusqu'à 4 000 caractères de trace, et elle pouvait faire tourner `player.log` deux fois dans la
 * soirée — emportant l'historique de la veille, celui des vrais spectateurs, qui est précisément
 * ce que ce journal existe pour garder.
 */
export const DEFAULT_KEEP = 1;

/**
 * Au-delà, on borne ce qu'un appelant peut demander.
 *
 * Vingt jusqu'au 24/09/2026 ; l'administrateur a voulu une vraie base d'historique — de l'ordre du
 * gigaoctet pour l'ensemble des journaux —, ce qui fait cent vingt archives de 5 Mo pour le seul
 * lecteur. Les lecteurs de ces journaux ne relisent plus tout (voir `activity/logReader.ts` et
 * `recentPlayerLogFiles`) : garder beaucoup ne coûte que du disque.
 */
const MAX_KEEP = 250;

function keepOf(keep: number | undefined): number {
  if (keep === undefined || !Number.isFinite(keep)) return DEFAULT_KEEP;
  return Math.min(MAX_KEEP, Math.max(1, Math.floor(keep)));
}

/**
 * Le journal et ses archives, **du plus ancien au plus récent** — l'ordre dans lequel on les relit
 * pour retrouver une chronologie. Les fichiers absents sont laissés au lecteur (`readLogLines` les
 * saute) : on ne sonde pas le disque pour construire une liste de noms.
 */
export function logGenerations(file: string, keep?: number): string[] {
  const n = keepOf(keep);
  const out: string[] = [];
  for (let i = n; i >= 1; i--) out.push(`${file}.${i}`);
  out.push(file);
  return out;
}

function rotate(file: string, keep: number): void {
  try {
    if (fs.statSync(file).size < MAX_BYTES) return;
  } catch {
    // Pas encore de fichier : l'ajout qui suit le crée.
    return;
  }
  /**
   * Chaque archive glisse d'un rang, la plus ancienne écrasée par sa cadette — un renommage par
   * génération, et seulement au moment de tourner, soit une fois tous les 5 Mo : l'écriture
   * ordinaire ne paie toujours qu'un `stat`.
   *
   * Chaque renommage a sa propre garde : une archive manquante (un journal qui n'a encore tourné
   * qu'une fois) ou un renommage qui a perdu la course avec une autre écriture ne doit pas
   * empêcher les suivants, et surtout pas le dernier, celui qui libère le fichier courant.
   */
  for (let i = keep - 1; i >= 1; i--) {
    try {
      fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    } catch {
      /* rien à décaler à ce rang */
    }
  }
  try {
    fs.renameSync(file, `${file}.1`);
  } catch {
    // Un renommage qui a perdu la course avec une autre écriture : c'est l'ajout qui suit qui
    // compte, et il crée ce dont il a besoin.
  }
}

/**
 * Le journal des erreurs du serveur — ici et non dans `logger.ts` (qui le réexporte), parce que la
 * borne par compte ci-dessous y écrit ses dépassements, et que `logger.ts` importe déjà ce module.
 */
export const SERVER_LOG_FILE = path.join(LOG_DIR, "server.log");
// Soixante depuis le 24/09/2026 (≈ 300 Mo) : la même base d'historique que le lecteur. Trois avant.
export const SERVER_LOG_KEEP = 60;

/**
 * La borne d'une ligne, en octets écrits (revue de sécurité du 10/12/2026, F9/F52).
 *
 * Les appelants bornaient leurs champs en caractères — 500 par champ, 4 000 pour une trace —, et c'était
 * l'octet qu'il fallait compter : `JSON.stringify` écrit un caractère de contrôle en `\u0001`, six octets.
 * Une ligne du lecteur forgée de quarante champs de 500 `U+0001` pesait ainsi ~360 Ko, et 120 envois par
 * minute faisaient tourner les 600 Mo d'historique en un quart d'heure.
 *
 * Une ligne trop lourde est **coupée, jamais jetée** : ses chaînes les plus longues d'abord (les courtes —
 * qui, quoi, quand — restent entières), un « … » au bout, et `cutBytes` dit combien elle pesait. Sans
 * chaîne à couper (des milliers de clés), une ligne minimale garde qui et quand. Une ligne sous la borne
 * est rendue telle que `JSON.stringify` l'écrit, à l'octet près.
 *
 * Un plafond large par défaut (un mégaoctet) : le banc d'essai de l'administrateur écrit des lignes de
 * plusieurs dizaines de kilo-octets, et chaque journal ouvert aux navigateurs demande le sien, plus serré.
 */
export const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
/** Ce qu'une ligne coupée garde quand il n'y a plus rien à couper. */
const MINIMAL_FIELDS = ["timestamp", "at", "kind", "level", "scope", "event", "user", "account", "ip", "session", "itemId"] as const;
const CUT = "…";

const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");
const jsonBytes = (value: unknown) => bytesOf(JSON.stringify(value) ?? "");

/** Chaque chaîne d'une valeur, à toute profondeur (objets simples et tableaux). */
function eachString(value: unknown, visit: (s: string) => void, depth = 0): void {
  if (typeof value === "string") visit(value);
  else if (depth < 8 && value && typeof value === "object") for (const inner of Object.values(value)) eachString(inner, visit, depth + 1);
}

function mapStrings(value: unknown, map: (s: string) => string, depth = 0): unknown {
  if (typeof value === "string") return map(value);
  if (depth >= 8 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((inner) => mapStrings(inner, map, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = mapStrings(inner, map, depth + 1);
  return out;
}

/** Le plus long début de `s` qui, suivi de « … », s'écrit en `max` octets au plus (guillemets compris). */
function cutTo(s: string, max: number): string {
  let keep = s.length;
  for (;;) {
    const candidate = `${s.slice(0, keep)}${CUT}`;
    const size = jsonBytes(candidate);
    if (size <= max || keep === 0) return candidate;
    // Au prorata, puis un de moins : la longueur décroît à chaque tour, la boucle finit.
    keep = Math.max(0, Math.min(keep - 1, Math.floor((keep * max) / size) - 1));
  }
}

export function boundedJsonLine(entry: Record<string, unknown>, maxBytes: number): string {
  const text = JSON.stringify(entry);
  const size = bytesOf(text);
  if (size <= maxBytes) return text;
  const lengths: number[] = [];
  eachString(entry, (s) => lengths.push(jsonBytes(s)));
  const strings = lengths.reduce((sum, n) => sum + n, 0);
  // La place des chaînes : ce qui reste une fois le reste de la ligne compté, moins `cutBytes`.
  const room = maxBytes - (size - strings) - 40;
  if (room > lengths.length * 8) {
    // Le plafond commun le plus haut qui fait tenir la ligne : les chaînes plus courtes restent entières.
    let low = 0;
    // Une boucle et non `Math.max(...)` : des dizaines de milliers de chaînes dépasseraient la pile.
    let high = 0;
    for (const n of lengths) if (n > high) high = n;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (lengths.reduce((sum, n) => sum + Math.min(n, mid), 0) <= room) low = mid;
      else high = mid - 1;
    }
    const cap = Math.max(low, 8);
    const cut = mapStrings(entry, (s) => (jsonBytes(s) <= cap ? s : cutTo(s, cap))) as Record<string, unknown>;
    const out = JSON.stringify({ ...cut, cutBytes: size });
    if (bytesOf(out) <= maxBytes) return out;
  }
  const minimal: Record<string, unknown> = {};
  for (const key of MINIMAL_FIELDS) {
    const value = entry[key];
    if (typeof value === "number" || typeof value === "boolean") minimal[key] = value;
    else if (typeof value === "string") minimal[key] = value.length > 200 ? cutTo(value, 200) : value;
  }
  return JSON.stringify({ ...minimal, cut: "ligne trop longue", cutBytes: size });
}

/**
 * Ce qu'un compte — ou, pour une écriture anonyme, une adresse — peut écrire dans un journal par jour,
 * en octets (revue de sécurité du 10/12/2026, F9, F37, F38, F52 ; F11 et F44 par la même cause).
 *
 * Les limites par minute des routes (`writeLimits.ts`, D12) comptent des requêtes, et le budget horaire
 * du lecteur laissait passer ses lignes « essentielles » sans compter : un seul compte pouvait encore
 * faire tourner un journal borné jusqu'à en chasser l'historique de tous les autres — la séance de la
 * veille, une connexion, un téléchargement. La borne est ici, une fois, pour tous les journaux qui
 * écrivent au nom de quelqu'un : chaque appelant dit qui paie, et combien par jour.
 *
 * Elle ne vise qu'une boucle : chaque appelant la pose très au-dessus de l'usage mesuré (`player.log` :
 * 583 Ko au plus par compte et par jour au 11/12/2026, pour 16 Mo permis). Une fois franchie, ce compte
 * n'écrit plus rien dans ce journal jusqu'au lendemain — toutes ses lignes, et non les seules grosses,
 * pour ne pas laisser une séance à moitié écrite —, les autres comptes rien ne change, et
 * le dépassement se dit **une fois** dans `server.log` (`scope: "journal"`, une alarme de l'activité),
 * puis au lendemain avec le nombre de lignes tues. Ce qu'il a écrit avant reste, et rien de ce qu'il
 * écrit ne peut plus chasser l'historique des autres plus vite que ce budget.
 *
 * En mémoire, sur `globalThis` (les routes et `instrumentation.ts` ont chacun leur copie du module) :
 * un redémarrage rend le budget, ce qui ne profite qu'à qui peut redéployer.
 */
export interface LogQuota {
  /** Qui paie : un compte… */
  user?: string;
  /** … ou, pour une écriture anonyme, une adresse. */
  ip?: string | null;
  /**
   * Un budget à part pour une sorte de lignes du même journal : les erreurs d'un navigateur (`client`)
   * n'entament pas celui des lignes d'audit écrites au nom du même compte dans `server.log`.
   */
  bucket?: string;
  bytesPerDay: number;
  /**
   * Écrire aussi l'avis de dépassement dans ce journal-ci, avec ce nombre d'archives (`audit.log`,
   * remédiation P1 du 11/12/2026). Une piste d'audit dont un compte a épuisé son budget doit dire
   * elle-même où elle s'arrête pour lui : sans cela, le trou ne se lisait que dans `server.log`, que
   * les navigateurs font tourner — une ligne par compte et par jour au plus, plus le bilan du lendemain.
   */
  noticeKeep?: number;
}

const QUOTA_WINDOW_MS = 24 * 3600_000;
/**
 * Deux tables, bornées chacune, et **aucun état vivant n'en est jamais retiré** (revue R3, §3).
 *
 * Une seule table de 5 000 clés retirait, pleine, les états les plus anciens — un budget épuisé compris :
 * un compte qui avait vidé ses 16 Mo de `player.log` du jour produisait lui-même 5 000 `login-failed`
 * anonymes depuis son /64 (chaque adresse, une clé) et repartait avec un budget neuf, autant de fois
 * qu'il voulait. Désormais, pleine, une table ne fait que balayer les fenêtres échues ; s'il n'y en a
 * pas, la clé nouvelle partage une case commune (par journal et par sorte de lignes), qui a le même
 * budget — et rien de ce qui est déjà compté ne bouge.
 *
 *  - Les **comptes** : une clé par compte du foyer, journal et sorte de lignes — quelques dizaines. La
 *    borne n'est qu'un garde-fou : elle n'est jamais atteinte par des sessions réelles, et c'est elle qui
 *    garantit que les lignes `start`/`stop` d'un compte ne passent jamais par la case commune.
 *  - Les **adresses** (écritures anonymes) : regroupées par /48 en IPv6 (`rateKey`) — un abonné en reçoit
 *    souvent un entier, et chaque adresse d'un /64 était une clé neuve. Pleine (un attaquant aux milliers
 *    de /48 ou d'IPv4), les adresses nouvelles partagent un budget : une ligne anonyme de plus ou de
 *    moins, jamais le budget d'un compte.
 */
const MAX_ACCOUNT_QUOTA_KEYS = 5000;
const MAX_ANONYMOUS_QUOTA_KEYS = 2000;
const QUOTA_OVERFLOW = "\u0000débordement";
type QuotaState = { start: number; used: number; closed: boolean; dropped: number; droppedBytes: number };
type QuotaTable = { states: Map<string, QuotaState>; max: number; lastSweep: number };
type QuotaTables = { accounts: QuotaTable; anonymous: QuotaTable };
const quotaTables = (): QuotaTables =>
  ((globalThis as Record<symbol, unknown>)[Symbol.for("cine-app.logQuota.v2")] ??= {
    accounts: { states: new Map(), max: MAX_ACCOUNT_QUOTA_KEYS, lastSweep: 0 },
    anonymous: { states: new Map(), max: MAX_ANONYMOUS_QUOTA_KEYS, lastSweep: 0 },
  } satisfies QuotaTables) as QuotaTables;

/** Pour les tests. */
export function resetLogQuotas(): void {
  const tables = quotaTables();
  for (const table of [tables.accounts, tables.anonymous]) {
    table.states.clear();
    table.lastSweep = 0;
  }
}

/** Pour les tests : combien de clés chaque table garde. */
export function logQuotaSizesForTests(): { accounts: number; anonymous: number } {
  const tables = quotaTables();
  return { accounts: tables.accounts.states.size, anonymous: tables.anonymous.states.size };
}

/** Qui paie, tel que la table le range : le compte, ou l'adresse regroupée (/48 en IPv6). */
function quotaPayer(quota: LogQuota): { anonymous: boolean; id: string } {
  if (quota.user !== undefined) return { anonymous: false, id: quota.user };
  const ip = quota.ip ? rateKey(quota.ip, 48) : "?";
  // Une adresse illisible (un en-tête bricolé) ne doit pas fabriquer de clé à volonté.
  return { anonymous: true, id: ip.length <= 64 ? ip : "?" };
}

/**
 * La clé où compter : la sienne, ou la case commune quand la table est pleine de fenêtres vivantes. Le
 * balayage des fenêtres échues se fait au plus une fois par seconde : sous une rafale, la table pleine
 * n'est pas parcourue à chaque ligne.
 */
function quotaSlot(table: QuotaTable, prefix: string, id: string, now: number): string {
  const key = `${prefix}${id}`;
  if (table.states.has(key) || table.states.size < table.max) return key;
  if (now - table.lastSweep >= 1000) {
    table.lastSweep = now;
    for (const [k, s] of table.states) if (now - s.start >= QUOTA_WINDOW_MS) table.states.delete(k);
    if (table.states.size < table.max) return key;
  }
  return `${prefix}${QUOTA_OVERFLOW}`;
}

function quotaNotice(file: string, quota: LogQuota, message: string, extra: Record<string, unknown>): void {
  const entry = {
    timestamp: new Date().toISOString(),
    level: "error",
    scope: "journal",
    message,
    file: path.basename(file),
    ...(quota.user !== undefined ? { user: quota.user } : { ip: quota.ip ?? null }),
    ...(quota.bucket ? { bucket: quota.bucket } : {}),
    budgetBytes: quota.bytesPerDay,
    ...extra,
  };
  console.error(JSON.stringify(entry));
  // Sans quota : une ligne par compte et par jour au plus, par construction.
  writeLine(SERVER_LOG_FILE, JSON.stringify(entry), SERVER_LOG_KEEP);
  if (quota.noticeKeep !== undefined && file !== SERVER_LOG_FILE) writeLine(file, JSON.stringify(entry), keepOf(quota.noticeKeep));
}

/** Vrai si la ligne passe ; compte ce qu'elle coûte. */
function withinQuota(file: string, quota: LogQuota, bytes: number, now = Date.now()): boolean {
  const payer = quotaPayer(quota);
  const table = payer.anonymous ? quotaTables().anonymous : quotaTables().accounts;
  const states = table.states;
  const key = quotaSlot(table, `${file}\n${quota.bucket ?? ""}\n${payer.anonymous ? "ip:" : "u:"}`, payer.id, now);
  let state = states.get(key);
  if (state && now - state.start >= QUOTA_WINDOW_MS) {
    if (state.dropped > 0) {
      quotaNotice(file, quota, "budget de journal : lignes tues la veille", { dropped: state.dropped, droppedBytes: state.droppedBytes });
    }
    states.delete(key);
    state = undefined;
  }
  if (!state) {
    state = { start: now, used: 0, closed: false, dropped: 0, droppedBytes: 0 };
    states.set(key, state);
  }
  if (!state.closed && state.used + bytes <= quota.bytesPerDay) {
    state.used += bytes;
    return true;
  }
  if (!state.closed) {
    state.closed = true;
    quotaNotice(file, quota, "budget de journal atteint : plus rien de ce compte jusqu'au lendemain", {
      until: new Date(state.start + QUOTA_WINDOW_MS).toISOString(),
    });
  }
  state.dropped += 1;
  state.droppedBytes += bytes;
  return false;
}

function writeLine(file: string, line: string, keep: number): void {
  if (process.env.VITEST && !file.startsWith(os.tmpdir())) return;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    rotate(file, keep);
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    // Volontairement muet, et c'est le seul endroit de l'application où ça se justifie : signaler
    // qu'on n'a pas pu écrire une erreur ne peut se faire qu'en écrivant une erreur.
  }
}

export interface AppendOptions {
  keep?: number;
  /** La borne d'une ligne en octets écrits — `DEFAULT_MAX_LINE_BYTES` sans rien dire. */
  maxLineBytes?: number;
  /** Qui paie, et combien par jour — sans rien dire, une écriture du serveur lui-même, non comptée. */
  quota?: LogQuota;
}

/**
 * Ajoute un objet, sur une ligne. Ne lève pas : un disque qui refuse une note n'est pas une
 * raison d'interrompre ce qu'on était en train de faire.
 */
export function appendJsonLine(file: string, entry: Record<string, unknown>, options?: AppendOptions): void {
  /**
   * Une exécution de tests n'écrit pas dans le carnet de la production.
   *
   * La porte de vérification tourne dans un conteneur qui monte le dépôt entier, `data/` compris :
   * chaque route testée dont le double lève écrivait donc une ligne dans le vrai journal
   * d'erreurs. Cinq lignes sur quarante, relevées le 19/09/2026 — des `[vitest] No "tmdb"
   * export…` au milieu de vraies pannes.
   *
   * Ce n'est pas qu'une question de propreté. `server.log` est l'outil de diagnostic de référence
   * de ce dépôt, et il a servi deux fois aujourd'hui ; des lignes qui décrivent un double de test
   * y font perdre exactement le temps qu'il fait gagner.
   *
   * La borne est le dossier temporaire, et non l'exécution de tests elle-même : plusieurs tests
   * vérifient précisément ce qui s'écrit — la rotation, le bornage des champs, la pile sur disque
   * — et le font en pointant `DATA_DIR` vers un `mkdtemp`. Ceux-là écrivent, parce qu'ils lisent
   * ensuite. Les autres, qui ne montent rien, ne peuvent atteindre que le vrai dossier : c'est
   * exactement ce qu'on refuse. Une première version coupait tout et rendait sept tests muets.
   */
  if (process.env.VITEST && !file.startsWith(os.tmpdir())) return;
  try {
    const line = boundedJsonLine(entry, options?.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES);
    if (options?.quota && !withinQuota(file, options.quota, bytesOf(line) + 1)) return;
    writeLine(file, line, keepOf(options?.keep));
  } catch {
    // Même silence que l'écriture elle-même : une ligne qui ne se sérialise pas (une référence
    // circulaire) ne doit pas faire tomber ce qui l'écrivait.
  }
}
