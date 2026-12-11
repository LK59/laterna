// Les envois de signalements en cours : combien de corps se lisent à la fois, et combien d'images
// sont promises sans être encore rangées en base (audit de sécurité du 10/12/2026).
//
// Deux défauts d'une même cause — ce qui se décide avant un `await` et s'écrit après :
//
//  - **La mémoire (F6, F85).** `req.formData()` garde le corps entier, jusqu'à 100 Mo, puis `sharp`
//    décode chaque image. Rien ne bornait combien de ces lectures un compte lançait à la fois : un
//    compte ordinaire, vingt POST de 95 Mo en parallèle, et le conteneur de 2 Go tombait (mesuré par
//    l'audit A2 du 29/09/2026, qui avait sorti ces routes du proxy sans borner leur nombre). Une
//    place est prise **avant** de lire le corps et rendue à la fin de la requête, images converties :
//    deux par compte, quatre pour toute l'installation. Au-delà, 429 `busy`, corps non lu.
//    L'écran n'envoie qu'un formulaire à la fois (`busy` dans `ReportWizard`) ; deux places laissent
//    passer le brouillon envoyé depuis deux appareils au même instant (« deux envois simultanés du
//    même brouillon », reports.test.ts). Quatre corps au plus, c'est ~1 Go au pire avec leurs copies
//    et un décodage chacun — sous les 2 Go du conteneur.
//
//  - **Les plafonds (F19, F34, F58).** `imageQuota` et le plafond par signalement comptaient les
//    lignes de `report_images`, posées seulement à la fin de chaque `saveReportImage`, après `sharp` :
//    des envois parallèles lisaient tous le même compte et passaient tous. Les images sont maintenant
//    **réservées** au contrôle, dans le même pas synchrone (`claimReportImages`, reports.ts), et
//    comptées avec celles de la base jusqu'à ce que leur ligne existe ; une réservation non tenue
//    (refus, erreur, brouillon supprimé en route) est rendue dans un `finally`.
//
// L'état vit sur `globalThis`, comme le frein du passage : une copie du module par point d'entrée
// compterait à part (CLAUDE.md, « The cache's state lives on globalThis »).

export const REPORT_UPLOADS_PER_ACCOUNT = 2;
export const REPORT_UPLOADS_TOTAL = 4;

interface State {
  /** Corps en lecture, par compte (`Who.userId`). */
  slots: Map<string, number>;
  total: number;
  /** Images réservées et pas encore rangées, par clé (`compte:<id>`, `signalement:<id>`). */
  pending: Map<string, number>;
}

const KEY = Symbol.for("cine-app.reportUploads");
function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[KEY] ??= { slots: new Map(), total: 0, pending: new Map() });
}

export interface UploadSlot {
  release(): void;
}

/** Une place pour lire un corps, ou `null` : le compte, ou l'installation, en lit déjà assez. */
export function takeUploadSlot(userId: string): UploadSlot | null {
  const s = state();
  const mine = s.slots.get(userId) ?? 0;
  if (mine >= REPORT_UPLOADS_PER_ACCOUNT || s.total >= REPORT_UPLOADS_TOTAL) return null;
  s.slots.set(userId, mine + 1);
  s.total += 1;
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const left = (s.slots.get(userId) ?? 1) - 1;
      if (left > 0) s.slots.set(userId, left);
      else s.slots.delete(userId);
      s.total = Math.max(0, s.total - 1);
    },
  };
}

export const accountPendingKey = (userId: string) => `compte:${userId}`;
export const reportPendingKey = (reportId: number) => `signalement:${reportId}`;

/** Les images promises sous cette clé et pas encore en base. */
export function pendingImages(key: string): number {
  return state().pending.get(key) ?? 0;
}

export interface ImageReservation {
  /** Une image vient d'être rangée en base (`addImage`) : elle compte désormais là, plus ici. */
  stored(): void;
  /** Ce qui reste de la réservation est rendu — à appeler dans un `finally`. */
  release(): void;
}

/** Réserve `count` images sous ces clés. À n'appeler que dans le pas synchrone du contrôle. */
export function reserveImages(keys: readonly string[], count: number): ImageReservation {
  const s = state();
  let left = count;
  const add = (n: number) => {
    for (const key of keys) {
      const next = (s.pending.get(key) ?? 0) + n;
      if (next > 0) s.pending.set(key, next);
      else s.pending.delete(key);
    }
  };
  if (left > 0) add(left);
  return {
    stored() {
      if (left <= 0) return;
      left -= 1;
      add(-1);
    },
    release() {
      if (left <= 0) return;
      add(-left);
      left = 0;
    },
  };
}

/** Pour les tests. */
export function resetReportUploads(): void {
  const s = state();
  s.slots.clear();
  s.total = 0;
  s.pending.clear();
}
