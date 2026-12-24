// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as globalMutate } from "swr";
import type { BazarrSubtitleCandidate } from "@/lib/clients/bazarr";
import type { SettingView } from "@/lib/settings/schema";
import { DEFAULT_MODELS, modelChoices } from "@/lib/subtitleGen/pricing";

/** Chasse aux défauts du 24/12/2026 : la recherche de sous-titres et le choix du fournisseur d'IA. */

vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k, useLocale: () => "fr" }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/Modal", () => ({ Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/settings/SettingsGroupCard", () => ({
  SettingsGroupCard: ({ onDraft }: { onDraft: (k: string, v: string) => void }) => <button onClick={() => onDraft("SUBTITLE_GEN_PROVIDER", "openai")}>openai</button>,
}));

import { SubtitleSearchModal, candidateKeys } from "@/components/SubtitleSearchModal";
import { AiProviderCard } from "@/components/settings/SubtitleGenCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const candidate = (over: Partial<BazarrSubtitleCandidate>): BazarrSubtitleCandidate => ({
  provider: "opensubtitles", language: "fr", forced: "False", hearing_impaired: "False", original_format: "False", score: 80, release_info: ["A"], matches: [], dont_matches: [], subtitle: "x", ...over,
});

describe("la recherche de sous-titres", () => {
  it("« Téléchargé » reste sur le sous-titre téléchargé quand la liste change", async () => {
    let list = [candidate({ release_info: ["A"], score: 80 }), candidate({ release_info: ["B"], score: 70 })];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === "POST" ? {} : { data: list })));
    render(
      <SWRConfig value={{ dedupingInterval: 0 }}>
        <SubtitleSearchModal title="Film" searchEndpoint="/recherche" downloadEndpoint="/telecharger" onClose={() => {}} />
      </SWRConfig>
    );
    const states = () => screen.getAllByRole("button").map((b) => b.textContent);
    await screen.findByText(/· A/);
    fireEvent.click(screen.getAllByRole("button")[0]);
    await waitFor(() => expect(states()).toEqual(["modals.subtitles.downloaded", "modals.subtitles.download"]));
    // La nouvelle recherche en trouve un meilleur, au-dessus.
    list = [candidate({ release_info: ["C"], score: 95 }), ...list];
    await globalMutate("/recherche");
    await screen.findByText(/· C/);
    expect(states()).toEqual(["modals.subtitles.download", "modals.subtitles.downloaded", "modals.subtitles.download"]);
  });

  it("deux résultats pareils gardent deux clés", () => {
    expect(new Set(candidateKeys([candidate({}), candidate({}), candidate({ url: "u" })])).size).toBe(3);
  });
});

describe("changer de fournisseur d'IA", () => {
  const change = (model: string) => {
    const onDraft = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Promise<Response>(() => {})));
    render(
      <AiProviderCard
        views={new Map([["SUBTITLE_GEN_MODEL", { key: "SUBTITLE_GEN_MODEL", value: model } as unknown as SettingView]])}
        draft={{}}
        errors={{}}
        onDraft={onDraft}
        onReset={() => {}}
        footer={null}
      />
    );
    fireEvent.click(screen.getByText("openai"));
    cleanup();
    return onDraft.mock.calls;
  };
  it("un modèle du menu de l'ancien suit le nouveau, un modèle saisi à la main reste", () => {
    const chosen = modelChoices("anthropic").find((m) => m !== DEFAULT_MODELS.anthropic)!;
    expect(change(chosen)).toEqual([["SUBTITLE_GEN_MODEL", DEFAULT_MODELS.openai], ["SUBTITLE_GEN_PROVIDER", "openai"]]);
    expect(change(DEFAULT_MODELS.anthropic)).toContainEqual(["SUBTITLE_GEN_MODEL", DEFAULT_MODELS.openai]);
    expect(change("mon-modele-maison")).toEqual([["SUBTITLE_GEN_PROVIDER", "openai"]]);
  });
});
