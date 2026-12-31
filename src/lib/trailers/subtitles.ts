import { aiBudgetReached, featureComplete, featureProviderReady } from "@/lib/aiFeatures";
import { config } from "@/lib/config";
import { ProviderError } from "@/lib/subtitleGen/providers";
import { englishName } from "@/lib/subtitleGen/languages";
import { DATA_RULE, LINE_BREAK, oneLine } from "@/lib/subtitleGen/prompts";
import { taskError, taskLog } from "@/lib/taskLog";
import { fetchCaptions, type Captions, type Fragment } from "@/lib/trailers/captions";
import { TrailerFailure } from "@/lib/trailers/download";
import { readCues, TRAILER_KEY, writeCues, type TrailerCue } from "@/lib/trailers/files";

/**
 * Les sous-titres d'une bande-annonce dans la langue d'un compte (DECISIONS.md §218) : ceux de YouTube, nettoyés
 * et traduits par l'IA en un seul appel, gardés à côté de la vidéo.
 *
 * **Jamais sans l'IA**, même quand la langue est déjà la bonne : bruitages, noms de personnages, lignes coupées
 * au milieu d'une phrase — tels quels, ils ne valent pas d'être montrés. Un résultat par vidéo et par langue,
 * payé une fois pour tout le foyer (moins d'un centième de dollar).
 */
const MAX_ACTIVE = 4;
const RETRY_MS = 10 * 60_000;
/** Une réponse mal formée l'est rarement deux fois de suite : inutile d'en priver longtemps qui regarde. */
const RETRY_UNREADABLE_MS = 60_000;

/** L'IA a répondu, mais trop peu de lignes se rattachent au texte. Le message ne dit que des nombres. */
class Unreadable extends Error {}

interface Shared {
  jobs: Map<string, Promise<TrailerCue[]>>;
  failures: Map<string, number>;
}
const KEY = Symbol.for("cine-app.trailerSubtitles");
const shared: Shared = ((globalThis as unknown as Record<symbol, Shared | undefined>)[KEY] ??= { jobs: new Map(), failures: new Map() });

export const trailerSubtitlesOn = (): boolean => config.trailers.enabled && config.trailers.subtitles;

/**
 * Les répliques, prêtes à afficher ; `[]` s'il n'y en a pas, ou pas encore. `allowed` est demandé juste avant
 * l'appel payant : la borne journalière du compte.
 */
export async function trailerSubtitles(key: string, language: string, allowed: () => boolean = () => true): Promise<TrailerCue[]> {
  if (!trailerSubtitlesOn() || !TRAILER_KEY.test(key)) return [];
  const known = await readCues(key, language);
  if (known) return known;
  const id = `${key}.${language}`;
  const running = shared.jobs.get(id);
  if (running) return running;
  for (const [other, until] of shared.failures) if (until <= Date.now()) shared.failures.delete(other);
  if (shared.failures.has(id) || shared.jobs.size >= MAX_ACTIVE || !featureProviderReady() || aiBudgetReached()) return [];
  const job = prepare(key, language, allowed)
    .catch((error: unknown) => {
      shared.failures.set(id, Date.now() + (error instanceof Unreadable ? RETRY_UNREADABLE_MS : RETRY_MS));
      const reason = error instanceof Unreadable ? error.message : error instanceof TrailerFailure ? error.reason : error instanceof ProviderError ? error.kind : "failed";
      taskError("trailers", "sous-titres impossibles", { clé: key, langue: language, raison: reason });
      return [];
    })
    .finally(() => shared.jobs.delete(id));
  shared.jobs.set(id, job);
  return job;
}

async function prepare(key: string, language: string, allowed: () => boolean): Promise<TrailerCue[]> {
  const started = Date.now();
  const captions = await fetchCaptions(key, language);
  // Rien que des bruitages : pas un mot à montrer, et rien à payer.
  if (!captions || spokenIds(captions.fragments).length === 0) {
    await writeCues(key, language, []);
    return [];
  }
  if (!allowed()) return [];
  const cues = await rewrite(captions, language);
  await writeCues(key, language, cues);
  taskLog("trailers", "sous-titres prêts", {
    clé: key, langue: language, source: captions.automatic ? "entendus" : "écrits", répliques: cues.length, secondes: (Date.now() - started) / 1000,
  });
  return cues;
}

/**
 * Deux essais au plus. Presque tout le texte, et la première réponse suffit ; sinon la seconde, puis la moins
 * mauvaise des deux si elle en garde la moitié.
 */
