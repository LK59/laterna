// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

/**
 * Les écrans des livres (chasse aux défauts du 24/12/2026, DECISIONS.md §127 et §10) : l'accueil ne prend pas les
 * flèches de ce qui le recouvre, le lecteur ne saute pas de page au relâchement d'une touche et ne rouvre pas à
 * une position effacée, et une réponse à une demande qui échoue le dit.
 */
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k),
  useLocale: () => ({ locale: "fr" }),
}));
const swr = vi.hoisted(() => ({ byKey: {} as Record<string, unknown> }));
vi.mock("swr", () => ({
  default: (key: string | null) => ({ data: key ? swr.byKey[key] : undefined, error: undefined, isLoading: false, mutate: async () => {} }),
  mutate: async () => {},
  useSWRConfig: () => ({ mutate: async () => {} }),
}));
vi.mock("swr/infinite", () => ({ default: () => ({ data: [swr.byKey.page], error: undefined, isLoading: false, size: 1, setSize: () => {}, mutate: async () => {} }) }));
const playback = vi.hoisted(() => ({ mode: "closed" }));
vi.mock("@/components/PlaybackProvider", () => ({ usePlaybackMode: () => playback.mode }));
vi.mock("@/components/books/BookSheet", () => ({ BookSheetHost: () => null }));
vi.mock("@/lib/books/epubCheck", async (original) => ({ ...(await original<typeof import("@/lib/books/epubCheck")>()), epubProblem: async () => null }));
vi.mock("@/lib/books/readerPreload", () => ({ preloadBookFile: async () => new Blob(["PK"]) }));
const engine = vi.hoisted(() => ({ goToFraction: vi.fn(), init: vi.fn(), goRight: vi.fn() }));
vi.mock("@/lib/books/foliate/view.js", () => {
  class View extends HTMLElement {
    renderer = document.createElement("div");
    book = { dir: "ltr", toc: [], sections: [] };
    open = async () => {};
    close = () => {};
    init = async (o: unknown) => void engine.init(o);
    goToFraction = async (f: number) => void engine.goToFraction(f);
    goRight = async () => void engine.goRight();
    goLeft = async () => {};
    clearSearch = () => {};
    getSectionFractions = () => [];
    resolveNavigation = () => undefined;
  }
  if (!customElements.get("foliate-view")) customElements.define("foliate-view", View);
  return { makeBook: async () => ({ toc: [], sections: [], metadata: {} }) };
});

import { BooksHome } from "@/components/books/BooksHome";
import { BookRequestsPanel } from "@/components/books/BookRequests";
import { BookReader } from "@/components/books/BookReader";
import { BooksScreen } from "@/components/books/BooksScreen";
import { cinemaNavigate } from "@/lib/cinemaRoute";
import { rememberedPosition, rememberPosition } from "@/lib/books/bookSync";
import { __testing as offlineTesting } from "@/lib/books/offlineBooks";

const ID = "ab".repeat(16);
const book = { id: ID, name: "Livre 1", coverTag: null, fileTag: null, seriesName: null, index: null, year: 2009, authors: ["A"], genres: [], addedAt: null, played: false, progress: null };

