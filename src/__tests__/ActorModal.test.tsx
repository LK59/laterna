// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
  useLocale: () => ({ locale: "fr", setLocale: () => {} }),
}));
const toastSuccess = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: toastSuccess, error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/ReleaseSearchModal", () => ({
  ReleaseSearchModal: ({ searchEndpoint, onClose }: { searchEndpoint: string; onClose: () => void }) => (
    <button onClick={onClose}>{searchEndpoint}</button>
  ),
}));

import { ActorModal } from "@/components/ActorModal";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toastSuccess.mockClear();
});

const credit = { year: 2000, posterPath: null, character: "Bob", voteAverage: 7, inLibrary: false, libraryHref: null };

function open(mediaType: "movie" | "tv", added: Record<string, number>) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        json: async () =>
          url === "/api/discover/add"
            ? added
            : url.endsWith("/enriched")
              ? { photos: [], instagram: null, imdb: null, wikipedia: null, wikiBio: null }
              : { credits: [{ ...credit, tmdbId: 5, title: "Un titre", mediaType }], biography: null, birthday: null, deathday: null, placeOfBirth: null, knownFor: null },
      })
    )
  );
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ActorModal tmdbPersonId={1} name="Une Actrice" photoUrl={null} onClose={vi.fn()} />
    </SWRConfig>
  );
}

/**
 * « Ajouter » mettait le film dans Radarr sans surveillance ni recherche, disait « ajouté », et rien ne
 * se téléchargeait jamais : la route compte sur la recherche interactive qui doit suivre (24/12/2026).
 */
describe("ActorModal — ajouter un titre", () => {
  it("un film ouvre la recherche de versions, et ne passe dans la bibliothèque qu'une fois refermée", async () => {
    open("movie", { radarrId: 77 });
    const user = userEvent.setup();
    await user.click(await screen.findByText("modals.actor.add"));

    const releases = await screen.findByText("/api/radarr/movies/77/releases");
    expect(screen.queryByText("modals.actor.inLibrary")).not.toBeInTheDocument();
    await user.click(releases);
    expect(await screen.findByText("modals.actor.inLibrary")).toBeInTheDocument();
    expect(screen.queryByText("/api/radarr/movies/77/releases")).not.toBeInTheDocument();
  });

  it("une série, ajoutée surveillée, se dit ajoutée tout de suite", async () => {
    open("tv", { sonarrId: 8 });
    const user = userEvent.setup();
    await user.click(await screen.findByText("modals.actor.add"));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(await screen.findByText("modals.actor.inLibrary")).toBeInTheDocument();
  });
});
