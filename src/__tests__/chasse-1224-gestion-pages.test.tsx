// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { SWRConfig } from "swr";

/** Chasse aux défauts du 24/12/2026 : les pages Films, Séries, Demandes et Santé de la gestion. */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "123" }),
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string, vars?: Record<string, string | number>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
  useLocale: () => ({ locale: "fr", setLocale: () => {} }),
}));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock("@/components/Toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/useRole", () => ({ useRole: () => ({ isReadOnly: false, role: "admin", jfId: null, jfUser: null }) }));
let playerMode = "closed";
vi.mock("@/components/PlaybackProvider", async (original) => ({
  ...(await original<typeof import("@/components/PlaybackProvider")>()),
  usePlaybackMode: () => playerMode,
}));
vi.mock("@/components/PlayButton", () => ({ PlayButton: ({ label }: { label?: string }) => <button>{label ?? "lire"}</button> }));

import RadarrPage from "@/app/(dashboard)/radarr/page";
import RadarrMovieDetailPage from "@/app/(dashboard)/radarr/[id]/page";
import SonarrPage from "@/app/(dashboard)/sonarr/page";
import SonarrSeriesDetailPage from "@/app/(dashboard)/sonarr/[id]/page";
import HealthPage from "@/app/(dashboard)/health/page";
import { CapabilitySection } from "@/components/CapabilityStatus";
import { GlobalSearch } from "@/components/GlobalSearch";
import { Modal } from "@/components/Modal";
import { RequestFlowModal } from "@/components/RequestFlowModal";
import { SettingsGroupCard } from "@/components/settings/SettingsGroupCard";
import { useListKeyNav } from "@/lib/useListKeyNav";
import { usePageShortcuts } from "@/lib/usePageShortcuts";

const swr = (node: ReactNode, cache = new Map<string, never>()) => (
  <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, keepPreviousData: true, shouldRetryOnError: false }}>{node}</SWRConfig>
);

