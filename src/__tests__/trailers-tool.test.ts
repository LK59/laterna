import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const lab = vi.hoisted(() => ({ dir: "" }));
vi.mock("@/lib/dataDir", async () => {
  const [fs, os, path] = [await import("node:fs"), await import("node:os"), await import("node:path")];
  lab.dir = fs.mkdtempSync(path.join(os.tmpdir(), "trailers-tool-"));
  return { DATA_DIR: lab.dir };
});
vi.mock("@/lib/config", () => ({ config: { trailers: { enabled: true, autoUpdate: true } } }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn(), taskError: vi.fn() }));

const { compareVersions, currentTool, refreshAfterFailure, refreshTool, toolStatus } = await import("@/lib/trailers/tool");

const PATH = process.env.PATH;
const tool = () => join(lab.dir, "tools", "yt-dlp");
/** L'yt-dlp de l'image, et un `python3` qui exécute les nôtres : des scripts qui ne disent que leur version. */
const bin = (name: string, body: string) => {
  mkdirSync(join(lab.dir, "bin"), { recursive: true });
  writeFileSync(join(lab.dir, "bin", name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(lab.dir, "bin", name), 0o755);
};
const release = (version: string, { says = version, sum }: { says?: string; sum?: string } = {}) => {
  const file = `#!/bin/sh\necho ${says}\n`;
  const digest = sum ?? createHash("sha256").update(file).digest("hex");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/latest")) return new Response(null, { status: 302, headers: { location: `https://github.com/yt-dlp/yt-dlp/releases/tag/${version}` } });
    return new Response(url.endsWith("SHA2-256SUMS") ? `${"0".repeat(64)}  yt-dlp.exe\n${digest}  yt-dlp\n` : file);
  }));
};

beforeEach(() => {
  rmSync(join(lab.dir, "tools"), { recursive: true, force: true });
  bin("yt-dlp", "echo 2026.10.01");
  bin("python3", 'shift; exec sh "$@"');
  process.env.PATH = `${join(lab.dir, "bin")}:${PATH}`;
});
afterAll(() => {
  process.env.PATH = PATH;
  vi.unstubAllGlobals();
});

it("compare des versions datées, correctifs compris", () => {
  expect(compareVersions("2026.12.12", "2026.10.31")).toBe(1);
  expect(compareVersions("2026.12.12", "2026.12.12.1")).toBe(-1);
  expect(compareVersions("2026.12.12", "2026.12.12")).toBe(0);
});

describe("mettre yt-dlp à jour", () => {
  it("part de celui de l'image", async () => {
    expect(await currentTool()).toMatchObject({ command: "yt-dlp", version: "2026.10.01" });
  });
  it("vérifie sans rien installer, puis installe quand on le demande", async () => {
    release("2026.12.12");
    expect(await refreshTool(false)).toBe(false);
    expect(await toolStatus()).toMatchObject({ version: "2026.10.01", latest: "2026.12.12", upToDate: false, error: null });
    expect(await refreshTool(true)).toBe(true);
    expect(await toolStatus()).toMatchObject({ version: "2026.12.12", upToDate: true });
    expect(await currentTool()).toMatchObject({ command: "python3", version: "2026.12.12" });
    expect(await refreshTool(true)).toBe(false);
  });
  it("garde celui qui marche si l'empreinte ne correspond pas", async () => {
    release("2026.12.12", { sum: "f".repeat(64) });
    expect(await refreshTool(true)).toBe(false);
    expect(existsSync(tool())).toBe(false);
    expect(await toolStatus()).toMatchObject({ version: "2026.10.01", error: "checksum" });
  });
  it("garde celui qui marche si le nouveau ne démarre pas, et n'en laisse rien", async () => {
    release("2026.11.01");
    await refreshTool(true);
    const before = readFileSync(tool(), "utf8");
    release("2026.12.12", { says: "erreur" });
    expect(await refreshTool(true)).toBe(false);
    expect(readFileSync(tool(), "utf8")).toBe(before);
    expect(existsSync(`${tool()}.new`)).toBe(false);
    expect(await toolStatus()).toMatchObject({ version: "2026.11.01", error: "does-not-start" });
  });
  it("après un échec de lecture, ne redemande qu'une fois par heure", async () => {
    release("2026.12.12");
    expect(await refreshAfterFailure()).toBe(true);
    release("2026.12.30");
    expect(await refreshAfterFailure()).toBe(false);
  });
  it("survit à une publication illisible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    expect(await refreshTool(true)).toBe(false);
    expect((await toolStatus()).error).toBe("latest-unknown");
  });
});
