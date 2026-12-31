import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { config } from "@/lib/config";
import { taskError, taskLog } from "@/lib/taskLog";
import { analyseTrailer, type TrailerFacts } from "@/lib/trailers/analyse";
import { TRAILER_KEY, TRAILERS_DIR, adoptTrailer, makeRoom, readFacts, sweepWork, trailerStored, writeFacts } from "@/lib/trailers/files";
import { currentTool, refreshAfterFailure, TOOL_CACHE } from "@/lib/trailers/tool";

/**
 * Une bande-annonce, prise une fois chez YouTube et lue ensuite d'ici (DECISIONS.md §218).
 *
 * **Le fichier entier, pas un flux au fil de l'eau.** Mesuré le 30/12/2026 sur le serveur : une
 * bande-annonce entière en 1080p arrive en 3,5 s par ses fragments demandés huit à la fois, contre 2,6 à
 * 5,9 s pour le seul début en 720p pris d'une traite. Le fichier entier se lit par plages (Safari n'accepte rien
 * d'autre), se cherche, s'analyse, et sert à tout le foyer ensuite.
 *
 * Deux téléchargements à la fois ; une demande abandonnée avant son tour (l'affiche quittée) ne part pas,
 * une demande commencée va au bout — elle servira.
 */
const MAX_ACTIVE = 2;
const MAX_WAITING = 12;
const TIMEOUT_MS = 90_000;
const MAX_FILE = "250M";

export type FailureReason = "tool-missing" | "disk-full" | "video-gone" | "blocked" | "timeout" | "failed";

interface Job {
  key: string;
  waiters: number;
  done: Promise<TrailerFacts | null>;
  settle: (facts: TrailerFacts | null) => void;
}
interface Shared {
  jobs: Map<string, Job>;
  waiting: Job[];
  active: number;
  /** Les vidéos à ne pas redemander avant un moment, et celles que YouTube n'a plus. */
  failures: Map<string, { until: number; gone: boolean }>;
  last: { at: number; reason: FailureReason } | null;
}
const KEY = Symbol.for("cine-app.trailers");
const shared: Shared = ((globalThis as unknown as Record<symbol, Shared | undefined>)[KEY] ??= {
  jobs: new Map(),
  waiting: [],
  active: 0,
  failures: new Map(),
  last: null,
});

/** Ce qu'yt-dlp a dit, ramené à une cause : ses phrases peuvent porter des adresses signées, elles ne sortent pas. */
export function failureReason(stderr: string): FailureReason {
  // D'abord ce qui passera : YouTube dit aussi « Video unavailable » quand il freine ou selon le pays, et
  // le lecteur de YouTube, lui, marche alors chez le spectateur.
  if (/not a bot|HTTP Error (403|429)|(available|blocked).*in your country|try again later|rate-limited|sign in/i.test(stderr)) return "blocked";
  if (/private video|video (is )?unavailable|has been removed|account.*terminated|no longer available/i.test(stderr)) return "video-gone";
  if (/no space left/i.test(stderr)) return "disk-full";
  return "failed";
}

export class TrailerFailure extends Error {
  constructor(readonly reason: FailureReason) {
    super(reason);
  }
}

/** Le meilleur H.264 jusqu'à la hauteur réglée : le seul format que tous les navigateurs lisent. */
export function trailerFormat(height: number): string {
  const video = `[vcodec^=avc1][height<=${height}]`;
  return [
    `bv[protocol^=m3u8]${video}+ba[protocol^=m3u8][acodec^=mp4a]`,
    `bv[ext=mp4]${video}+ba[ext=m4a]`,
    `b[ext=mp4][height<=${height}]`,
  ].join("/");
}

/**
 * Lance yt-dlp dans `work`, un dossier à lui, sans configuration ni secrets du serveur dans son environnement.
 * Rend sa sortie d'erreur s'il échoue, `null` sinon. Sert aux vidéos et aux sous-titres (`captions.ts`).
 */
export async function runYtDlp(work: string, args: string[], timeoutMs = TIMEOUT_MS): Promise<string | null> {
  const tool = await currentTool();
  if (!tool) throw new TrailerFailure("tool-missing");
  const child = spawn(
    tool.command,
    [
      ...tool.args,
      "--ignore-config", "--no-playlist", "--cache-dir", TOOL_CACHE, "--no-progress", "--no-mtime", "--no-warnings",
      "--js-runtimes", "deno", "--retries", "2", "--socket-timeout", "10",
      ...args,
    ],
    {
      cwd: work,
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, HOME: work, TMPDIR: work, LANG: "C.UTF-8", DENO_NO_UPDATE_CHECK: "1" },
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 8_000) stderr += chunk.toString("utf8");
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    // yt-dlp, Deno et ffmpeg forment un même groupe.
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }, timeoutMs);
  const code = await new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  clearTimeout(timer);
  if (late) throw new TrailerFailure("timeout");
  return code === 0 ? null : stderr;
}

