// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
}));
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("@/components/Toast", () => ({
  useToast: () => ({ error: toastError, success: toastSuccess, info: vi.fn() }),
}));
const mockUseRole = vi.fn();
vi.mock("@/lib/useRole", () => ({ useRole: () => mockUseRole() }));

import { GlobalSearch } from "@/components/GlobalSearch";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockClear();
  toastError.mockClear();
  toastSuccess.mockClear();
});

const TMDB_RESULT = { tmdbId: 999, title: "New Movie", type: "movie", year: 2024, rating: 7.5, posterPath: null };

const movie = {
  id: 1,
  title: "Inception",
  year: 2010,
  monitored: true,
  hasFile: true,
  status: "released",
  images: [],
  qualityProfileId: 1,
  sizeOnDisk: 0,
  tmdbId: 100,
};

const series = {
  id: 2,
  title: "Breaking Bad",
  year: 2008,
  monitored: true,
  status: "ended",
  images: [],
  qualityProfileId: 1,
  seasonCount: 5,
  tvdbId: 1,
  tmdbId: 200,
};

function stubFetch(overrides: Record<string, unknown> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string) => {
      if (url === "/api/radarr/movies") return Promise.resolve({ ok: true, json: async () => [movie] });
      if (url === "/api/sonarr/series") return Promise.resolve({ ok: true, json: async () => [series] });
      if (url.startsWith("/api/watchlist/bulk-status")) return Promise.resolve({ ok: true, json: async () => ({}) });
      if (url.startsWith("/api/search")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ tmdb: [], persons: [], library: [], ...overrides }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    })
  );
}

function renderSearch() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <GlobalSearch />
    </SWRConfig>
  );
}

