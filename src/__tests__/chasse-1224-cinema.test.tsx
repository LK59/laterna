// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, renderHook, fireEvent, act } from "@testing-library/react";
import { readFileSync } from "fs";

vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k }));

import { useBrowseTab } from "@/lib/useBrowseTab";
import { detailMenuArrowNav } from "@/components/cinema/detailMenu";
import { TitleToggleRound, TitleToggleRow, WATCHED_FACE } from "@/components/cinema/TitleToggles";

/** Chasse aux bugs du 24/12/2026 — la grille complète sous une fiche, et les flèches du menu d'une fiche. */

afterEach(cleanup);

describe("useBrowseTab — la grille complète garde son onglet sous une fiche", () => {
  const route: Parameters<typeof useBrowseTab>[0] = { tab: "movies", film: null, serie: null, discover: null, person: null };

  it("une série ouverte depuis une filmographie ne change pas la grille des films dessous", () => {
    const { result, rerender } = renderHook((r: typeof route) => useBrowseTab(r), { initialProps: route });
    expect(result.current).toBe("movies");
    rerender({ ...route, person: 7 });
    rerender({ ...route, tab: "series", serie: 12 });
    expect(result.current).toBe("movies");
    rerender({ ...route, person: 7 });
    rerender(route);
    expect(result.current).toBe("movies");
  });

  it("sans fiche, elle suit l'onglet", () => {
    const { result, rerender } = renderHook((r: typeof route) => useBrowseTab(r), { initialProps: route });
    rerender({ ...route, tab: "series" });
    expect(result.current).toBe("series");
  });
});

describe("les flèches dans le menu d'une fiche", () => {
  const press = (root: HTMLElement, key: string) => act(() => void detailMenuArrowNav(new KeyboardEvent("keydown", { key, cancelable: true }), root));

  it("sautent un bouton désactivé, au lieu de buter dessus", () => {
    const { container } = render(
      <div>
        <button data-detail-menu>Lire</button>
        <button data-detail-menu disabled>
          Demander
        </button>
        <button data-detail-menu>Bande-annonce</button>
      </div>
    );
    screen.getByText("Lire").focus();
    press(container, "ArrowDown");
    expect(document.activeElement).toBe(screen.getByText("Bande-annonce"));
    press(container, "ArrowUp");
    expect(document.activeElement).toBe(screen.getByText("Lire"));
  });

  for (const Toggle of [TitleToggleRow, TitleToggleRound]) {
    it(`${Toggle.name} garde le focus pendant l'écriture, et un second appui n'écrit rien`, () => {
      const onClick = vi.fn();
      const { rerender } = render(<Toggle face={WATCHED_FACE} on={false} onClick={onClick} />);
      const button = screen.getByRole("button");
      button.focus();
      rerender(<Toggle face={WATCHED_FACE} on={false} onClick={onClick} disabled />);
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(document.activeElement).toBe(button);
      fireEvent.click(button);
      expect(onClick).not.toHaveBeenCalled();
    });
  }
});

// Le numéro d'un fichier à plusieurs épisodes (« 1–2 ») vient d'`episodeDisplay` sur toutes les listes. Lu dans la source :
// la fiche du téléphone et celle d'un lien de partage l'écrivaient elles-mêmes, comme les deux boutons de la ligne.
describe("la ligne d'un épisode", () => {
  for (const file of ["cinema/mobile/CinemaMobileDetail.tsx", "shareGuest/ShareTitleSheet.tsx", "cinema/TitleDetails.tsx", "offline/OfflineEpisodeDownload.tsx"]) {
    it(`${file} prend son numéro et ses titres d'episodeDisplay`, () => {
      const source = readFileSync(`src/components/${file}`, "utf8");
      expect(source).toContain("episodeNumberLabel(");
      expect(source).toContain("episodeTitles(");
      expect(source).not.toMatch(/\{\w+\.episodeNumber\}\. /);
    });
  }
});