async function fetchVideo(key: string, work: string): Promise<string> {
  const output = join(work, "video.mp4");
  const failed = await runYtDlp(work, [
    "--fragment-retries", "3", "--concurrent-fragments", "8",
    "--match-filter", "!is_live & duration <= 900", "--max-filesize", MAX_FILE,
    "--format", trailerFormat(config.trailers.height), "--merge-output-format", "mp4",
    "--output", output, "--", `https://youtu.be/${key}`,
  ]);
  // Écartée par le filtre (un direct, une vidéo trop longue), yt-dlp finit bien, sans fichier.
  if (failed !== null || !(await stat(output).catch(() => null))?.size) throw new TrailerFailure(failureReason(failed ?? ""));
  return output;
}

async function prepare(key: string): Promise<TrailerFacts> {
  await mkdir(TRAILERS_DIR, { recursive: true });
  await sweepWork();
  if (!(await makeRoom(key))) throw new TrailerFailure("disk-full");
  const work = await mkdtemp(join(TRAILERS_DIR, "work-"));
  try {
    const started = Date.now();
    const file = await fetchVideo(key, work).catch(async (error: unknown) => {
      // Un yt-dlp dépassé : mis à jour, il a droit à un second essai, tout de suite.
      const reason = error instanceof TrailerFailure ? error.reason : "failed";
      if (reason === "video-gone" || reason === "disk-full" || !(await refreshAfterFailure())) throw error;
      return fetchVideo(key, work);
    });
    const facts = await analyseTrailer(file);
    await adoptTrailer(key, file, facts);
    await makeRoom(key);
    taskLog("trailers", "bande-annonce gardée", { clé: key, secondes: (Date.now() - started) / 1000 });
    return facts;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function pump(): void {
  while (shared.active < MAX_ACTIVE) {
    const job = shared.waiting.shift();
    if (!job) return;
    if (job.waiters === 0) {
      shared.jobs.delete(job.key);
      job.settle(null);
      continue;
    }
    shared.active++;
    prepare(job.key)
      .catch((error: unknown) => {
        const reason = error instanceof TrailerFailure ? error.reason : "failed";
        shared.last = { at: Date.now(), reason };
        // Une vidéo disparue le reste ; le reste se retente bientôt.
        const gone = reason === "video-gone";
        shared.failures.set(job.key, { until: Date.now() + (gone ? 6 * 3_600_000 : 300_000), gone });
        taskError("trailers", "bande-annonce impossible", { clé: job.key, raison: reason });
        return null;
      })
      .then((facts) => {
        shared.active--;
        shared.jobs.delete(job.key);
        job.settle(facts);
        pump();
      });
  }
}

function enqueue(key: string): Job | null {
  if (shared.waiting.length >= MAX_WAITING) return null;
  let settle: Job["settle"] = () => {};
  const done = new Promise<TrailerFacts | null>((resolve) => {
    settle = resolve;
  });
  const job: Job = { key, waiters: 0, done, settle };
  shared.jobs.set(key, job);
  shared.waiting.push(job);
  return job;
}

/** La bande-annonce prête à lire, ou `null` — impossible pour l'instant, ou demande abandonnée. */
export async function ensureTrailer(key: string, signal: AbortSignal): Promise<TrailerFacts | null> {
  if (!TRAILER_KEY.test(key)) return null;
  if (await trailerStored(key)) {
    const known = await readFacts(key);
    if (known) return known;
    const facts = await analyseTrailer(join(TRAILERS_DIR, `${key}.mp4`));
    await writeFacts(key, facts).catch(() => {});
    return facts;
  }
  for (const [id, { until }] of shared.failures) if (until <= Date.now()) shared.failures.delete(id);
  if (signal.aborted || shared.failures.has(key)) return null;
  const mine = shared.jobs.get(key) ?? enqueue(key);
  if (!mine) return null;
  mine.waiters++;
  pump();
  return new Promise((resolve) => {
    const leave = () => {
      mine.waiters--;
      resolve(null);
    };
    signal.addEventListener("abort", leave, { once: true });
    void mine.done.then((facts) => {
      signal.removeEventListener("abort", leave);
      resolve(facts);
    });
  });
}

/** YouTube n'a plus cette vidéo : son propre lecteur ne la lirait pas non plus. */
export const trailerGone = (key: string): boolean => shared.failures.get(key)?.gone === true;

/** Ce que la page de gestion montre de l'activité. */
export function downloadStatus() {
  return { active: shared.active, waiting: shared.waiting.filter((job) => job.waiters > 0).length, last: shared.last };
}

/** « Réessayer » : une cause levée (outil mis à jour, place faite) ne doit pas attendre la fin du délai. */
export function forgetFailures(): void {
  shared.failures.clear();
  shared.last = null;
}
