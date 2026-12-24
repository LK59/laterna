import { bookAccount, rememberedBookAccount } from "@/lib/books/offlineBooks";

/**
 * Ce que le lecteur de livres envoie au serveur — la position et les signets (DECISIONS.md §127) — et
 * qui doit survivre à une absence de réseau : un livre lu hors ligne (dans le train, en avion) garde
 * sa position et ses signets, et les rend au serveur au retour.
 *
 * Une **file** dans `localStorage` (`laterna:books:outbox`), bornée : une écriture qui n'a pas abouti
 * (pas de réseau, ou une erreur 5xx — un redémarrage) y attend, et repart à la prochaine occasion — le
 * retour du réseau (`online`), l'ouverture d'un livre. Une position par livre (la dernière remplace les
 * précédentes, avec l'heure où elle a été lue : le serveur ne l'écrit pas par-dessus une plus récente) ;
 * les signets dans l'ordre. Un refus (4xx) n'est pas retenté.
 *
 * La dernière position et la liste des signets d'un livre sont aussi gardées sur l'appareil, pour
 * rouvrir un livre téléchargé sans réseau au bon endroit. Tout passe par `try` : un stockage refusé
 * (navigation privée) ne casse rien, la lecture marche, seulement sans mémoire hors ligne. Tout est rangé
 * sous `laterna:books:`, que la déconnexion efface (`signOut.ts`) — sauf les réglages du lecteur.
 *
 * Chaque écriture et chaque position gardée porte son compte (`rememberedBookAccount`), et ne vaut que pour lui.
 * Une session qui expire hors de la page n'efface rien : sur un appareil partagé, le compte suivant envoyait sous
 * son nom la lecture hors ligne du précédent, et rouvrait ses livres à la page de l'autre (24/12/2026). Une entrée
 * sans compte (gardée avant, ou faute de le connaître) est prise telle quelle : une lecture n'est jamais jetée au
 * motif qu'on ne sait pas de qui elle est.
 */

export interface ProgressBody {
  cfi: string;
  fraction: number;
  finished: boolean;
  /** L'heure de lecture (ms) — le serveur ne remplace pas une position plus récente. */
  at: number;
  /** Revenu à la page d'ouverture d'un livre pas commencé : il redevient « pas commencé ». */
  atStart?: boolean;
}

export interface BookmarkBody {
  cfi: string;
  fraction?: number;
  chapter?: string;
  excerpt?: string;
  remove?: boolean;
}

export type BookOp = ({ kind: "progress"; id: string; body: ProgressBody } | { kind: "bookmark"; id: string; body: BookmarkBody }) & { account?: string | null };

const OUTBOX = "laterna:books:outbox";
const MAX_OUTBOX = 300;
const posKey = (id: string) => `laterna:books:pos:${id}`;
const marksKey = (id: string) => `laterna:books:marks:${id}`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage refusé ou plein : sans mémoire hors ligne */
  }
}

export function outbox(): BookOp[] {
  const list = read<unknown>(OUTBOX, []);
  return Array.isArray(list) ? (list as BookOp[]) : [];
}

/** De ce compte-ci, ou de personne qu'on sache nommer. */
const isMine = (entry: { account?: string | null }, account = rememberedBookAccount()) => !entry.account || !account || entry.account === account;

/** Ce que `op` remplace : une seule position par livre, une seule intention par signet (posé puis retiré, ou l'inverse). */
const supersedes = (op: BookOp, o: BookOp) =>
  o.id === op.id && o.kind === op.kind && isMine(o) && (o.kind === "progress" || (op.kind === "bookmark" && o.body.cfi === op.body.cfi));

function enqueue(op: BookOp): void {
  const list = outbox().filter((o) => !supersedes(op, o));
  list.push({ ...op, account: rememberedBookAccount() });
  write(OUTBOX, list.slice(-MAX_OUTBOX));
}

/**
 * Ce qui attend encore et que `op` contredit s'en va avant qu'elle parte. Une écriture qui passait du premier coup ne
 * touchait pas à la file : un signet posé pendant un redémarrage du serveur puis retiré reparaissait aussitôt, et la
 * file le recréait plus tard ; dans l'autre sens, elle effaçait un signet reposé (24/12/2026).
 */