async function rewrite(captions: Captions, language: string): Promise<TrailerCue[]> {
  const call = {
    system: rewriteSystem(captions, language),
    stable: [],
    cache: false,
    user: captions.fragments.map(({ text }, i, all) => `${i > 0 && pauseBefore(all, i) ? `${PAUSE}\n` : ""}${i}|${oneLine(text)}`).join("\n"),
    schemaName: "trailer_subtitles",
    // La réflexion que certains modèles gardent même au plus bas compte dedans.
    maxOutputTokens: 12_000,
  };
  let best: Reading = { cues: [], share: 0 };
  for (let attempt = 0; attempt < 2 && best.share < GOOD_SHARE; attempt++) {
    const reading = readReply((await featureComplete(call, "trailers")).text, captions.fragments);
    if (reading.share > best.share) best = reading;
  }
  if (best.share < LEAST_SHARE) throw new Unreadable(`illisible, ${Math.round(best.share * 100)} % du texte`);
  return best.cues;
}

export function rewriteSystem({ automatic, language: source }: Captions, language: string): string {
  const target = englishName(language);
  const same = source === language;
  return [
    `You prepare the subtitles of a film or series trailer in ${target}.`,
    DATA_RULE,
    `The user message is the trailer's caption file${source ? `, in ${englishName(source)}` : ""}: one "id|text" line per fragment, in order of time. A "${PAUSE}" line marks a silence.`,
    automatic
      ? "It comes from speech recognition: fragments are cut at arbitrary points, punctuation and capitals are missing, and some words are misheard. Work out the real sentences and fix obvious mishearings from context."
      : "It was written by the publisher, but may be badly cut or meant for the hearing-impaired.",
    `Write clean subtitles from it${same ? ", keeping the original wording" : `, translated into natural, idiomatic ${target}: concise and faithful to meaning and tone, not word for word, in the standard, region-neutral variety`}.`,
    'Output one line per subtitle, in the form "first-last|text", where first and last are the ids of the first and last fragments it covers ("5-5|text" for a single one). Keep them in order, never overlapping.',
    "A subtitle is one sentence or one natural part of it, said by one person. Join fragments that belong together and never end a subtitle in the middle of a phrase; a subtitle never spans a silence or two different speakers.",
    `At most two lines of about 42 characters, balanced, with "${LINE_BREAK}" between them. If a sentence is longer, spread it over several subtitles.`,
    "Leave out everything that is not speech: sound descriptions, music notes, song lyrics, speaker names and labels, >> marks. Skip those fragments.",
    "Use correct punctuation and capitals. Keep names of people, places and films as they are, unless they have an official translation.",
    "Your whole reply is those lines and nothing else: no comments, no notes.",
  ].join("\n");
}

/** Un silence qui sépare deux répliques, en secondes, et la ligne qui le dit à l'IA. */
const PAUSE_SECONDS = 1;
const PAUSE = "---";
const pauseBefore = (fragments: readonly Fragment[], i: number) => fragments[i].start - fragments[i - 1].end >= PAUSE_SECONDS;

/** Les morceaux où quelqu'un parle : ni crochets, ni notes de musique, ni nom de personnage seul. */
function spokenIds(fragments: readonly Fragment[]): number[] {
  return fragments.flatMap(({ text }, i) => (/\p{L}/u.test(text.replace(/\[[^\]]{0,200}\]|\([^)]{0,200}\)|♪[^♪]{0,300}♪?/gu, "")) ? [i] : []));
}

const LINE = /^\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?\s*\|(.*)$/;
const MIN_SECONDS = 1;
const MAX_SECONDS = 7;
const MAX_CHARS = 90;

/** La part du texte dit qu'une réponse reprend : de quoi s'en contenter, et de quoi la montrer faute de mieux. */
const GOOD_SHARE = 0.8;
const LEAST_SHARE = 0.5;
interface Reading {
  cues: TrailerCue[];
  share: number;
}

/**
 * Les lignes d'une réponse, rattachées aux morceaux qu'elles citent. Une ligne mal numérotée ne coûte plus toute la
 * réponse (31/12/2026) : l'IA cite deux fois un morceau où deux personnes parlent, ou reprend la fin de la ligne
 * d'avant. Citer le même morceau continue la réplique, empiéter la raccourcit ; revenir en arrière, ou citer un
 * morceau qui n'existe pas, l'écarte — mal placée, elle se verrait à l'écran.
 */
