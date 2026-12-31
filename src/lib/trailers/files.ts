import { Readable } from "node:stream";
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "@/lib/dataDir";
import { config } from "@/lib/config";
import { lengthHeader } from "@/lib/responseFraming";
import type { TrailerFacts } from "@/lib/trailers/analyse";

/**
 * Les bandes-annonces gardées sur le serveur (DECISIONS.md §218) : `data/trailers/<clé YouTube>.mp4`,
 * et à côté ce que l'analyse en a lu (`.json`) et ses sous-titres prêts, un par langue (`.fr.json`).
 *
 * Réglées « gardées », elles le sont pour toujours : rien ne les efface que la page de gestion, ou le tri
 * quand il supprime leur titre. Sinon, les moins récemment vues s'effacent au-delà de `TEMPORARY_BYTES`.
 * Dans les deux cas, le volume garde `MIN_FREE_BYTES` — il porte aussi la base de l'application, qu'un disque plein arrêterait : en deçà,
 * une nouvelle bande-annonce ne se télécharge pas.
 */
export const TRAILER_KEY = /^[\w-]{11}$/;
export const TRAILERS_DIR = join(DATA_DIR, "trailers");
export const TEMPORARY_BYTES = 512 * 1024 ** 2;
export const MIN_FREE_BYTES = 2 * 1024 ** 3;

const videoPath = (key: string) => join(TRAILERS_DIR, `${key}.mp4`);
const factsPath = (key: string) => join(TRAILERS_DIR, `${key}.json`);

export async function freeBytes(): Promise<number> {
  await mkdir(TRAILERS_DIR, { recursive: true });
  const fs = await statfs(TRAILERS_DIR);
  return fs.bavail * fs.bsize;
}

/** Le fichier est-il là ? Le toucher dit « vu à l'instant » à `makeRoom`. */
export async function trailerStored(key: string): Promise<boolean> {
  const now = new Date();
  return TRAILER_KEY.test(key) && (await utimes(videoPath(key), now, now).then(() => true, () => false));
}

/** Ce que l'analyse a lu, ou `null` si elle n'a jamais eu lieu. */
export async function readFacts(key: string): Promise<TrailerFacts | null> {
  try {
    const facts = JSON.parse(await readFile(factsPath(key), "utf8")) as Partial<TrailerFacts>;
    return typeof facts.start === "number" && typeof facts.bars === "number" ? { start: facts.start, bars: facts.bars } : null;
  } catch {
    return null;
  }
}

export const writeFacts = (key: string, facts: TrailerFacts) => writeFile(factsPath(key), JSON.stringify(facts));

/** Range un fichier fini : d'un geste, jamais à moitié écrit sous son nom. */
export async function adoptTrailer(key: string, from: string, facts: TrailerFacts): Promise<void> {
  await writeFacts(key, facts);
  await rename(from, videoPath(key));
}

/** Une réplique, en secondes depuis le début du fichier. */
export interface TrailerCue {
  start: number;
  end: number;
  text: string;
}

const cuesPath = (key: string, language: string) => join(TRAILERS_DIR, `${key}.${language}.json`);
/** « Aucun sous-titre chez YouTube » se revérifie : l'éditeur en ajoute parfois plus tard. */
const EMPTY_FOR_MS = 30 * 86_400_000;

/** À augmenter quand la façon de les préparer change : les anciens se refont à la lecture suivante. */
const CUES_VERSION = 3;

/** Les sous-titres prêts d'une vidéo dans une langue ; `[]` : il n'y en a pas ; `null` : jamais cherchés. */
export async function readCues(key: string, language: string): Promise<TrailerCue[] | null> {
  try {
    const { cues, at, v } = JSON.parse(await readFile(cuesPath(key, language), "utf8")) as { cues: TrailerCue[]; at: number; v?: number };
    return v === CUES_VERSION && Array.isArray(cues) && (cues.length > 0 || Date.now() - at < EMPTY_FOR_MS) ? cues : null;
  } catch {
    return null;
  }
}

export async function writeCues(key: string, language: string, cues: readonly TrailerCue[]): Promise<void> {
  await mkdir(TRAILERS_DIR, { recursive: true });
  const path = cuesPath(key, language);
  await writeFile(`${path}.new`, JSON.stringify({ v: CUES_VERSION, at: Date.now(), cues }));
  await rename(`${path}.new`, path);
}

