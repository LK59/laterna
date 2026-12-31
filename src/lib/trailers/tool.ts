import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "@/lib/dataDir";
import { config } from "@/lib/config";
import { taskError, taskLog } from "@/lib/taskLog";

/**
 * L'outil yt-dlp, et sa mise à jour sans refaire l'image (DECISIONS.md §218).
 *
 * YouTube change souvent, et un yt-dlp de quelques semaines finit par ne plus rien lire. L'image en
 * embarque un ; le serveur en garde un plus récent dans `data/tools/`, repris des publications
 * officielles, et se sert du plus récent des deux — une image neuve l'emporte donc sur une vieille copie.
 *
 * Un fichier téléchargé n'est adopté qu'après deux contrôles : son empreinte est celle que la
 * publication annonce (`SHA2-256SUMS`), et il démarre en disant la version attendue. Sinon, celui qui
 * marchait reste en place.
 */
const TOOL_DIR = join(DATA_DIR, "tools");
const TOOL = join(TOOL_DIR, "yt-dlp");
/** Ce qu'yt-dlp retient du lecteur de YouTube d'une fois sur l'autre : une seconde de moins par vidéo. */
export const TOOL_CACHE = join(TOOL_DIR, "yt-dlp-cache");
const STATE = join(TOOL_DIR, "yt-dlp.json");
const RELEASES = "https://github.com/yt-dlp/yt-dlp/releases";
const VERSION = /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/;
const MAX_BYTES = 30 * 1024 ** 2;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

interface ToolState {
  /** La version rangée dans `data/tools/`. */
  installed?: string;
  latest?: string;
  checkedAt?: number;
  updatedAt?: number;
  /** Pourquoi la dernière vérification a échoué. */
  error?: string | null;
}

/** Partagé entre `instrumentation.ts` et les routes, chacun ayant sa copie du module (server.md). */
interface Shared {
  bundled?: Promise<string | null>;
  running?: Promise<boolean> | null;
  cron?: boolean;
}
const KEY = Symbol.for("cine-app.ytdlp");
const shared = ((globalThis as unknown as Record<symbol, Shared | undefined>)[KEY] ??= {});

export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

async function readState(): Promise<ToolState> {
  try {
    return JSON.parse(await readFile(STATE, "utf8")) as ToolState;
  } catch {
    return {};
  }
}

async function note(change: ToolState): Promise<void> {
  await mkdir(TOOL_DIR, { recursive: true });
  await writeFile(`${STATE}.tmp`, JSON.stringify({ ...(await readState()), ...change }));
  await rename(`${STATE}.tmp`, STATE);
}

/** La version que dit une commande, ou `null` si elle ne démarre pas. */
function versionOf(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(command, [...args, "--ignore-config", "--version"], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (out.length < 200) out += chunk.toString("utf8");
    });
    const done = (version: string | null) => {
      clearTimeout(timer);
      resolve(version);
    };
    child.once("error", () => done(null));
    child.once("close", (code) => done(code === 0 && VERSION.test(out.trim()) ? out.trim() : null));
  });
}

const python = (file: string) => ["-I", file];

export interface Tool {
  command: string;
  args: string[];
  version: string;
}

/** L'yt-dlp à lancer : le plus récent des deux, ou `null` s'il n'y en a aucun. */
export async function currentTool(): Promise<Tool | null> {
  shared.bundled ??= versionOf("yt-dlp", []);
  const bundled = await shared.bundled;
  const { installed } = await readState();
  if (installed && (!bundled || compareVersions(installed, bundled) > 0) && (await stat(TOOL).catch(() => null))) {
    return { command: "python3", args: python(TOOL), version: installed };
  }
  return bundled ? { command: "yt-dlp", args: [], version: bundled } : null;
}

export interface ToolStatus {
  version: string | null;
  latest: string | null;
  upToDate: boolean | null;
  checkedAt: number | null;
  updatedAt: number | null;
  error: string | null;
}

