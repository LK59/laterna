import { readFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { catalogueMembers } from "@/lib/catalogueMembers";
import { jellyfin } from "@/lib/clients/jellyfin";
import { config } from "@/lib/config";
import { userPrefsDb } from "@/lib/db";
import { LOCALES, type Locale } from "@/lib/i18n";
import { asJellyfinWitness } from "@/lib/jellyfinBreaker";
import { logError } from "@/lib/logger";
import { taskLog } from "@/lib/taskLog";
import { ensureTrailer, trailerGone } from "@/lib/trailers/download";
import { TRAILERS_DIR } from "@/lib/trailers/files";
import { trailerKeyOf } from "@/lib/trailers/resolve";
import { trailerSubtitleLanguage } from "@/lib/trailers/subtitleLanguage";
import { trailerSubtitles, trailerSubtitlesOn } from "@/lib/trailers/subtitles";

/**
 * La bande-annonce d'un film ou d'une série qui vient d'arriver, prise tout de suite (DECISIONS.md §218) :
 * la première personne à ouvrir le titre ne l'attend plus.
 *
 * **Seulement ce qui arrive.** Le premier passage retient ce qui est déjà là sans rien demander : allumer
 * l'option ne doit pas faire venir la bibliothèque entière. La liste est écrite sur le disque, pour qu'un titre
 * arrivé pendant un redémarrage soit pris quand même ; l'option coupée, elle est oubliée, et l'allumer de
 * nouveau repart de ce qui est là à ce moment.
 */
export const ARRIVALS_FILE = join(TRAILERS_DIR, "arrivals.json");
const EVERY_MS = 5 * 60_000;
/**
 * Plus d'arrivées d'un coup que cela n'est pas un téléchargement qui finit : un disque remonté, une bibliothèque
 * ajoutée. Retenues sans rien demander — YouTube refuse vite qui lui en demande des centaines.
 */
export const MAX_ARRIVALS = 25;
/** Un titre sans bande-annonce encore, ou un refus de YouTube : on repasse, puis on laisse à la première ouverture. */
const RETRY_AFTER_MS = [15 * 60_000, 3 * 3_600_000, 24 * 3_600_000];

type Kind = "movie" | "series";
interface Pending {
  type: Kind;
  tmdbId: number;
  tries: number;
  nextAt: number;
}
interface State {
  known: string[];
  pending: Pending[];
}

async function readState(): Promise<State | null> {
  try {
    const state = JSON.parse(await readFile(ARRIVALS_FILE, "utf8")) as State;
    return Array.isArray(state.known) && Array.isArray(state.pending) ? state : null;
  } catch {
    return null;
  }
}

async function writeState(state: State): Promise<void> {
  await mkdir(TRAILERS_DIR, { recursive: true });
  await writeFile(`${ARRIVALS_FILE}.new`, JSON.stringify(state));
  await rename(`${ARRIVALS_FILE}.new`, ARRIVALS_FILE);
}

/** Les langues du foyer : la vidéo est la même pour toutes, sauf sans version originale ni anglaise (`pickTrailer`). */
function householdLocales(): Locale[] {
  const used = new Set([config.app.language, ...userPrefsDb.langsInUse()]);
  return LOCALES.filter((locale) => used.has(locale));
}

/** Les langues où quelqu'un, dans le foyer, lirait ses sous-titres. */
async function subtitleLanguages(): Promise<string[]> {
  const users = (await jellyfin.getUsers()).filter((user) => !user.Policy?.IsDisabled);
  const languages = users.map((user) => trailerSubtitleLanguage(user.Configuration, userPrefsDb.getLang(user.Id, config.app.language)));
  return [...new Set(languages)].filter((language): language is string => language !== null);
}

/** Vrai quand il n'y a plus rien à attendre pour ce titre. */
async function fetchTitle({ type, tmdbId }: Pending): Promise<boolean> {
  const found = await Promise.all(householdLocales().map((locale) => trailerKeyOf(tmdbId, type, locale)));
  const keys = [...new Set(found)].filter((key): key is string => key !== null);
  let settled = keys.length > 0;
  // L'une après l'autre : la seconde place reste à qui regarde.
  for (const key of keys) {
    const ready = await ensureTrailer(key, new AbortController().signal);
    if (!ready && !trailerGone(key)) settled = false;
    // Et ses sous-titres par l'IA, tout de suite aussi. Leur échec ne redemande pas la vidéo : ils se refont à l'ouverture.
    if (ready && trailerSubtitlesOn()) for (const language of await subtitleLanguages().catch(() => [])) await trailerSubtitles(key, language);
  }
  return settled;
}

/** Un passage. Exporté pour les tests ; les passages ne se chevauchent pas (`startTrailerArrivals`). */
export async function checkArrivals(now = Date.now()): Promise<void> {
  if (!config.trailers.enabled || !config.trailers.onArrival) {
    await rm(ARRIVALS_FILE, { force: true });
    return;
  }
  const catalogue = await catalogueMembers();
  // Un service qui ne répond pas ferait passer ses titres pour partis, puis pour arrivés.
  if (!catalogue.complete) return;
  const here = new Map<string, { type: Kind; tmdbId: number }>();
  for (const { type, tmdbId } of catalogue.byJellyfinId.values()) if (tmdbId) here.set(`${type}:${tmdbId}`, { type, tmdbId });

  const state = await readState();
  if (!state) return writeState({ known: [...here.keys()], pending: [] });
  const known = new Set(state.known);
  const arrived = [...here].filter(([id]) => !known.has(id)).map(([, title]) => title);
  const pending = state.pending.filter(({ type, tmdbId }) => here.has(`${type}:${tmdbId}`));
  if (arrived.length > MAX_ARRIVALS) taskLog("trailers", "arrivées trop nombreuses, bandes-annonces à la demande", { titres: arrived.length });
  else pending.push(...arrived.map((title) => ({ ...title, tries: 0, nextAt: now })));

  const next: State = { known: [...here.keys()], pending };
  if (arrived.length > 0 || here.size !== known.size || pending.length !== state.pending.length) await writeState(next);
  for (const title of pending.filter(({ nextAt }) => nextAt <= now)) {
    const done = await fetchTitle(title).catch(() => false);
    const wait = RETRY_AFTER_MS[title.tries];
    if (done || wait === undefined) next.pending = next.pending.filter((other) => other !== title);
    else Object.assign(title, { tries: title.tries + 1, nextAt: now + wait });
    await writeState(next);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startTrailerArrivals(): void {
  if (timer) return;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    // En témoin : personne n'attend cette réponse, un Jellyfin occupé ne doit pas passer pour en panne (§92).
    void asJellyfinWitness(() => checkArrivals())
      .catch((error: unknown) => logError("trailers-arrivals", error))
      .finally(() => {
        running = false;
      });
  };
  setTimeout(tick, 120_000).unref?.();
  timer = setInterval(tick, EVERY_MS);
  timer.unref?.();
}