function placedLines(reply: string, count: number): { first: number; last: number; text: string }[] {
  const lines: { first: number; last: number; text: string }[] = [];
  for (const raw of reply.split("\n")) {
    const match = LINE.exec(raw);
    const text = match?.[3].trim();
    if (!match || !text) continue;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    const before = lines.at(-1);
    if (last < first || last >= count || (before && first < before.first)) continue;
    if (before && last <= before.last) before.text += ` ${LINE_BREAK} ${text}`;
    else lines.push({ first: Math.max(first, (before?.last ?? -1) + 1), last, text });
  }
  return lines;
}

/** La réponse, remise à l'heure par les morceaux qu'elle cite, et la part du texte qu'elle reprend. */
export function readReply(reply: string, fragments: readonly Fragment[]): Reading {
  const cues: TrailerCue[] = [];
  const covered = new Set<number>();
  for (const { first, last, text } of placedLines(reply, fragments.length)) {
    for (let i = first; i <= last; i++) covered.add(i);
    for (const part of atSilences(text, fragments.slice(first, last + 1))) {
      const pieces = split(part.text.split(/\s+\/\s+/).join(" ").trim());
      const letters = pieces.join("").length;
      const seconds = Math.min(part.end - part.start, MAX_SECONDS * pieces.length);
      let { start } = part;
      for (const piece of pieces) {
        const end = start + (seconds * piece.length) / letters;
        cues.push({ start, end, text: twoLines(pieces.length === 1 ? part.text : piece) });
        start = end;
      }
    }
  }
  const spoken = spokenIds(fragments);
  return {
    share: spoken.length === 0 ? 0 : spoken.filter((i) => covered.has(i)).length / spoken.length,
    cues: cues.map((cue, i) => ({
      ...cue,
      // Le temps d'être lue, jamais par-dessus la suivante.
      end: Math.min(Math.max(cue.end, cue.start + MIN_SECONDS), cue.start + MAX_SECONDS, cues[i + 1]?.start ?? Infinity),
    })),
  };
}

/**
 * Une réplique à cheval sur un silence montrerait sa fin des secondes trop tôt, et l'IA en fait malgré la consigne :
 * coupée ici, à la fin de phrase la plus proche de la place du silence. Une phrase dite en deux fois reste entière.
 */
function atSilences(text: string, spoken: readonly Fragment[]): Fragment[] {
  const whole = { start: spoken[0].start, end: Math.max(...spoken.map((f) => f.end)), text };
  const cut = spoken.findIndex((_, i) => i > 0 && pauseBefore(spoken, i));
  const ends = [...text.matchAll(/[.?!…]["”»]?\s+(?:\/\s+)?(?=\S)/g)].map((m) => m.index + m[0].length);
  if (cut < 0 || ends.length === 0) return [whole];
  const length = (list: readonly Fragment[]) => list.reduce((sum, f) => sum + f.text.length, 0);
  const place = (text.length * length(spoken.slice(0, cut))) / length(spoken);
  const at = ends.reduce((best, end) => (Math.abs(end - place) < Math.abs(best - place) ? end : best));
  return [
    { start: whole.start, end: Math.max(...spoken.slice(0, cut).map((f) => f.end)), text: text.slice(0, at).replace(/\s+\/?\s*$/, "") },
    ...atSilences(text.slice(at), spoken.slice(cut)),
  ];
}

/** Trop long pour deux lignes : montré en plusieurs fois, coupé de préférence après une phrase, sinon une virgule. */
function split(text: string): string[] {
  if (text.length <= MAX_CHARS) return text ? [text] : [];
  const cuts = [...text.matchAll(/ /g)].map(({ index }) => ({
    index,
    cost: Math.abs(index - text.length / 2) + (/[.?!…]$/.test(text.slice(0, index)) ? 0 : /[,;:]$/.test(text.slice(0, index)) ? 15 : 30),
  }));
  if (cuts.length === 0) return [text];
  const { index } = cuts.reduce((best, cut) => (cut.cost < best.cost ? cut : best));
  return [...split(text.slice(0, index)), ...split(text.slice(index + 1))];
}

/** Deux lignes au plus, coupées près du milieu quand le modèle en a trop fait, ou une trop longue. */
function twoLines(raw: string): string {
  const lines = raw.split(/\s+\/\s+/).map((line) => line.trim()).filter(Boolean);
  const text = lines.join(" ");
  if (lines.length <= 2 && lines.every((line) => line.length <= 50)) return lines.join("\n");
  if (text.length <= 42) return text;
  const middle = text.length / 2;
  const spaces = [...text.matchAll(/ /g)].map((m) => m.index);
  if (spaces.length === 0) return text;
  const cut = spaces.reduce((best, at) => (Math.abs(at - middle) < Math.abs(best - middle) ? at : best));
  return `${text.slice(0, cut)}\n${text.slice(cut + 1)}`;
}