export async function toolStatus(): Promise<ToolStatus> {
  const [tool, state] = await Promise.all([currentTool(), readState()]);
  const latest = state.latest ?? null;
  return {
    version: tool?.version ?? null,
    latest,
    upToDate: tool && latest ? compareVersions(tool.version, latest) >= 0 : null,
    checkedAt: state.checkedAt ?? null,
    updatedAt: state.updatedAt ?? null,
    error: state.error ?? null,
  };
}

async function latestVersion(): Promise<string> {
  // La redirection de « latest » porte la version : ni API limitée par heure, ni page à lire.
  const res = await fetch(`${RELEASES}/latest`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const version = res.headers.get("location")?.split("/").pop() ?? "";
  if (!VERSION.test(version)) throw new Error("latest-unknown");
  return version;
}

async function download(url: string, maxBytes: number): Promise<Buffer> {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) throw new Error(`download-${res.status}`);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("download-too-large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function install(version: string): Promise<void> {
  const base = `${RELEASES}/download/${version}`;
  const [file, sums] = await Promise.all([download(`${base}/yt-dlp`, MAX_BYTES), download(`${base}/SHA2-256SUMS`, 100_000)]);
  const expected = sums.toString("utf8").split("\n").map((line) => line.trim().split(/\s+/)).find(([, name]) => name === "yt-dlp")?.[0];
  if (!expected || createHash("sha256").update(file).digest("hex") !== expected) throw new Error("checksum");
  await mkdir(TOOL_DIR, { recursive: true });
  const fresh = `${TOOL}.new`;
  try {
    await writeFile(fresh, file, { mode: 0o755 });
    if ((await versionOf("python3", python(fresh))) !== version) throw new Error("does-not-start");
    await rename(fresh, TOOL);
  } finally {
    await rm(fresh, { force: true });
  }
  await note({ installed: version, updatedAt: Date.now() });
}

async function run(adopt: boolean): Promise<boolean> {
  try {
    const latest = await latestVersion();
    await note({ latest, checkedAt: Date.now(), error: null });
    const tool = await currentTool();
    if (!adopt || (tool && compareVersions(tool.version, latest) >= 0)) return false;
    await install(latest);
    taskLog("trailers", "yt-dlp mis à jour", { de: tool?.version ?? "absent", vers: latest });
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 80) : "unknown";
    await note({ checkedAt: Date.now(), error: reason }).catch(() => {});
    taskError("trailers", "vérification de yt-dlp en échec", { raison: reason });
    return false;
  }
}

/**
 * Demande la dernière version, et l'installe si `adopt`. Vrai quand l'outil a changé. Une demande à la
 * fois : la suivante attend la première, puis repart — un simple contrôle en cours n'avale pas « Mettre à jour ».
 */
export async function refreshTool(adopt: boolean): Promise<boolean> {
  while (shared.running) await shared.running;
  shared.running = run(adopt).finally(() => {
    shared.running = null;
  });
  return shared.running;
}

/** Un téléchargement vient d'échouer : un yt-dlp dépassé en est la première cause. Au plus une fois par heure. */
export async function refreshAfterFailure(): Promise<boolean> {
  if (!config.trailers.autoUpdate) return false;
  const { checkedAt = 0 } = await readState();
  return Date.now() - checkedAt > HOUR_MS && (await refreshTool(true));
}

/** Une vérification par jour ; elle installe seulement si l'installation l'a réglé ainsi. */
export function startTrailerTool(): void {
  if (shared.cron) return;
  shared.cron = true;
  const tick = async () => {
    if (!config.trailers.enabled) return;
    const { checkedAt = 0 } = await readState();
    if (Date.now() - checkedAt > DAY_MS) await refreshTool(config.trailers.autoUpdate);
  };
  setTimeout(() => void tick().catch(() => {}), 90_000).unref?.();
  setInterval(() => void tick().catch(() => {}), HOUR_MS).unref?.();
}
