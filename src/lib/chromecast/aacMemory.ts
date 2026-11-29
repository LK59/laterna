// Les téléviseurs Chromecast qui n'ont montré une image qu'avec le son ré-encodé en AAC stéréo — gardés
// sur l'appareil, par nom de récepteur, pour charger directement en AAC la fois suivante.
//
// Pourquoi (29/11/2026) : un Chromecast qui ne décode pas l'E-AC3 accepte le chargement, puis reste
// noir ; le lecteur attend `CAST_NO_PICTURE_MS` (25 s) avant de relancer le son en AAC, et la relance
// marche. Ce palier n'était retenu que pour la séance : chaque épisode d'une série regardée sur ce
// téléviseur recommençait par 25 s d'écran noir. Le kit ne dit pas quels sons un récepteur décode
// (`ChromecastPlayer`) ; ce qu'il a fait la dernière fois est la meilleure réponse qu'on ait.
//
// Un récepteur reconnu par son nom : deux téléviseurs du même nom partagent le souvenir, au prix d'un
// son stéréo de trop sur l'un d'eux. Oublié après `KEEP_MS` sans usage, pour qu'un récepteur mis à jour
// retrouve un jour le son d'origine. Le stockage peut manquer (navigation privée) : tout y est gardé.

const KEY = "cine:cast-aac";
const KEEP_MS = 60 * 24 * 60 * 60_000;
const MAX = 20;

function read(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === "number"));
  } catch {
    return {};
  }
}

function write(entries: Record<string, number>, now: number): void {
  const kept = Object.entries(entries)
    .filter(([, at]) => now - at <= KEEP_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Stockage indisponible : la séance garde le palier, comme avant.
  }
}

/** Ce récepteur a-t-il eu besoin du son en AAC récemment ? Un usage rafraîchit le souvenir. */
export function castNeedsAac(device: string | null, now = Date.now()): boolean {
  if (!device) return false;
  const entries = read();
  const at = entries[device];
  if (at === undefined || now - at > KEEP_MS) return false;
  entries[device] = now;
  write(entries, now);
  return true;
}

/** Ce récepteur vient de montrer une image avec le son en AAC, après être resté noir sans. */
export function rememberCastNeedsAac(device: string | null, now = Date.now()): void {
  if (!device) return;
  const entries = read();
  entries[device] = now;
  write(entries, now);
}
