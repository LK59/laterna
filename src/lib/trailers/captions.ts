import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { normaliseLanguage } from "@/lib/trackPreferences";
import { failureReason, runYtDlp, TrailerFailure } from "@/lib/trailers/download";
import { TRAILERS_DIR } from "@/lib/trailers/files";

/**
 * Les sous-titres que YouTube a pour une bande-annonce, tels quels (DECISIONS.md §218) — `subtitles.ts` les fait
 * nettoyer et traduire.
 *
 * Dans l'ordre : ceux écrits à la main dans la langue voulue, ceux écrits à la main dans la langue de la vidéo,
 * puis ceux que YouTube a entendus tout seul. Jamais ses traductions automatiques : il les refuse à un serveur
 * (429, mesuré le 30/12/2026), et elles ne valent pas celles de l'IA.
 */
export interface Fragment {
  start: number;
  end: number;
  text: string;
}
export interface Captions {
  /** La langue du texte, à deux lettres ; `null` si YouTube ne la dit pas. */
  language: string | null;
  automatic: boolean;
  fragments: Fragment[];
}

interface VideoInfo {
  title?: string;
  language?: string | null;
  subtitles?: Record<string, unknown>;
  automatic_captions?: Record<string, unknown>;
}

const TIMEOUT_MS = 30_000;
const MAX_FILE_BYTES = 2 * 1024 ** 2;
const MAX_INFO_BYTES = 16 * 1024 ** 2;
/** Une bande-annonce en a une soixantaine : au-delà, ce n'en est plus une. */
export const MAX_FRAGMENTS = 400;
const MAX_TEXT = 300;
/** Une langue telle que YouTube la nomme (`en`, `en-US-eEY6OEpapPo`) : elle part dans une ligne de commande. */
const TAG = /^[\w-]{2,40}$/;
/** « VOST » : les sous-titres sont dans l'image, d'autres par-dessus se marcheraient dessus. */
const BURNED_IN = /\bVOST|\bOmU\b|sous-titr|subtitulad|untertitel/i;

export function pickCaptions(info: VideoInfo, wanted: string): { tag: string; language: string | null; automatic: boolean } | null {
  if (BURNED_IN.test(info.title ?? "")) return null;
  const spoken = normaliseLanguage(info.language);
  const written = Object.keys(info.subtitles ?? {}).filter((tag) => TAG.test(tag) && tag !== "live_chat");
  const inLanguage = (language: string | null) => (language ? written.find((tag) => normaliseLanguage(tag) === language) : undefined);
  const tag = inLanguage(wanted) ?? inLanguage(spoken) ?? inLanguage("en") ?? written[0];
  if (tag) return { tag, language: normaliseLanguage(tag), automatic: false };
  // `-orig` marque ce qui a été entendu, parmi des dizaines de traductions du même texte.
  const heard = Object.keys(info.automatic_captions ?? {}).filter((name) => TAG.test(name));
  const original = heard.find((name) => name.endsWith("-orig")) ?? heard.find((name) => spoken !== null && name === info.language);
  return original ? { tag: original, language: normaliseLanguage(original), automatic: true } : null;
}

interface Json3 {
  events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string; tOffsetMs?: number }[] }[];
}

/**
 * Le fichier de YouTube, en morceaux numérotables. Écrit à la main : un morceau par réplique. Entendu tout seul :
 * ses lignes coupent n'importe où et se recouvrent, mais chaque mot porte son heure — quatre mots au plus par
 * morceau, coupés aux silences, que l'IA rassemble en répliques.
 */
