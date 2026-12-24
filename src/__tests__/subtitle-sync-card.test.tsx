// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { SyncSeriesPayload, SyncTreePayload } from "@/lib/subtitleSync/types";

/**
 * La page Configuration → Synchro des sous-titres (DECISIONS.md §141) : coupée sans le service, sinon les
 * compteurs, les films et leurs pistes (verdict, décalage, dérive, état), une série qui s'ouvre sur ses saisons ;
 * « Scanner » et « Recaler » envoient la portée et le geste, et rien ne part sans un clic.
 */

vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/Toast", () => ({ useToast: () => toast }));

const MOVIE = "a".repeat(32);
const SERIES = "5".repeat(32);
const EP = "1".repeat(32);
const counts = { items: 1, measured: 1, affected: 1, applied: 0, pending: 0 };
const trackView = {
  trackKey: "emb:3", kind: "embedded", codec: "subrip", language: "fre", title: null, forced: false, hi: true, offset: 2.44, scale: 25 / 24,
  scaleLabel: "25→24", z: 8, madMs: 20, windows: 12, inliers: 1, maxErrorS: 300, confidence: "high", verdict: "dérive", reliable: true,
  status: "measured", measuredAt: 1, decidedAt: null, decidedBy: null, stale: false,
};
const tree: SyncTreePayload = {
  configured: true,
  filter: "affected",
  totals: counts,
  pending: 0,
  movies: [{ itemId: MOVIE, kind: "Movie", title: "Prisoners (2013)", season: null, episode: null, job: null, tracks: [trackView as never] }],
  series: [{ seriesId: SERIES, title: "Show", counts, seasons: [{ season: 1, counts }] }],
};
const seriesPayload: SyncSeriesPayload = {
  configured: true,
  seriesId: SERIES,
  seasons: [{ season: 1, counts, episodes: [{ itemId: EP, kind: "Episode", title: "S01E01 · Pilote", season: 1, episode: 1, job: { state: "queued", error: null, launchedAt: 1 }, tracks: [] }] }],
};

let seriesNow = seriesPayload;
async function mount(payloadOrRead: unknown | (() => unknown)) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const payload = typeof payloadOrRead === "function" ? (payloadOrRead as () => unknown)() : payloadOrRead;
    const sent = init?.body ? (JSON.parse(String(init.body)) as { itemIds?: string[] }) : null;
    const n = sent?.itemIds?.length ?? 1;
    const body = init?.method === "POST" ? (url.endsWith("/scan") ? { queued: n, failed: 0 } : { changed: n }) : url.includes("&series=") ? seriesNow : payload;
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const { SWRConfig } = await import("swr");
  const { SubtitleSyncCard } = await import("@/components/settings/SubtitleSyncCard");
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SubtitleSyncCard />
    </SWRConfig>
  );
  return calls;
}

describe("la carte", () => {
  it("sans le service : le dit, et rien d'autre", async () => {
    await mount({ configured: false, filter: "affected", totals: counts, pending: 0, movies: [], series: [] });
    expect(await screen.findByTestId("subsync-off")).toBeTruthy();
    expect(screen.queryByTestId("subsync-scan")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("les pistes, la série qui s'ouvre, et les gestes", async () => {
    const calls = await mount(tree);
    await screen.findByText("Prisoners (2013)");
    expect(screen.getByText(/FRE/)).toBeTruthy();
    expect(screen.getByText("subSync.verdict.drift")).toBeTruthy();
    expect(screen.getByText(/subSync\.drift .*25→24/)).toBeTruthy();
    // Rien n'est parti au chargement : seules des lectures.
    expect(calls.every((c) => !c.init?.method || c.init.method === "GET")).toBe(true);

    fireEvent.click(screen.getByText("Show"));
    // La série s'ouvre sur ses saisons ; une saison se déplie d'un clic de plus.
    fireEvent.click(await screen.findByText('subSync.season {"n":1}'));
    await screen.findByText("S01E01 · Pilote");
    expect(screen.getByText("subSync.job.queued")).toBeTruthy();
    expect(calls.some((c) => c.url.includes(`&series=${SERIES}`))).toBe(true);

    const movieRow = screen.getAllByTestId("subsync-item")[0];
    fireEvent.click(movieRow.querySelector("[data-testid=subsync-scan]")!);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('subSync.scanned {"n":1}'));
    const scan = calls.find((c) => c.url === "/api/admin/subsync/scan");
    expect(JSON.parse(String(scan?.init?.body))).toEqual({ scope: "item", itemId: MOVIE });

    fireEvent.click(movieRow.querySelector("[data-testid=subsync-apply]")!);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('subSync.changed {"n":1}'));
    const decide = calls.find((c) => c.url === "/api/admin/subsync/decide");
    expect(JSON.parse(String(decide?.init?.body))).toEqual({ scope: "item", itemId: MOVIE, action: "apply" });
    vi.unstubAllGlobals();
  });
});

describe("chasse du 24/12/2026", () => {
  it("« Scanner » les films : plus de 500, plusieurs demandes, un seul message avec le total", async () => {
    const id = (i: number) => i.toString(16).padStart(32, "0");
    const movies = Array.from({ length: 620 }, (_, i) => ({ itemId: id(i), kind: "Movie", title: `Film ${i}`, season: null, episode: null, job: null, tracks: [] }));
    const calls = await mount({ ...tree, filter: "all", movies, series: [] });
    await screen.findByText("Film 0");
    toast.success.mockClear();
    fireEvent.click(screen.getAllByTestId("subsync-scan")[0]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('subSync.scanned {"n":620}'));
    const sent = calls.filter((c) => c.init?.method === "POST").map((c) => (JSON.parse(String(c.init!.body)) as { scope: string; itemIds: string[] }));
    expect(sent.map((s) => [s.scope, s.itemIds.length])).toEqual([["movies", 500], ["movies", 120]]);
    expect(new Set(sent.flatMap((s) => s.itemIds)).size).toBe(620);
    expect(toast.success).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("les épisodes ouverts se relisent quand la mesure de la série avance, sans un geste", async () => {
    const withPending = (pending: number) => ({ ...tree, pending, movies: [], series: [{ seriesId: SERIES, title: "Show", counts: { ...counts, pending }, seasons: [{ season: 1, counts }] }] });
    let now = withPending(1);
    seriesNow = seriesPayload;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await mount(() => now);
      fireEvent.click(await screen.findByText("Show"));
      fireEvent.click(await screen.findByText('subSync.season {"n":1}'));
      await screen.findByText("subSync.job.queued");
      // La mesure revient : l'arbre l'apprend à sa relecture, cinq secondes plus tard.
      now = withPending(0);
      seriesNow = { ...seriesPayload, seasons: [{ season: 1, counts, episodes: [{ ...seriesPayload.seasons[0].episodes![0], job: null }] }] };
      await vi.advanceTimersByTimeAsync(5100);
      await waitFor(() => expect(screen.queryByText("subSync.job.queued")).toBeNull());
      expect(screen.getByText("S01E01 · Pilote")).toBeTruthy();
    } finally {
      vi.useRealTimers();
      seriesNow = seriesPayload;
      vi.unstubAllGlobals();
    }
  });
});
