/**
 * Les appareils d'un lien de partage que le serveur a vus lire — d'après ce qu'il leur a **servi**, pas
 * d'après ce qu'ils disent (revue de sécurité du 10/12/2026, F33, F57, F30).
 *
 * La limite de lectures d'un lien (§112, trois par défaut) ne comptait que les appareils qui envoient
 * leur battement de lecture — une requête facultative, que le lecteur de l'application envoie mais
 * qu'un lecteur vidéo ordinaire, ou une page dont on bloque `/api/jellyfin/playback/progress`,
 * n'envoie jamais. Chaque nouvel appareil voyait alors zéro autre lecture et passait : le titre
 * pouvait se redistribuer sans borne. Et le relais ne la vérifiait que sur le fichier lu par plages,
 * jamais sur une liste ou un segment HLS demandés sans passer par la négociation.
 *
 * Chaque requête d'octets d'un titre — fichier, maître, variante, segment, par le cookie ou par le
 * laissez-passer d'un téléviseur — note ici l'appareil (`jti`) sous son lien ; un appareil compte tant
 * que sa dernière requête a moins de `LEASE_MS`. Le compte de `shareStreamRefusal` réunit ces appareils
 * et ceux dont le battement dit qu'ils jouent : un lecteur légitime est dans les deux, un client qui se
 * tait est dans le premier.
 *
 * Une minute : le lecteur natif lit par rafales (`MemoryReserve`) et peut se taire plus longtemps en
 * pleine lecture, mais son battement (toutes les 30 s) le compte alors ; la fenêtre ne sert qu'à voir
 * les clients qui ne battent pas, et ceux-là demandent des octets sans cesse pour lire.
 *
 * Sur `globalThis`, comme la présence : la route et le proxy peuvent exister en plusieurs copies.
 */

export const LEASE_MS = 60_000;
/** Au plus tant d'appareils suivis par lien, et tant de liens : la mémoire reste bornée quoi qu'on envoie. */
const MAX_DEVICES_PER_SHARE = 200;
const MAX_SHARES = 2_000;

type Leases = Map<string, Map<string, number>>;

const KEY = Symbol.for("cine-app.shareStreamLeases");

function leases(): Leases {
  const holder = globalThis as unknown as Record<symbol, Leases | undefined>;
  return (holder[KEY] ??= new Map());
}

function prune(devices: Map<string, number>, now: number): void {
  for (const [jti, at] of devices) if (now - at >= LEASE_MS) devices.delete(jti);
}

/** Cet appareil vient de recevoir des octets du titre de ce lien. */
export function noteShareStream(shareId: string, jti: string, now = Date.now()): void {
  if (!shareId || !jti) return;
  const all = leases();
  const devices = all.get(shareId) ?? new Map<string, number>();
  prune(devices, now);
  devices.delete(jti);
  devices.set(jti, now);
  while (devices.size > MAX_DEVICES_PER_SHARE) {
    const oldest = devices.keys().next().value;
    if (oldest === undefined) break;
    devices.delete(oldest);
  }
  all.delete(shareId);
  all.set(shareId, devices);
  while (all.size > MAX_SHARES) {
    const oldest = all.keys().next().value;
    if (oldest === undefined) break;
    all.delete(oldest);
  }
}

/** Cet appareil lit-il déjà ce lien (une requête servie il y a moins de `LEASE_MS`) ? */
export function hasShareStream(shareId: string, jti: string, now = Date.now()): boolean {
  const at = leases().get(shareId)?.get(jti);
  return at !== undefined && now - at < LEASE_MS;
}

/** Les appareils de ce lien servis il y a moins de `LEASE_MS`. */
export function shareStreamDevices(shareId: string, now = Date.now()): string[] {
  const devices = leases().get(shareId);
  if (!devices) return [];
  prune(devices, now);
  return [...devices.keys()];
}

/** Pour les tests. */
export function resetShareStreams(): void {
  leases().clear();
}