function dropSuperseded(op: BookOp): void {
  const list = outbox();
  const rest = list.filter((o) => !supersedes(op, o));
  if (rest.length !== list.length) write(OUTBOX, rest);
}

const url = (op: BookOp) => `/api/books/${op.id}/${op.kind === "progress" ? "progress" : "bookmarks"}`;

/** Le corps envoyé : une position dit aussi son âge, mesuré maintenant (`readAt` côté serveur). */
const wire = (op: BookOp) => JSON.stringify(op.kind === "progress" ? { ...op.body, ageMs: Math.max(0, Date.now() - op.body.at) } : op.body);

/**
 * `true` : le serveur a répondu (accepté ou refusé pour de bon) ; `false` : à retenter. Une session
 * expirée (401) ou une limite (429) n'est pas un refus de l'écriture : elle attend la reconnexion. Tenue
 * pour « faite » (29/10/2026), une lecture hors ligne de plusieurs jours rendue après l'expiration de la
 * session perdait toutes ses positions et tous ses signets.
 */
async function deliver(op: BookOp): Promise<{ done: boolean; response: Response | null }> {
  try {
    const res = await fetch(url(op), { method: "POST", body: wire(op), headers: { "Content-Type": "application/json" }, keepalive: true });
    if (res.status >= 500 || res.status === 401 || res.status === 429) return { done: false, response: res };
    return { done: true, response: res };
  } catch {
    return { done: false, response: null };
  }
}

/**
 * Envoie une écriture ; si elle ne passe pas, elle attend dans la file. Rend la réponse du serveur
 * quand il y en a une (les signets renvoient la liste à jour).
 */
export async function sendBookOp(op: BookOp): Promise<Response | null> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    enqueue(op);
    return null;
  }
  dropSuperseded(op);
  const { done, response } = await deliver(op);
  if (!done) enqueue(op);
  if (op.kind === "progress" && response?.ok) noteServerKnows(op.id, !op.body.atStart);
  return done ? response : null;
}

/** La page se ferme : la position part par `sendBeacon` si le réseau est là, et attend sinon. */
export function beaconProgress(id: string, body: ProgressBody): void {
  rememberPosition(id, body);
  const op: BookOp = { kind: "progress", id, body };
  if (typeof navigator === "undefined" || navigator.onLine === false || typeof navigator.sendBeacon !== "function") {
    enqueue(op);
    return;
  }
  if (!navigator.sendBeacon(url(op), new Blob([wire(op)], { type: "application/json" }))) enqueue(op);
}

let flushing: Promise<void> | null = null;

async function sendWaiting(): Promise<void> {
  const waiting = outbox();
  // Le compte de la session, demandé au serveur : celui que retient l'appareil est peut-être encore le précédent.
  const account = waiting.some((o) => o.account) ? await bookAccount() : null;
  for (const op of waiting) {
    // Celle d'un autre compte attend qu'il revienne.
    if (!isMine(op, account)) continue;
    const same = (o: BookOp) => o.kind === op.kind && o.id === op.id && JSON.stringify(o.body) === JSON.stringify(op.body);
    // Remplacée ou contredite pendant que les autres partaient.
    if (!outbox().some(same)) continue;
    const { done } = await deliver(op);
    if (!done) return;
    write(
      OUTBOX,
      outbox().filter((o) => !same(o))
    );
  }
}

