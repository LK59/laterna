// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** La vue mois du calendrier de la gestion : ses boutons disent ce qui est vrai (24/12/2026). */
const now = new Date();
const DAY = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-15`;
const film = (n: number) => ({
  id: `tmdb-upcoming-${n}`, date: DAY, title: `Film ${n}`, type: "movie", source: "upcoming", posterPath: null, href: null, release: "soon", detail: null, tmdbId: n,
});
const swr = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("swr", () => ({ default: () => ({ isLoading: false, mutate: vi.fn(), ...swr.value }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k, useLocale: () => ({ locale: "fr" }) }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/components/WatchlistButton", () => ({ WatchlistButton: () => null }));
vi.mock("@/components/ServiceNotConfigured", () => ({ NotConfiguredNote: () => null }));
const apiAction = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/apiAction", () => ({ apiAction }));

import CalendarPage from "@/app/(dashboard)/calendar/page";

beforeEach(() => {
  apiAction.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  swr.value = { data: { events: [1, 2, 3, 4, 5].map(film) } };
});
afterEach(cleanup);

describe("la vue mois du calendrier", () => {
  it("« Demandé » reste au film demandé, et ne passe pas au suivant", async () => {
    render(<CalendarPage />);
    fireEvent.click(screen.getByText("Film 1"));
    fireEvent.click(screen.getByText("calendar.actionRequest"));
    await waitFor(() => expect(screen.getByText("calendar.actionRequested")).toBeTruthy());

    fireEvent.click(screen.getByText("Film 2"));
    const button = screen.getByText("calendar.actionRequest") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(apiAction).toHaveBeenCalledTimes(2));

    // Revenir au premier : il est bien demandé.
    fireEvent.click(screen.getAllByText("Film 1")[0]);
    await waitFor(() => expect(screen.getByText("calendar.actionRequested")).toBeTruthy());
  });

  it("« +N » déplie tout le jour, et le replie", () => {
    render(<CalendarPage />);
    expect(screen.queryByText("Film 5")).toBeNull();
    fireEvent.click(screen.getByText("calendar.moreItems"));
    expect(screen.getByText("Film 4")).toBeTruthy();
    expect(screen.getByText("Film 5")).toBeTruthy();
    fireEvent.click(screen.getByText("calendar.lessItems"));
    expect(screen.queryByText("Film 5")).toBeNull();
  });

  it("un mois sans rien à montrer à cause d'une panne le dit", () => {
    // Ce que `keepPreviousData` laisse quand le mois suivant échoue : les évènements d'un autre mois.
    swr.value = { error: new Error("502"), data: { events: [{ ...film(1), date: "2001-01-15" }] } };
    render(<CalendarPage />);
    expect(screen.getByText("errors.loadFailed")).toBeTruthy();
  });
});
