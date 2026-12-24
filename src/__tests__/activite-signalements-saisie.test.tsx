// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, type Cache } from "swr";
import type { ReactNode } from "react";
import type { ReportDetail } from "@/lib/reports";

/**
 * Ce qu'un écran garde trop longtemps, ou pose trop tard (24/12/2026) : la position proposée dans l'Activité
 * d'un compte, l'heure d'une étape renvoyée, et les signalements — l'envoi qui finit après qu'on est parti,
 * la capture supprimée qui revient, le texte ajouté pendant l'envoi.
 */
vi.mock("@/components/TranslationProvider", () => {
  const t = (k: string) => k;
  return { useT: () => t, useLocale: () => ({ locale: "fr" }) };
});
vi.mock("@/components/Toast", () => {
  const toast = { show: () => {}, success: () => {}, error: () => {} };
  return { useToast: () => toast };
});
vi.mock("@/components/activity/SeanceFrise", () => ({ SeanceFrise: () => null }));
vi.mock("@/components/player/PlayerPanelFrame", () => ({ PlayerPanelFrame: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

const api = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock("@/lib/apiAction", () => ({ apiAction: (...a: unknown[]) => api.action(...a) }));

import { ActivityAccount } from "@/components/activity/views/ActivityAccount";
import { ActivitySeance } from "@/components/activity/views/ActivitySeance";
import { PlayerReportPanel } from "@/components/player/PlayerReportPanel";
import { ReportThread } from "@/components/reports/ReportThread";
import { buildSeances } from "@/lib/activity/seances";
import type { LogRecord } from "@/lib/activity/logReader";

let answers: Record<string, unknown>;
let cache: Cache<unknown>;
const show = (node: ReactNode) => render(<SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>{node}</SWRConfig>);
const pending = () => {
  let done: ((value: unknown) => void) | null = null;
  api.action.mockImplementationOnce(() => new Promise((r) => (done = r)));
  // L'appel part après la préparation des images : on l'attend avant d'y répondre.
  return async (value: unknown) => {
    await waitFor(() => expect(done).not.toBeNull());
    await act(async () => done?.(value));
  };
};

beforeEach(() => {
  answers = {};
  cache = new Map();
  api.action.mockReset().mockResolvedValue({});
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(answers[url] ?? { reports: [], unread: 0 }), { headers: { "content-type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Activité", () => {
  const account = (positionSeconds: number) => ({
    now: Date.now(), id: "a", name: "Anna", profile: { admin: false, disabled: false, notifications: {} }, presence: { state: "away", lastSeen: null, devices: [] }, nowPlaying: null,
    appSessions: [], seances: [], watchlist: [], requests: [], quality: [], auth: [], notificationsReceived: [], reports: [], errors: [], devices: [],
    stats: { seances: 0, watchedSeconds: 0, weekSeances: 0, weekWatchedSeconds: 0, problems: 0, firstSeen: null, devices: [] }, habits: { heatmap: [], topTitles: [] }, seriesInProgress: [],
    library: { playedMovies: 0, playedEpisodes: 0, recent: [], resume: [{ itemId: "heat", title: "Heat", kind: "movie", year: 1995, imageTag: null, positionSeconds, runtimeSeconds: 9000, lastPlayed: null, played: false }] },
  });

  it("le crayon propose la position du moment, et un champ vidé ne s'enregistre pas", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    answers["/api/admin/activity/accounts/a"] = account(600);
    show(<ActivityAccount id="a" />);
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    fireEvent.click(screen.getByText("activity.tabs.resume"));
    answers["/api/admin/activity/accounts/a"] = account(3000);
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    fireEvent.click(screen.getByTitle("activity.media.setPosition"));
    const field = screen.getByLabelText("activity.media.minutes") as HTMLInputElement;
    expect(field.value).toBe("50");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByText("activity.media.save"));
    expect(api.action).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "0" } });
    await act(async () => fireEvent.click(screen.getByText("activity.media.save")));
    expect(JSON.parse(api.action.mock.calls[0][1].body)).toMatchObject({ action: "setPosition", seconds: 0 });
  });

  it("une étape renvoyée au lancement suivant garde l'heure de ce qu'elle décrit", async () => {
    const t = Date.parse("2026-12-20T20:00:00Z");
    const lines = [
      { timestamp: new Date(t).toISOString(), kind: "start" },
      { timestamp: new Date(t + 9 * 3600_000).toISOString(), kind: "stop", why: "lost", lateByMs: 7 * 3600_000, watched: 7000 },
    ];
    const [seance] = buildSeances(lines.map((l, i) => ({ ...l, session: "s", user: "anna", itemId: "heat", title: "Heat", _t: Date.parse(l.timestamp), _file: "p", _line: i })) as LogRecord[]);
    answers["/api/admin/activity/seances/s"] = { seance, lines, runtime: 9000, reports: [] };
    show(<ActivitySeance id="s" />);
    expect(await screen.findByText("+2:00:00")).toBeTruthy();
  });
});

describe("signalements", () => {
  const draft = {
    id: 7, status: "draft", suggestion: true, zone: "suggestion", element: "suggestHome", elementOther: null, issue: null, issueOther: null, itemId: null, itemTitle: null, itemKind: null,
    description: "Un souci", excerpt: "", userName: "Anna", createdAt: 1, updatedAt: 1, sentAt: null, unread: false, seanceId: null, openedBy: "user", mine: true, messages: [],
    images: [{ id: 3, messageId: null, name: "capture.png", url: "/x.png" }],
  } as unknown as ReportDetail;

  it("un envoi qui finit après le départ ne touche plus à l'écran ouvert depuis", async () => {
    answers["/api/reports/7"] = draft;
    window.history.replaceState(null, "", "/#signalement=brouillon:7");
    show(<PlayerReportPanel raw="brouillon:7" />);
    const back = vi.spyOn(window.history, "back");
    for (const button of ["report.ui.saveDraft", "report.ui.send"]) {
      window.history.replaceState(null, "", "/#signalement=brouillon:7");
      const finish = pending();
      fireEvent.click(await screen.findByText(button));
      window.history.replaceState(null, "", "/#film=12");
      await finish({ ...draft, updatedAt: button === "report.ui.send" ? 3 : 2 });
      expect(window.location.hash).toBe("#film=12");
    }
    expect(back).not.toHaveBeenCalled();
  });

  it("resté sur l'assistant, l'envoi d'un brouillon ouvre bien son ticket", async () => {
    answers["/api/reports/7"] = draft;
    window.history.replaceState(null, "", "/#signalement=brouillon:7");
    show(<PlayerReportPanel raw="brouillon:7" />);
    // Le ticket parti remplace l'assistant avant la navigation : elle a lieu quand même.
    api.action.mockResolvedValue({ ...draft, status: "open", updatedAt: 2 });
    fireEvent.click(await screen.findByText("report.ui.send"));
    await waitFor(() => expect(window.location.hash).toBe("#signalement=7"));
  });

  it("une capture supprimée ne revient pas à la réouverture du brouillon", async () => {
    answers["/api/reports/7"] = draft;
    const first = show(<PlayerReportPanel raw="brouillon:7" />);
    fireEvent.click(await screen.findByLabelText("report.ui.removeImage"));
    await waitFor(() => expect(screen.queryByLabelText("report.ui.removeImage")).toBeNull());
    first.unmount();
    // Rouvert, il se monte sur la réponse gardée, avant toute relecture.
    show(<PlayerReportPanel raw="brouillon:7" />);
    expect(screen.getByText("report.ui.send")).toBeTruthy();
    expect(screen.queryByLabelText("report.ui.removeImage")).toBeNull();
  });

  it("pendant l'envoi d'une réponse, rien ne s'ajoute qui serait effacé à la fin", async () => {
    answers["/api/reports/7"] = { ...draft, status: "open", images: [] };
    show(<ReportThread id={7} />);
    const field = (await screen.findByPlaceholderText("report.ui.replyPlaceholder")) as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Voici" } });
    const finish = pending();
    fireEvent.click(screen.getByText("report.ui.reply"));
    const add = screen.getByText("report.ui.addImage").closest("button")!;
    expect([field.readOnly, add.disabled]).toEqual([true, true]);
    await finish({ ...draft, status: "open", images: [] });
    await waitFor(() => expect([field.value, field.readOnly, add.disabled]).toEqual(["", false, false]));
  });
});