export function parseCaptions(raw: string, automatic: boolean): Fragment[] {
  const events = (JSON.parse(raw) as Json3).events;
  if (!Array.isArray(events)) return [];
  const pieces: Fragment[] = [];
  for (const event of events) {
    if (typeof event?.tStartMs !== "number" || !Array.isArray(event.segs)) continue;
    const start = event.tStartMs / 1000;
    if (!automatic) {
      const text = spokenText(event.segs.map((seg) => seg.utf8 ?? "").join(""));
      if (text) pieces.push({ start, end: start + (event.dDurationMs ?? 2000) / 1000, text });
      continue;
    }
    for (const seg of event.segs) {
      const text = tidyText(seg.utf8 ?? "");
      if (text) pieces.push({ start: start + (seg.tOffsetMs ?? 0) / 1000, end: start + ((event.dDurationMs ?? 2000) as number) / 1000, text });
    }
  }
  pieces.sort((a, b) => a.start - b.start);
  if (!automatic) return pieces.slice(0, MAX_FRAGMENTS);
  const fragments: Fragment[] = [];
  let words = 0;
  pieces.forEach((word, i) => {
    // Un mot dure jusqu'au suivant, une seconde au plus : la durée de sa ligne va bien au-delà.
    const end = Math.min(word.end, word.start + 1, pieces[i + 1]?.start ?? Infinity);
    const last = fragments.at(-1);
    if (last && words < 4 && word.start - last.end < 0.5 && !/[.?!]$/.test(last.text)) {
      last.text = `${last.text} ${word.text}`.slice(0, MAX_TEXT);
      last.end = end;
      words++;
    } else {
      fragments.push({ start: word.start, end, text: word.text });
      words = 1;
    }
  });
  return fragments.slice(0, MAX_FRAGMENTS);
}

/**
 * Un sous-titre écrit à la main, sans ce qui n'est pas dit : crochets, musique, nom de qui parle (« BATMAN: »). Ôté
 * ici plutôt que laissé à l'IA, qui gardait les noms quand elle n'avait pas à traduire (30/12/2026).
 */
const spokenText = (raw: string) =>
  tidyText(tidyText(raw).replace(/\[[^\]]{0,200}\]|\([^)]{0,200}\)|♪[^♪]{0,300}♪?/gu, " ").replace(/(^|\s)(?:>>\s*)?\p{Lu}[\p{Lu}\d .'’#-]{1,30}:\s/gu, "$1").replace(/>>/g, " "));

const tidyText = (text: string) => text.replace(/&nbsp;|[\s\u00a0\u200b-\u200d]+/g, " ").trim().slice(0, MAX_TEXT);

async function readSmall(path: string, max: number): Promise<string> {
  if ((await stat(path)).size > max) throw new TrailerFailure("failed");
  return readFile(path, "utf8");
}

/** Les sous-titres d'une vidéo pour cette langue, ou `null` : YouTube n'en a pas. Une panne lève `TrailerFailure`. */
export async function fetchCaptions(key: string, wanted: string): Promise<Captions | null> {
  await mkdir(TRAILERS_DIR, { recursive: true });
  const work = await mkdtemp(join(TRAILERS_DIR, "work-"));
  try {
    const listed = await runYtDlp(work, ["--skip-download", "--write-info-json", "--output", join(work, "v"), "--", `https://youtu.be/${key}`], TIMEOUT_MS);
    if (listed !== null) throw new TrailerFailure(failureReason(listed));
    const infoFile = join(work, "v.info.json");
    const choice = pickCaptions(JSON.parse(await readSmall(infoFile, MAX_INFO_BYTES)) as VideoInfo, wanted);
    if (!choice) return null;
    const failed = await runYtDlp(
      work,
      [
        "--load-info-json", infoFile, "--skip-download", choice.automatic ? "--write-auto-subs" : "--write-subs",
        // Une expression régulière pour yt-dlp, ancrée : `en` seul prendrait aussi `en-US`.
        "--sub-langs", `^${choice.tag}$`, "--sub-format", "json3", "--output", join(work, "s"),
      ],
      TIMEOUT_MS,
    );
    const file = (await readdir(work)).find((name) => name.startsWith("s.") && name.endsWith(".json3"));
    if (!file) throw new TrailerFailure(failureReason(failed ?? ""));
    const fragments = parseCaptions(await readSmall(join(work, file), MAX_FILE_BYTES), choice.automatic);
    return fragments.length > 0 ? { language: choice.language, automatic: choice.automatic, fragments } : null;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
