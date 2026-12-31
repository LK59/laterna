import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Un faux yt-dlp, un vrai processus : il écrit son fichier, ou dit ce que `verdict` contient. Ce que ces
 * tests gardent est la file et le tri des échecs, pas YouTube.
 */
const lab = vi.hoisted(() => ({ dir: "", refreshed: false, refreshes: 0 }));
vi.mock("@/lib/dataDir", async () => {
  const [fs, os, path] = [await import("node:fs"), await import("node:os"), await import("node:path")];
  lab.dir = fs.mkdtempSync(path.join(os.tmpdir(), "trailers-dl-"));
  return { DATA_DIR: lab.dir };
});
vi.mock("@/lib/config", () => ({ config: { trailers: { enabled: true, keep: true, height: 1080, autoUpdate: true } } }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn(), taskError: vi.fn() }));
vi.mock("@/lib/trailers/analyse", () => ({ analyseTrailer: async () => ({ start: 2, bars: 0 }) }));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  statfs: async () => ({ bavail: 50 * 1024 ** 3, bsize: 1 }),
}));
vi.mock("@/lib/trailers/tool", () => ({
  TOOL_CACHE: "/tmp/none",
  currentTool: async () => ({ command: join(lab.dir, "faux"), args: [], version: "2026.12.12" }),
  refreshAfterFailure: async () => {
    lab.refreshes++;
    return lab.refreshed;
  },
}));

const { downloadStatus, ensureTrailer, failureReason, forgetFailures, trailerFormat, trailerGone } = await import("@/lib/trailers/download");

const verdict = (text: string) => writeFileSync(join(lab.dir, "verdict"), text);
const calls = () => {
  try {
    return readFileSync(join(lab.dir, "appels"), "utf8").trim().split("\n");
  } catch {
    return [];
  }
};
const never = () => new AbortController().signal;
let n = 0;
/** Une clé neuve à chaque test : la file et les fichiers sont ceux du module. */
const fresh = () => `cle${String(++n).padStart(8, "0")}`;

beforeEach(() => {
  mkdirSync(lab.dir, { recursive: true });
  writeFileSync(
    join(lab.dir, "faux"),
    `#!/bin/sh
for last; do :; done
echo "$last" >> "${lab.dir}/appels"
sleep 0.3
if [ -s "${lab.dir}/verdict" ]; then cat "${lab.dir}/verdict" >&2; exit 1; fi
echo video > video.mp4
`,
  );
  chmodSync(join(lab.dir, "faux"), 0o755);
  writeFileSync(join(lab.dir, "appels"), "");
  verdict("");
  lab.refreshed = false;
  lab.refreshes = 0;
  forgetFailures();
});

describe("faire venir une bande-annonce", () => {
  it("la prend une fois pour tous ceux qui la demandent, puis la relit d'ici", async () => {
    const key = fresh();
    expect(await Promise.all([ensureTrailer(key, never()), ensureTrailer(key, never())])).toEqual([{ start: 2, bars: 0 }, { start: 2, bars: 0 }]);
    expect(await ensureTrailer(key, never())).toEqual({ start: 2, bars: 0 });
    expect(calls()).toEqual([`https://youtu.be/${key}`]);
  });

  it("n'envoie pas à yt-dlp ce qui n'est pas une clé", async () => {
    expect(await ensureTrailer("--exec=id", never())).toBeNull();
    expect(calls()).toEqual([""]);
  });

  it("ne part pas pour une affiche quittée avant son tour, et finit celle qui avait commencé", async () => {
    const [a, b, c] = [fresh(), fresh(), fresh()];
    const leaving = new AbortController();
    const running = [ensureTrailer(a, never()), ensureTrailer(b, never())];
    const waiting = ensureTrailer(c, leaving.signal);
    await vi.waitFor(() => expect(downloadStatus()).toMatchObject({ active: 2, waiting: 1 }));
    leaving.abort();
    expect(await waiting).toBeNull();
    await Promise.all(running);
    await vi.waitFor(() => expect(downloadStatus()).toMatchObject({ active: 0, waiting: 0 }));
    expect(calls()).not.toContain(`https://youtu.be/${c}`);
  });

  it("retient un échec, sans redemander à chaque survol, jusqu'à « Réessayer »", async () => {
    const key = fresh();
    verdict("ERROR: HTTP Error 403: Forbidden");
    expect(await ensureTrailer(key, never())).toBeNull();
    expect(await ensureTrailer(key, never())).toBeNull();
    expect(calls()).toHaveLength(1);
    expect(downloadStatus().last?.reason).toBe("blocked");
    expect(trailerGone(key)).toBe(false);
    verdict("");
    forgetFailures();
    expect(await ensureTrailer(key, never())).not.toBeNull();
  });

  it("réessaie tout de suite quand yt-dlp vient d'être mis à jour", async () => {
    lab.refreshed = true;
    verdict("ERROR: unable to extract");
    expect(await ensureTrailer(fresh(), never())).toBeNull();
    expect(calls()).toHaveLength(2);
  });

  it("ne met rien à jour pour une vidéo supprimée, et le dit", async () => {
    const key = fresh();
    verdict("ERROR: [youtube] x: This video is unavailable");
    expect(await ensureTrailer(key, never())).toBeNull();
    expect(lab.refreshes).toBe(0);
    expect(trailerGone(key)).toBe(true);
  });
});

it.each([
  ["Private video. Sign in if you've been granted access", "blocked"],
  ["Video unavailable. This video is no longer available", "video-gone"],
  ["Video unavailable. This content isn't available, try again later.", "blocked"],
  ["Video unavailable. The uploader has not made this video available in your country", "blocked"],
  ["Sign in to confirm you’re not a bot", "blocked"],
  ["No space left on device", "disk-full"],
  ["Unable to extract player response", "failed"],
])("range « %s »", (said, reason) => {
  expect(failureReason(said)).toBe(reason);
});

it("ne demande que ce que tous les navigateurs lisent, à la hauteur réglée", () => {
  expect(trailerFormat(720)).toContain("[vcodec^=avc1][height<=720]");
  expect(trailerFormat(720)).toContain("mp4a");
});