/** Renvoie ce qui attend, dans l'ordre ; s'arrête au premier échec de réseau (la suite attendra encore). */
export function flushOutbox(): Promise<void> {
  // `finally` accroché à la promesse, pas dans la fonction : une file vide se finissait avant que `flushing` ne soit
  // posé, qui gardait alors pour toute la page une promesse déjà tenue — plus rien ne repartait au retour du réseau
  // (24/12/2026).
  flushing ??= sendWaiting().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** Une fois par page : la file repart au retour du réseau. */
let listening = false;
export function listenForReconnect(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("online", () => void flushOutbox());
}

/** Les écritures de signets encore en attente pour ce livre (la liste affichée en tient compte). */
export function pendingBookmarks(id: string): BookmarkBody[] {
  return outbox().flatMap((o) => (o.kind === "bookmark" && o.id === id && isMine(o) ? [o.body] : []));
}

// ─── Ce que l'appareil garde de chaque livre ────────────────────────────────────────────────

/**
 * La position gardée, avec son compte et `serverKnew` : le serveur a déjà eu une position de ce livre pour ce compte.
 * Qu'il n'en ait plus veut alors dire qu'elle a été effacée exprès (« Marquer comme non lu », ici ou sur un autre
 * appareil) ; sans cette marque, la copie de l'appareil est peut-être la seule trace d'un envoi perdu.
 */
type StoredPosition = ProgressBody & { account?: string | null; serverKnew?: boolean };

function storedPosition(id: string): StoredPosition | null {
  const p = read<StoredPosition | null>(posKey(id), null);
  return p && typeof p.cfi === "string" && typeof p.at === "number" && isMine(p) ? p : null;
}

export function rememberPosition(id: string, body: ProgressBody): void {
  write(posKey(id), { ...body, account: rememberedBookAccount(), serverKnew: storedPosition(id)?.serverKnew } satisfies StoredPosition);
}

export function rememberedPosition(id: string): ProgressBody | null {
  return storedPosition(id);
}

function noteServerKnows(id: string, serverKnew: boolean): void {
  const p = storedPosition(id);
  if (p && p.serverKnew !== serverKnew) write(posKey(id), { ...p, serverKnew });
}

/** Le livre repart de zéro : ni la position gardée, ni celle qui attendait de partir ne le ramènent où il en était. */
export function forgetPosition(id: string): void {
  try {
    localStorage.removeItem(posKey(id));
  } catch {
    /* stockage refusé : rien n'y était */
  }
  const list = outbox();
  const rest = list.filter((o) => !(o.kind === "progress" && o.id === id && isMine(o)));
  if (rest.length !== list.length) write(OUTBOX, rest);
}

/**
 * La position de l'appareil, une fois la réponse du serveur connue. Il répond n'en avoir aucune alors qu'il en avait
 * eu une, et rien n'attend de partir : elle a été effacée exprès, la copie d'ici aussi. « Marquer comme non lu »
 * rouvrait sinon le livre à l'ancienne page, que la première page tournée renvoyait au serveur (24/12/2026).
 */
export function positionAfterServer(id: string, serverHas: boolean): ProgressBody | null {
  const p = storedPosition(id);
  if (serverHas) noteServerKnows(id, true);
  else if (p?.serverKnew && !outbox().some((o) => o.kind === "progress" && o.id === id && isMine(o))) {
    forgetPosition(id);
    return null;
  }
  return p;
}

export interface StoredBookmark {
  cfi: string;
  fraction: number;
  chapter: string;
  excerpt: string;
  createdAt: number;
}

export function rememberBookmarks(id: string, list: StoredBookmark[]): void {
  write(marksKey(id), { account: rememberedBookAccount(), list });
}

export function rememberedBookmarks(id: string): StoredBookmark[] {
  // Une liste nue : gardée avant que le compte n'y soit écrit.
  const kept = read<unknown>(marksKey(id), []);
  if (Array.isArray(kept)) return kept as StoredBookmark[];
  const { account, list } = (kept ?? {}) as { account?: string | null; list?: unknown };
  return Array.isArray(list) && isMine({ account }) ? (list as StoredBookmark[]) : [];
}

/** La liste du serveur, corrigée de ce qui attend encore dans la file (ajouts et retraits pas encore partis). */
export function mergeBookmarks(server: StoredBookmark[], pending: BookmarkBody[], now = Date.now()): StoredBookmark[] {
  const byCfi = new Map(server.map((b) => [b.cfi, b]));
  for (const p of pending) {
    if (p.remove) byCfi.delete(p.cfi);
    else byCfi.set(p.cfi, { cfi: p.cfi, fraction: p.fraction ?? 0, chapter: p.chapter ?? "", excerpt: p.excerpt ?? "", createdAt: byCfi.get(p.cfi)?.createdAt ?? now });
  }
  return [...byCfi.values()].sort((a, b) => a.fraction - b.fraction || a.createdAt - b.createdAt);
}