beforeEach(() => {
  localStorage.clear();
  offlineTesting.reset();
  vi.clearAllMocks();
  playback.mode = "closed";
  swr.byKey = {};
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.scrollTo = () => {};
  window.history.replaceState(null, "", "/#livres=1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("l'accueil des livres recouvert", () => {
  function home() {
    swr.byKey["/api/books/home"] = { total: 1, resume: [], recent: [book], rows: [], hidden: 0 };
    const { container } = render(<BooksHome variant="desktop" />);
    const pane = container.querySelector<HTMLElement>("[data-books-home]")!;
    return { pane, card: pane.querySelector<HTMLElement>("[data-tv-card]")! };
  }
  it("à découvert, la première flèche entre dans la première rangée", () => {
    const { pane, card } = home();
    expect(pane.hasAttribute("inert")).toBe(false);
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(document.activeElement).toBe(card);
  });
  it.each(["recherche=1", "liste=1", "film=12", "serie=12", "tous=1", `livre=${ID}`])("sous « %s », il est inerte et ne prend aucune flèche", (over) => {
    window.history.replaceState(null, "", `/#livres=1&${over}`);
    const { pane } = home();
    expect(pane.hasAttribute("inert")).toBe(true);
    for (const key of ["ArrowDown", "ArrowRight"]) fireEvent.keyDown(window, { key });
    expect(document.activeElement).toBe(document.body);
  });
  it("sous le lecteur plein écran, il ne prend aucune flèche mais garde le focus de sa carte", () => {
    playback.mode = "full";
    const { pane } = home();
    expect(pane.hasAttribute("inert")).toBe(false);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(document.activeElement).toBe(document.body);
  });
  it("redécouvert, il les reprend", () => {
    window.history.replaceState(null, "", "/#livres=1&recherche=1");
    const { card } = home();
    act(() => cinemaNavigate({ search: false }));
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(document.activeElement).toBe(card);
  });
});

describe("le lecteur", () => {
  function server(progress: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/books/me") return Response.json({ account: "lecteur" });
        if (url.endsWith("/progress")) return progress === "panne" ? new Response("", { status: 502 }) : Response.json({ progress, now: Date.now() });
        if (url.endsWith("/bookmarks")) return Response.json({ bookmarks: [] });
        return Response.json({});
      })
    );
  }
  async function open() {
    const { container } = render(<BookReader id={ID} title="Livre 1" onClose={() => {}} />);
    const range = container.querySelector<HTMLInputElement>('input[type="range"]')!;
    await waitFor(() => expect(range.disabled).toBe(false));
    return { container, range };
  }

  it("relâcher une touche sur la barre de position ne navigue que si elle a bougé ; un clic rend le focus au livre", async () => {
    server(null);
    const { container, range } = await open();
    range.focus();
    fireEvent.keyUp(range, { key: "Tab" });
    fireEvent.keyDown(range, { key: "ArrowRight" });
    fireEvent.keyUp(range, { key: "ArrowRight" });
    expect(engine.goToFraction).not.toHaveBeenCalled();
    // Début, Fin : la touche a déplacé le curseur.
    fireEvent.change(range, { target: { value: "1000" } });
    fireEvent.keyUp(range, { key: "End" });
    expect(engine.goToFraction).toHaveBeenCalledExactlyOnceWith(1);
    fireEvent.change(range, { target: { value: "400" } });
    fireEvent.pointerUp(range);
    expect(engine.goToFraction).toHaveBeenLastCalledWith(0.4);
    expect(document.activeElement).not.toBe(range);
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it("dans un chapitre, une flèche tourne la page ; Alt, Ctrl ou ⌘ avec elle la laissent au navigateur", async () => {
    server(null);
    const { container } = await open();
    const chapter = document.implementation.createHTMLDocument("chapitre");
    act(() => void container.querySelector("foliate-view")!.dispatchEvent(new CustomEvent("load", { detail: { doc: chapter, index: 0 } })));
    const press = async (init: KeyboardEventInit) => {
      await act(async () => {
        chapter.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ...init }));
        await new Promise((r) => setTimeout(r, 20));
      });
      return engine.goRight.mock.calls.length;
    };
    for (const held of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) expect(await press(held)).toBe(0);
    expect(await press({})).toBe(1);
  });

  const at40 = { cfi: "epubcfi(/6/40)", fraction: 0.4, finished: false, at: 1000 };
  it("un livre marqué « non lu » ailleurs rouvre au début, pas à la page gardée ici", async () => {
    rememberPosition(ID, at40);
    server({ cfi: at40.cfi, fraction: 0.4, updatedAt: 1000, finished: false });
    await open();
    expect(engine.init).toHaveBeenLastCalledWith({ lastLocation: at40.cfi, showTextStart: false });
    cleanup();
    server(null);
    await open();
    expect(engine.init).toHaveBeenLastCalledWith({ lastLocation: null, showTextStart: true });
    expect(rememberedPosition(ID)).toBeNull();
  });
  it("le serveur en panne, la page gardée ici sert toujours", async () => {
    rememberPosition(ID, at40);
    server({ cfi: at40.cfi, fraction: 0.4, updatedAt: 1000, finished: false });
    await open();
    cleanup();
    server("panne");
    await open();
    expect(engine.init).toHaveBeenLastCalledWith({ lastLocation: at40.cfi, showTextStart: false });
  });
  it("la page d'un autre compte de l'appareil ne sert pas à celui-ci", async () => {
    localStorage.setItem("laterna:books:offline-account", "autre");
    rememberPosition(ID, at40);
    server(null);
    await open();
    expect(engine.init).toHaveBeenLastCalledWith({ lastLocation: null, showTextStart: true });
  });
});

describe("« Continuer la lecture » de la page des livres", () => {
  it("un livre à peine commencé dit 1 %, comme sur l'accueil et la fiche", () => {
    window.history.replaceState(null, "", "/livres");
    const begun = { ...book, progress: { cfi: "epubcfi(/6/2)", fraction: 0.002, updatedAt: 1, finished: false } };
    swr.byKey.page = { books: [], total: 0, library: 1, resume: [begun], seriesCounts: {} };
    const { getByText } = render(<BooksScreen />);
    expect(getByText('books.percentRead {"pct":1}')).toBeTruthy();
  });
});

describe("répondre à une demande de livre", () => {
  it.each([
    ["un refus", async () => new Response("", { status: 500 })],
    ["le réseau coupé", async () => Promise.reject(new TypeError("fetch"))],
  ])("%s se voit, et le bouton se réessaie", async (_name, answer) => {
    const request = { id: 1, account: "x", title: "Titre", author: "", note: "", status: "refused", reply: "", createdAt: 1 };
    swr.byKey["/api/books/requests"] = { mine: [], all: [request] };
    vi.stubGlobal("fetch", vi.fn(answer));
    const { getByText, findByRole, queryByRole } = render(<BookRequestsPanel onClose={() => {}} />);
    fireEvent.click(getByText("books.requests.all"));
    fireEvent.click(getByText("books.requests.markAdded"));
    expect((await findByRole("alert")).textContent).toBe("setup.errors.save");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    fireEvent.click(getByText("books.requests.markAdded"));
    await waitFor(() => expect(queryByRole("alert")).toBeNull());
  });
});