type Reply = (url: string, init?: RequestInit) => unknown;
/** Un serveur de poche : ce que rend `reply`, ou `{}`. Une `Response` passe telle quelle. */
function serve(reply: Reply) {
  const spy = vi.fn(async (url: string, init?: RequestInit) => {
    const body = await reply(url, init);
    return body instanceof Response ? body : Response.json(body ?? {});
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

let reachBottom: () => void = () => {};
beforeEach(() => {
  playerMode = "closed";
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        reachBottom = () => cb([{ isIntersecting: true }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const key = (k: string, init: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  act(() => void (document.activeElement ?? document.body).dispatchEvent(e));
  return e;
};

const show = (id: number, extra: object = {}) => ({ id, title: `Série ${id}`, year: 2020, images: [], tmdbId: 1000 + id, status: "ended", genres: [], ...extra });

describe("la liste des séries", () => {
  it("garde les séries déjà défilées quand les notes arrivent", async () => {
    const list = Array.from({ length: 140 }, (_, i) => show(i + 1));
    const spy = serve((url) => (url === "/api/sonarr/series" ? list : url.startsWith("/api/watchlist/ratings") ? { [url]: "8.0" } : {}));
    render(swr(<SonarrPage />));
    await waitFor(() => expect(document.querySelectorAll("[data-nav-idx]")).toHaveLength(60));
    const asked = () => spy.mock.calls.filter(([url]) => String(url).startsWith("/api/watchlist/ratings")).length;
    await waitFor(() => expect(asked()).toBe(1));
    act(() => reachBottom());
    await waitFor(() => expect(asked()).toBe(2));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(document.querySelectorAll("[data-nav-idx]")).toHaveLength(120);
    // Un autre tri repart du début.
    fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: "title" } });
    expect(document.querySelectorAll("[data-nav-idx]")).toHaveLength(60);
  });

  it("ne dit pas complète une série sans épisode compté", async () => {
    localStorage.setItem("sonarr-status", JSON.stringify("complete"));
    serve((url) =>
      url === "/api/sonarr/series"
        ? [show(1, { statistics: { episodeCount: 0, episodeFileCount: 0 } }), show(2, { statistics: { episodeCount: 3, episodeFileCount: 3 } }), show(3, { statistics: { episodeCount: 3, episodeFileCount: 1 } })]
        : {}
    );
    render(swr(<SonarrPage />));
    await waitFor(() => expect(document.querySelectorAll("[data-nav-idx]").length).toBeGreaterThan(0));
    expect([...document.querySelectorAll("[data-nav-idx]")].map((a) => a.getAttribute("href"))).toEqual(["/sonarr/2"]);
  });
});

it("la liste des films range un « Remux-1080p » en 1080p", async () => {
  const film = (id: number, name: string) => ({ id, title: `Film ${id}`, year: 2020, images: [], tmdbId: id, hasFile: true, movieFile: { quality: { quality: { name } } } });
  const films = [film(1, "Remux-1080p"), film(2, "Remux-2160p"), film(3, "Bluray-720p")];
  const shown = async (filter: string) => {
    localStorage.setItem("radarr-quality", JSON.stringify(filter));
    serve((url) => (url === "/api/radarr/movies" ? films : {}));
    render(swr(<RadarrPage />));
    await waitFor(() => expect(document.querySelectorAll("[data-nav-idx]").length).toBeGreaterThan(0));
    const hrefs = [...document.querySelectorAll("[data-nav-idx]")].map((a) => a.getAttribute("href"));
    cleanup();
    return hrefs;
  };
  expect(await shown("1080p")).toEqual(["/radarr/1"]);
  expect(await shown("4K")).toEqual(["/radarr/2"]);
  expect(await shown("720p")).toEqual(["/radarr/3"]);
});

describe("deux réglages changés à la suite", () => {
  /** Radarr et Sonarr ne prennent que l'objet entier, et le gardent tel quel. */
  function keeper(url: string, initial: Record<string, unknown>, others: Reply = () => undefined) {
    const state = { stored: initial, refuse: false };
    serve(async (asked, init) => {
      if (asked !== url) return others(asked);
      await new Promise((r) => setTimeout(r, 5));
      if (init?.method !== "PUT") return state.stored;
      if (state.refuse) return Response.json({ error: "non" }, { status: 502 });
      state.stored = JSON.parse(init.body as string);
      return state.stored;
    });
    return state;
  }
  const profiles = { qualityProfiles: [{ id: 1, name: "HD" }, { id: 2, name: "UHD" }], rootFolders: [] };
  const seasons = [1, 2].map((seasonNumber) => ({ seasonNumber, monitored: true }));
  const series = { ...show(123), tmdbId: 0, monitored: true, qualityProfileId: 1, seasons };
  const seriesOthers: Reply = (url) =>
    url.endsWith("/meta")
      ? profiles
      : url.endsWith("/episodes")
        ? [1, 2].map((n) => ({ id: n, seriesId: 123, seasonNumber: n, episodeNumber: 1, title: `Ep ${n}`, monitored: true, hasFile: true }))
        : url.endsWith("/info")
          ? { episodeSubtitles: [], activeDownloads: [] }
          : { item: null };

  it("fiche film : le profil puis « Surveillé » gardent les deux", async () => {
    const state = keeper(
      "/api/radarr/movies/123",
      { id: 123, title: "Film", year: 2020, images: [], monitored: true, qualityProfileId: 1, status: "released", hasFile: true },
      (url) => (url.endsWith("/meta") ? profiles : url.endsWith("/info") ? { subtitles: [], audioLanguages: [] } : { item: null })
    );
    render(swr(<RadarrMovieDetailPage />));
    await screen.findByText("UHD");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(state.stored).toMatchObject({ monitored: false, qualityProfileId: 2 });
  });

  it("fiche série : deux saisons et « Surveillé » gardent les trois", async () => {
    const state = keeper("/api/sonarr/series/123", series, seriesOthers);
    render(swr(<SonarrSeriesDetailPage />));
    await waitFor(() => expect(screen.getAllByRole("switch")).toHaveLength(3));
    for (const s of screen.getAllByRole("switch")) fireEvent.click(s);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(3));
    expect(state.stored).toMatchObject({ monitored: false, seasons: seasons.map((s) => ({ ...s, monitored: false })) });
  });

  it("un réglage refusé le dit, et ne repart pas avec le suivant", async () => {
    const state = keeper("/api/sonarr/series/123", series, seriesOthers);
    render(swr(<SonarrSeriesDetailPage />));
    await waitFor(() => expect(screen.getAllByRole("switch")).toHaveLength(3));
    const [monitored, season] = screen.getAllByRole("switch");
    state.refuse = true;
    fireEvent.click(monitored);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    state.refuse = false;
    fireEvent.click(season);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(state.stored.monitored).toBe(true);
    expect((state.stored.seasons as typeof seasons).filter((s) => !s.monitored)).toHaveLength(1);
  });
});

it("la fiche série sans S1·É1 propose le premier épisode régulier, pas un spécial", async () => {
  const ep = (s: number, n: number) => ({ Id: `s${s}e${n}`, Name: "x", ParentIndexNumber: s, IndexNumber: n });
  serve((url) => {
    if (url === "/api/sonarr/series/123") return { ...show(123), monitored: true, qualityProfileId: 1, seasons: [] };
    if (url === "/api/sonarr/series/123/episodes") return [];
    if (url.endsWith("/info")) return { episodeSubtitles: [], activeDownloads: [] };
    if (url.startsWith("/api/jellyfin/items")) return { item: { Id: "jf", Name: "x" } };
    if (url === "/api/jellyfin/series/jf/episodes") return { episodes: [ep(0, 1), ep(2, 2), ep(2, 1)], nextUp: null };
    return {};
  });
  render(swr(<SonarrSeriesDetailPage />));
  expect(await screen.findByText("common.play EP1 S2")).toBeTruthy();
});

it("la fiche film ne montre pas pleine la barre d'un téléchargement de taille inconnue", async () => {
  serve((url) => {
    if (url === "/api/radarr/movies/123") return { id: 123, title: "Film", year: 2020, images: [], monitored: true, qualityProfileId: 1, status: "released", hasFile: false };
    if (url.endsWith("/info")) return { subtitles: [], audioLanguages: [], activeDownload: { title: "magnet", status: "queued", trackedDownloadStatus: "ok", size: 0, sizeleft: 0, indexer: "x" } };
    return {};
  });
  render(swr(<RadarrMovieDetailPage />));
  await waitFor(() => expect(document.querySelector<HTMLElement>(".h-1\\.5.bg-accent-500")?.style.width).toBe("0%"));
});

describe("les raccourcis d'une page", () => {
  const Page = ({ onKey }: { onKey: (k: string) => void }) => {
    usePageShortcuts((e) => onKey(e.key));
    return <input aria-label="champ" />;
  };

  it("laissent les combinaisons au navigateur, et se taisent dans un champ, sous une fenêtre et sous le film", () => {
    const onKey = vi.fn();
    const { rerender } = render(<Page onKey={onKey} />);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) key("f", init);
    act(() => screen.getByLabelText("champ").focus());
    key("f");
    act(() => screen.getByLabelText("champ").blur());
    rerender(<><Page onKey={onKey} /><Modal title="Fenêtre" onClose={() => {}}>x</Modal></>);
    key("f");
    playerMode = "full";
    rerender(<Page onKey={onKey} />);
    key("f");
    expect(onKey).not.toHaveBeenCalled();
    playerMode = "mini";
    rerender(<Page onKey={onKey} />);
    key("f");
    expect(onKey).toHaveBeenCalledExactlyOnceWith("f");
  });

  const List = () => {
    const cursor = useListKeyNav(3, (i) => `/radarr/${i}`);
    return <><button>autre</button><output>{cursor}</output></>;
  };

  it("Alt+← ne sélectionne rien et reste au navigateur", () => {
    render(<List />);
    expect(key("ArrowLeft", { altKey: true }).defaultPrevented).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("-1");
  });

  it("Entrée n'a qu'une cible : le bouton qui a le focus, ou la carte désignée ensuite aux flèches", () => {
    render(<List />);
    key("ArrowRight");
    const other = screen.getByText("autre");
    act(() => other.focus());
    key("Enter");
    expect(push).not.toHaveBeenCalled();
    key("ArrowRight");
    expect(document.activeElement).toBe(document.body);
    key("Enter");
    expect(push).toHaveBeenCalledExactlyOnceWith("/radarr/1");
  });
});

describe("sous un voile qui n'est pas une fenêtre", () => {
  it("la recherche ouverte : ni flèches ni Entrée pour la grille cachée, et Échap la ferme toujours", async () => {
    serve(() => []);
    const onKey = vi.fn();
    const Page = () => { usePageShortcuts((e) => onKey(e.key)); return null; };
    render(swr(<><Page /><GlobalSearch /></>));
    key("ArrowRight");
    expect(onKey).toHaveBeenCalledTimes(1);
    await act(async () => void window.dispatchEvent(new Event("open-search")));
    expect(screen.getByRole("textbox")).toBeTruthy();
    // Le focus a quitté le champ : un clic dans le vide du panneau, ou la tabulation.
    act(() => (document.activeElement as HTMLElement).blur());
    key("ArrowRight");
    key("Enter");
    expect(onKey).toHaveBeenCalledTimes(1);
    key("Escape");
    expect(screen.queryByRole("textbox")).toBeNull();
    key("ArrowRight");
    expect(onKey).toHaveBeenLastCalledWith("ArrowRight");
  });

  it.each(["radarr", "sonarr"])("la suppression à confirmer d'une fiche %s se signale", (service) => {
    // Les deux voiles sont écrits dans les pages : c'est leur marque que lit `usePageShortcuts`.
    const page = readFileSync(`src/app/(dashboard)/${service}/[id]/page.tsx`, "utf8");
    const veils = page.match(/<div[^>]*fixed inset-0[^>]*>/g) ?? [];
    expect(veils.length).toBeGreaterThan(0);
    for (const veil of veils) expect(veil).toContain("data-page-overlay");
  });
});

it("Échap ne ferme que la fenêtre du dessus", () => {
  vi.useFakeTimers();
  try {
    const outer = vi.fn();
    const Two = () => {
      const [inner, setInner] = useState(false);
      return (
        <Modal title="Saga" onClose={outer}>
          <button onClick={() => setInner(true)}>ouvrir</button>
          {inner && <Modal title="Demander" onClose={() => setInner(false)}>dedans</Modal>}
        </Modal>
      );
    };
    render(<Two />);
    fireEvent.click(screen.getByText("ouvrir"));
    key("Escape");
    // Pendant sa sortie, une seconde touche ne ferme pas celle du dessous.
    key("Escape");
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.queryByText("dedans")).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    key("Escape");
    act(() => void vi.advanceTimersByTime(300));
    expect(outer).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

describe("un relevé qui échoue", () => {
  it("n'affiche pas « tout fonctionne », ni sur l'état des fonctions ni dans le détail technique", async () => {
    serve((url) => (url.startsWith("/api/status/public") || url === "/api/health" ? Response.json({}, { status: 500 }) : []));
    render(swr(<CapabilitySection />));
    expect(await screen.findByText("health.unavailable")).toBeTruthy();
    expect(screen.queryByText("health.overall.ok")).toBeNull();
    cleanup();
    render(swr(<HealthPage />));
    await waitFor(() => expect(screen.getAllByText("health.unavailable")).toHaveLength(2));
    expect(screen.queryByText("health.overall.ok")).toBeNull();
  });
});

describe("la demande d'une série", () => {
  const url = "/api/jellyseerr/media?tmdbId=7&type=series";
  const answer = (first: number | null) => ({ status: 1, seasons: [{ seasonNumber: 1, name: "S1", episodeCount: 8, status: first }, { seasonNumber: 2, name: "S2", episodeCount: 8, status: null }] });

  it("n'envoie que les saisons encore cochées à l'écran, et redemande l'état après l'envoi", async () => {
    const cache = new Map([[url, { data: answer(null) } as never]]);
    const sent: unknown[] = [];
    serve((asked, init) => {
      if (asked === "/api/jellyseerr/requests") sent.push(JSON.parse(init!.body as string).seasons);
      return asked === url ? answer(2) : {};
    });
    const onClose = vi.fn();
    render(swr(<RequestFlowModal mediaType="series" tmdbId={7} title="Série" onClose={onClose} />, cache));
    await screen.findByText("modals.request.alreadyRequested");
    const submit = () => screen.getByText("modals.request.requestMore") as HTMLButtonElement;
    fireEvent.click(screen.getByRole("checkbox"));
    expect(submit().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(submit());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([[2]]);
  });
});

it("« Autre… » garde ce qu'on tape, même quand c'est aussi un nom de la liste", () => {
  const Card = () => {
    const [draft, setDraft] = useState<Record<string, string>>({ SUBTITLE_GEN_MODEL: "claude-opus-5" });
    return (
      <SettingsGroupCard
        group="subtitles"
        keys={["SUBTITLE_GEN_MODEL"]}
        choices={{ SUBTITLE_GEN_MODEL: ["claude-opus-5", "claude-haiku-4-5"] }}
        views={new Map()}
        draft={draft}
        onDraft={(k, v) => setDraft((d) => ({ ...d, [k]: v }))}
        onReset={() => {}}
      />
    );
  };
  render(<Card />);
  const field = () => screen.getByLabelText("setup.otherValue") as HTMLInputElement;
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "__other" } });
  expect(field().value).toBe("");
  fireEvent.change(field(), { target: { value: "claude-haiku-4-5" } });
  expect(field().value).toBe("claude-haiku-4-5");
  fireEvent.change(field(), { target: { value: "claude-haiku-4-5-2025" } });
  expect(field().value).toBe("claude-haiku-4-5-2025");
});