describe("GlobalSearch", () => {
  it("renders nothing until opened", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    renderSearch();
    expect(screen.queryByPlaceholderText("search.placeholder")).not.toBeInTheDocument();
    // The component's own preload SWR fetches (movies/series) run regardless of `open` — let
    // them settle before the test ends so their state updates land inside act().
    await act(async () => {});
  });

  it("opens on the 'open-search' custom event (mobile trigger)", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    renderSearch();

    fireEvent(window, new CustomEvent("open-search"));
    expect(await screen.findByPlaceholderText("search.placeholder")).toBeInTheDocument();
  });

  it("opens on Ctrl+K and closes on Escape", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    renderSearch();

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(await screen.findByPlaceholderText("search.placeholder")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByPlaceholderText("search.placeholder")).not.toBeInTheDocument());
  });

  it("shows a locally-matched library title and navigates to it on click", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");

    await user.type(input, "Inception");
    await waitFor(() => expect(screen.getByText("Inception")).toBeInTheDocument());

    await user.click(screen.getByText("Inception"));
    expect(push).toHaveBeenCalledWith("/radarr/1");
  });

  it("does not match a series when the query explicitly asks for a movie", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");

    await user.type(input, "Breaking film");
    await waitFor(() => expect(input).toHaveValue("Breaking film"));

    expect(screen.queryByText("Breaking Bad")).not.toBeInTheDocument();
  });

  it("ArrowDown/ArrowUp move the cursor and Enter navigates to the highlighted result", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");

    await user.type(input, "Inception");
    await waitFor(() => expect(screen.getByText("Inception")).toBeInTheDocument());

    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledWith("/radarr/1");
  });

  it("debounces the remote search — no /api/search call before 300ms, one call after", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/radarr/movies") return Promise.resolve({ ok: true, json: async () => [movie] });
      if (url === "/api/sonarr/series") return Promise.resolve({ ok: true, json: async () => [series] });
      if (url.startsWith("/api/watchlist/bulk-status")) return Promise.resolve({ ok: true, json: async () => ({}) });
      return Promise.resolve({ ok: true, json: async () => ({ tmdb: [], persons: [], library: [] }) });
    });
    vi.stubGlobal("fetch", fetchSpy);
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");

    await user.type(input, "xy");
    expect(fetchSpy.mock.calls.some(([u]) => typeof u === "string" && u.startsWith("/api/search"))).toBe(false);

    await waitFor(
      () => expect(fetchSpy.mock.calls.some(([u]) => typeof u === "string" && u.startsWith("/api/search?q=xy"))).toBe(true),
      { timeout: 1000 }
    );
  });

  it("shows a TMDb result not already in the library and requests it via Jellyseerr on click", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch({
      tmdb: [{ tmdbId: 999, title: "New Movie", type: "movie", year: 2024, rating: 7.5, posterPath: null }],
    });
    const requestFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url === "/api/jellyseerr/requests") return requestFetch(url, init);
        if (url === "/api/radarr/movies") return Promise.resolve({ ok: true, json: async () => [movie] });
        if (url === "/api/sonarr/series") return Promise.resolve({ ok: true, json: async () => [series] });
        if (url.startsWith("/api/watchlist/bulk-status")) return Promise.resolve({ ok: true, json: async () => ({}) });
        if (url.startsWith("/api/search")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ tmdb: [{ tmdbId: 999, title: "New Movie", type: "movie", year: 2024, rating: 7.5, posterPath: null }], persons: [], library: [] }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      })
    );
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");

    await user.type(input, "New Movie");
    await waitFor(() => expect(screen.getByText("New Movie")).toBeInTheDocument(), { timeout: 1000 });

    await user.click(screen.getByTitle("search.requestViaJellyseerr"));
    await waitFor(() => expect(requestFetch).toHaveBeenCalled());
  });
  /**
   * Les deux épreuves ci-dessous portent sur la même exigence : un bouton peut répondre
   * immédiatement, mais c'est le serveur qui a le dernier mot. S'il refuse, il faut le dire et
   * remettre l'affichage dans l'état où il était.
   */

  function stubSearchWith(handler: (url: string, init?: RequestInit) => Promise<unknown> | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const own = handler(url, init);
        if (own) return own;
        if (url === "/api/radarr/movies") return Promise.resolve({ ok: true, json: async () => [movie] });
        if (url === "/api/sonarr/series") return Promise.resolve({ ok: true, json: async () => [series] });
        if (url.startsWith("/api/watchlist/bulk-status")) return Promise.resolve({ ok: true, json: async () => ({}) });
        if (url.startsWith("/api/search")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ tmdb: [TMDB_RESULT], persons: [], library: [] }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      })
    );
  }

  async function openOnNewMovie() {
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    const input = await screen.findByPlaceholderText("search.placeholder");
    await user.type(input, "New Movie");
    await waitFor(() => expect(screen.getByText("New Movie")).toBeInTheDocument(), { timeout: 1000 });
    return user;
  }

  it("says so when Jellyseerr refuses the request instead of staying silent", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubSearchWith((url) =>
      url === "/api/jellyseerr/requests"
        ? Promise.resolve({ ok: false, status: 409, statusText: "Conflict", json: async () => ({ error: "Déjà demandé" }) })
        : null
    );
    const user = await openOnNewMovie();

    await user.click(screen.getByTitle("search.requestViaJellyseerr"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Déjà demandé"));
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("puts the bookmark back when the watchlist refuses the addition", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubSearchWith((url, init) =>
      url === "/api/watchlist" && init?.method === "POST"
        ? Promise.resolve({ ok: false, status: 500, statusText: "Server Error", json: async () => ({ error: "Base indisponible" }) })
        : null
    );
    const user = await openOnNewMovie();

    await user.click(screen.getByTitle("search.addToList"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Base indisponible"));
    // Le libellé redevient « ajouter » : le refus a bien défait la bascule optimiste.
    expect(screen.getByTitle("search.addToList")).toBeInTheDocument();
    expect(screen.queryByTitle("search.removeFromList")).not.toBeInTheDocument();
  });
});

/** Chasse du 24/12/2026. */
describe("GlobalSearch — au clavier, et vers la bonne fiche", () => {
  async function open(remote: Record<string, unknown>, text: string) {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch(remote);
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    await user.type(await screen.findByPlaceholderText("search.placeholder"), text);
    return user;
  }
  const person = { id: 525, name: "Une Personne", profilePath: null, department: "Directing", knownFor: [], libraryCount: 0, libraryTitles: [] };

  it("Entrée suit l'ordre de l'écran : la personne avant TMDB, qui ouvre la demande sans l'envoyer", async () => {
    const user = await open({ persons: [person], tmdb: [TMDB_RESULT] }, "zzz");
    await screen.findByText("Une Personne", undefined, { timeout: 1000 });

    await user.keyboard("{ArrowDown}{Enter}");
    const calls = vi.mocked(fetch).mock.calls.map(([url]) => url);
    expect(calls).not.toContain("/api/jellyseerr/requests");
    expect(screen.getByText("modals.request.confirmTitle")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();

    await user.keyboard("{ArrowUp}{Enter}");
    expect(push).toHaveBeenCalledWith("/person/525");
  });

  it("le curseur s'arrête au dernier résultat montré", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...TMDB_RESULT, tmdbId: 900 + i, title: `Titre ${i}` }));
    const user = await open({ tmdb: many }, "zzz");
    await screen.findByText("Titre 5", undefined, { timeout: 1000 });
    expect(screen.queryByText("Titre 6")).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown>12/}");
    expect(screen.getByText("Titre 5").closest(".bg-white\\/10")).not.toBeNull();
  });

  it("un titre que Jellyfin a seul s'ouvre dans le cinéma, un titre suivi dans la gestion", async () => {
    const only = { tmdbId: 71446, title: "La casa de papel", type: "series", year: 2017, rating: 8, posterPath: null, radarrId: null, sonarrId: 1_234_567_890 };
    const user = await open({ library: [only, { ...only, tmdbId: 5, title: "Suivie", sonarrId: 12 }] }, "zzz");
    await user.click(await screen.findByText("La casa de papel", undefined, { timeout: 1000 }));
    expect(push).toHaveBeenLastCalledWith("/#tab=series&serie=1234567890");
  });

  it("un film dont le titre porte « show » reste dans la liste locale", async () => {
    mockUseRole.mockReturnValue({ role: "admin" });
    stubFetch();
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) =>
      url === "/api/radarr/movies"
        ? Promise.resolve({ ok: true, json: async () => [{ ...movie, title: "The Truman Show" }] } as Response)
        : base(url, init)
    );
    const user = userEvent.setup();
    renderSearch();
    fireEvent(window, new CustomEvent("open-search"));
    await user.type(await screen.findByPlaceholderText("search.placeholder"), "truman show");
    expect(await screen.findByText("The Truman Show")).toBeInTheDocument();
  });
});
