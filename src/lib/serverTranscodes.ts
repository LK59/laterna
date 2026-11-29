// Le dernier transcodage Jellyfin ouvert par la route de démarrage, par compte, connexion et titre — pour
// l'arrêter quand la même connexion en redemande un pour le même titre.
//
// Pourquoi (29/11/2026) : un film 4K HDR diffusé en AirPlay — converti en SDR par le serveur, à peine
// plus vite que le temps réel — a perdu sa route sans fil ; le spectateur a relancé une dizaine de fois
// en cinq minutes, et l'échelle de repli du lecteur serveur relance elle aussi (paliers, `retry-reload`).
// Chaque essai ouvrait un transcodage neuf, et Jellyfin n'arrête l'ancien qu'après une à deux minutes
// sans requête : jusqu'à cinq ffmpeg 4K ont tourné ensemble, chacun tombé entre 0,1× et 0,4× du temps
// réel, et plus aucune liste n'arrivait à temps (« élément : code 4 » en deux secondes, à chaque essai).
//
// Une connexion (le `jti` de la session) est un appareil, et un appareil lit un titre à la fois : le
// transcodage précédent du même titre est abandonné dès qu'un nouveau est négocié. Jamais celui d'un
// autre titre (l'épisode suivant, préparé pendant que l'autre finit), d'une autre connexion ou d'un
// autre compte. Les préchauffages (§78) n'entrent pas ici : ils tournent *pendant* la lecture qu'ils
// remplaceront, et ont leur propre registre (`prewarmSessions.ts`).
//
// En mémoire, borné et oublié seul : un redémarrage les oublie, et Jellyfin arrête de lui-même, plus
// tard, un transcodage que personne ne lit — la situation d'avant.

const KEEP_MS = 6 * 60 * 60_000;
const MAX = 500;

export interface TrackedTranscode {
  deviceId: string;
  playSessionId: string;
}

const transcodes = new Map<string, TrackedTranscode & { at: number }>();

const keyOf = (jfId: string, jti: string, itemId: string) => `${jfId}\n${jti}\n${itemId}`;

/**
 * Retient le transcodage que cette connexion vient d'ouvrir pour ce titre, et rend celui qu'il remplace
 * — à arrêter — s'il y en avait un autre. `null` : rien à arrêter.
 */
export function replaceServerTranscode(
  jfId: string,
  jti: string,
  itemId: string,
  next: TrackedTranscode,
  now = Date.now()
): TrackedTranscode | null {
  for (const [key, entry] of transcodes) {
    if (now - entry.at > KEEP_MS || transcodes.size >= MAX) transcodes.delete(key);
    else break;
  }
  const key = keyOf(jfId, jti, itemId);
  const previous = transcodes.get(key);
  // Réinséré pour garder l'ordre d'âge que le balayage ci-dessus suppose.
  transcodes.delete(key);
  transcodes.set(key, { ...next, at: now });
  if (!previous || now - previous.at > KEEP_MS) return null;
  if (previous.playSessionId === next.playSessionId && previous.deviceId === next.deviceId) return null;
  return { deviceId: previous.deviceId, playSessionId: previous.playSessionId };
}

/** Pour les tests. */
export function forgetServerTranscodes(): void {
  transcodes.clear();
}
