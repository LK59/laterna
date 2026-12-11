import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Les lignes hors ligne dues au geste d'un compte comptent dans son budget du jour de `server.log` (F11,
 * remédiation de l'audit du 10/12/2026) ; ce qui arrive à la version elle-même (prête, échouée,
 * expirée, pour `accounts`) n'est jamais compté — c'est la trace des téléchargements.
 */
const written = vi.hoisted(() => [] as { entry: Record<string, unknown>; options: Record<string, unknown> | undefined }[]);
vi.mock("@/lib/logFile", () => ({
  appendJsonLine: (_file: string, entry: Record<string, unknown>, options?: Record<string, unknown>) => written.push({ entry, options }),
}));
vi.mock("@/lib/logger", () => ({ SERVER_LOG_FILE: "/dev/null", SERVER_LOG_KEEP: 3 }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn(), taskError: vi.fn() }));
vi.mock("@/lib/jellyfinBreaker", () => ({ passJellyfinFetch: async () => new Response("{}", { status: 404 }) }));

import { logOfflineEvent, OFFLINE_LOG_DAILY_BYTES, __testing } from "@/lib/offline/events";

const job = { id: "a".repeat(32), itemId: "b".repeat(32), quality: "1080p", codec: "h264", audioIndex: 1 };

beforeEach(() => {
  written.length = 0;
  __testing.reset();
});

describe("budget des lignes hors ligne", () => {
  it("une demande d'un compte est comptée à son nom, seau « offline », 1 Mo par jour", async () => {
    await logOfflineEvent("requested", job, { user: "lea" });
    expect(written).toHaveLength(1);
    expect(written[0].options?.quota).toEqual({ user: "lea", bucket: "offline", bytesPerDay: OFFLINE_LOG_DAILY_BYTES });
    expect(OFFLINE_LOG_DAILY_BYTES).toBe(1024 * 1024);
  });

  it("une version prête pour plusieurs comptes n'est jamais comptée", async () => {
    await logOfflineEvent("ready", job, { accounts: ["lea", "noe"] });
    expect(written).toHaveLength(1);
    expect(written[0].options?.quota).toBeUndefined();
    expect(written[0].options?.keep).toBe(3);
  });
});