interface StoredFile {
  key: string;
  bytes: number;
  seenAt: number;
}

async function storedTrailers(): Promise<StoredFile[]> {
  const names = await readdir(TRAILERS_DIR).catch(() => [] as string[]);
  const files = await Promise.all(
    names
      .filter((name) => name.endsWith(".mp4") && TRAILER_KEY.test(name.slice(0, -4)))
      .map(async (name) => {
        const file = await stat(join(TRAILERS_DIR, name)).catch(() => null);
        return file && { key: name.slice(0, -4), bytes: file.size, seenAt: file.mtimeMs };
      }),
  );
  return files.filter((f): f is StoredFile => f !== null).sort((a, b) => a.seenAt - b.seenAt);
}

export async function removeTrailer(key: string): Promise<void> {
  if (!TRAILER_KEY.test(key)) return;
  await removeFiles((name) => name.startsWith(`${key}.`));
}

async function removeFiles(which: (name: string) => boolean): Promise<void> {
  for (const name of (await readdir(TRAILERS_DIR).catch(() => [] as string[])).filter(which)) await rm(join(TRAILERS_DIR, name), { force: true });
}

/**
 * Fait de la place, la moins récemment vue d'abord, jamais celle qu'on vient de ranger ; faux si le volume
 * reste trop plein pour en prendre une de plus. Réglées « gardées », aucune ne s'efface.
 */
export async function makeRoom(current: string): Promise<boolean> {
  let missing = MIN_FREE_BYTES - (await freeBytes());
  if (config.trailers.keep) return missing <= 0;
  const files = await storedTrailers();
  let total = files.reduce((sum, f) => sum + f.bytes, 0);
  for (const file of files) {
    if (total <= TEMPORARY_BYTES && missing <= 0) break;
    if (file.key === current) continue;
    await removeTrailer(file.key);
    total -= file.bytes;
    missing -= file.bytes;
  }
  return missing <= 0;
}

export async function trailerStorage(): Promise<{ count: number; bytes: number; free: number }> {
  const files = await storedTrailers();
  return { count: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0), free: await freeBytes() };
}

export async function clearTrailers(): Promise<number> {
  const files = await storedTrailers();
  await removeFiles((name) => /^[\w-]{11}\./.test(name));
  return files.length;
}

/** Les dossiers de travail qu'un arrêt brutal a laissés. */
export async function sweepWork(olderThanMs = 3_600_000): Promise<void> {
  for (const name of await readdir(TRAILERS_DIR).catch(() => [] as string[])) {
    if (!name.startsWith("work-")) continue;
    const dir = join(TRAILERS_DIR, name);
    const info = await stat(dir).catch(() => null);
    if (info && Date.now() - info.mtimeMs > olderThanMs) await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Les octets du fichier, par plages — ce que Safari exige pour lire quoi que ce soit, et ce qui rend la
 * barre de progression utilisable partout. Absent : 204, jamais un 404 (le pare-feu bannit, server.md).
 */
export async function serveTrailer(key: string, range: string | null, head: boolean): Promise<Response> {
  if (!TRAILER_KEY.test(key)) return new Response(null, { status: 204 });
  const file = await open(videoPath(key), "r").catch(() => null);
  if (!file) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  try {
    const { size } = await file.stat();
    const headers = new Headers({
      "Content-Type": "video/mp4",
      // L'adresse porte la clé de la vidéo : le même contenu pour toujours, relu sans repasser par le réseau.
      "Cache-Control": "private, max-age=86400",
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    });
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
      }
      if (!match || start > end) {
        await file.close();
        headers.set("Content-Range", `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    // Par le marqueur, jamais `Content-Length` (DECISIONS.md §131).
    for (const [name, value] of Object.entries(lengthHeader(end - start + 1))) headers.set(name, value);
    if (head) await file.close();
    const body = head ? null : (Readable.toWeb(file.createReadStream({ start, end })) as ReadableStream<Uint8Array>);
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch (error) {
    await file.close().catch(() => {});
    throw error;
  }
}
