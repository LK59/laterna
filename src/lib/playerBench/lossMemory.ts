/**
 * Ce que les simulations de perte gardent sur l'appareil : le repos après une vraie perte, le tirage des
 * bras, et le repère d'un essai en cours — une page que le navigateur a fermée n'a rien pu envoyer, et
 * c'est justement un résultat.
 */
const REST_KEY = "cine:lab:perte-repos";
const ARMS_KEY = "cine:lab:perte-bras";
const RUNNING_KEY = "cine:lab:perte-encours";

/** Le repos après une perte réelle : WebKit ferme toutes les pages à la troisième mort en trente secondes. */
export const REST_AFTER_LOSS_MS = 35_000;

export interface RunningTrial {
  runId: string;
  itemId: string;
  title: string;
  scenario: string;
  startedAt: number;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage refusé : l'essai se fait sans mémoire */
  }
}

export function noteRealLoss(now = Date.now()): void {
  write(REST_KEY, now + REST_AFTER_LOSS_MS);
}

/** Le repos qui reste, en millisecondes ; jamais plus que le repos entier, même l'horloge reculée. */
export function restLeft(now = Date.now()): number {
  const until = read<number>(REST_KEY);
  return typeof until === "number" ? Math.min(REST_AFTER_LOSS_MS, Math.max(0, until - now)) : 0;
}

/**
 * Le bras du prochain essai, par blocs de deux : l'un puis l'autre, dans un ordre tiré au sort. Deux bras
 * restent ainsi en nombre égal sans que l'ordre se devine.
 */
export function nextArm<T extends string>(name: string, arms: readonly [T, T], random: () => number = Math.random): T {
  const all = read<Record<string, string>>(ARMS_KEY) ?? {};
  const waiting = arms.find((arm) => arm === all[name]);
  const arm = waiting ?? (random() < 0.5 ? arms[0] : arms[1]);
  if (waiting) delete all[name];
  else all[name] = arm === arms[0] ? arms[1] : arms[0];
  write(ARMS_KEY, all);
  return arm;
}

export function markRunning(trial: RunningTrial): void {
  write(RUNNING_KEY, trial);
}

export function clearRunning(): void {
  write(RUNNING_KEY, null);
}

/** Un essai commencé et jamais fini : la page a été fermée sous lui. Rendu une seule fois. */
export function takeInterrupted(now = Date.now()): RunningTrial | null {
  const trial = read<RunningTrial>(RUNNING_KEY);
  if (!trial || typeof trial.runId !== "string") return null;
  clearRunning();
  return now - trial.startedAt < 24 * 3600_000 ? trial : null;
}
