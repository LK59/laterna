import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/** L'inventaire du disque (`find`) qui n'aboutit pas : une erreur dite, jamais « 0 octet » (24/12/2026). */

const m = vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const root = mkdtempSync(`${tmpdir()}/disk-stats-`);
  process.env.MEDIA_ROOT = root;
  return { root, finds: 0, timeout: false };
});
vi.mock("child_process", () => ({
  exec: (cmd: string, _o: unknown, done: (e: Error | null, out?: { stdout: string }) => void) => {
    if (cmd.startsWith("df")) return done(null, { stdout: "fs 1000 600 400 60% /m" });
    m.finds++;
    if (m.timeout && cmd.includes("/movies")) return done(new Error("Command failed: find"));
    done(null, { stdout: cmd.includes("/seeds") ? "1:1 100\n1:3 7\n" : cmd.includes("/movies") ? "1:1 100\n" : "1:2 50\n" });
  },
}));

const fresh = async () => {
  delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for("laterna.diskStats")];
  vi.resetModules();
  const { getDiskStats } = await import("@/lib/disk-stats");
  const idle = async () => {
    for (let i = 0; i < 200 && getDiskStats().computing; i++) await new Promise((r) => setTimeout(r, 2));
    return getDiskStats();
  };
  return { getDiskStats, idle };
};

beforeEach(() => {
  m.timeout = false;
  m.finds = 0;
});
afterAll(() => {
  delete process.env.MEDIA_ROOT;
});

describe("getDiskStats", () => {
  it("à la première mesure ratée : tailles inconnues, mais l'espace libre reste juste", async () => {
    m.timeout = true;
    const s = await (await fresh()).idle();
    expect(s).toMatchObject({ moviesBytes: -1, tvBytes: -1, seedsBytes: -1, disk: { total: 1000, used: 600, free: 400 }, error: "Command failed: find" });
  });

  it("ensuite : le relevé d'avant reste, avec l'erreur, et le disque n'est pas relu à chaque passage", async () => {
    const { getDiskStats, idle } = await fresh();
    expect(await idle()).toMatchObject({ moviesBytes: 100, tvBytes: 50, seedsBytes: 7, error: null });
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start + 11 * 60_000);
    m.timeout = true;
    m.finds = 0;
    try {
      expect(getDiskStats().computing).toBe(true);
      for (let i = 0; i < 5; i++) expect(await idle()).toMatchObject({ moviesBytes: 100, tvBytes: 50, seedsBytes: 7, computing: false, error: "Command failed: find" });
      expect(m.finds).toBe(3);
      expect(getDiskStats(true).computing).toBe(true);
      await idle();
      expect(m.finds).toBe(6);
    } finally {
      clock.mockRestore();
    }
  });
});
