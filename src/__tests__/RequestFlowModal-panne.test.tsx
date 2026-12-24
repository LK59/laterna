// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SWRConfig } from "swr";

/** Jellyseerr en panne : la fenêtre de demande d'une série ne doit pas conclure qu'elle n'a aucune saison (24/12/2026). */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/Modal", () => ({ Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
const answer = vi.hoisted(() => ({ value: {} as unknown }));
vi.mock("@/lib/swr", () => ({ fetcher: async () => answer.value }));

import { RequestFlowModal } from "@/components/RequestFlowModal";

const open = () =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <RequestFlowModal mediaType="series" tmdbId={7} title="Série" onClose={() => {}} />
    </SWRConfig>
  );

afterEach(cleanup);

describe("RequestFlowModal — saisons illisibles", () => {
  it("dit que les saisons n'ont pas pu être chargées", async () => {
    answer.value = { status: 1, seasons: [], unavailable: true };
    open();
    expect(await screen.findByText("modals.request.loadError")).toBeTruthy();
    expect(screen.queryByText("modals.request.noSeasons")).toBeNull();
  });

  it("garde « aucune saison » pour une vraie réponse vide", async () => {
    answer.value = { status: 1, seasons: [] };
    open();
    expect(await screen.findByText("modals.request.noSeasons")).toBeTruthy();
    expect(screen.queryByText("modals.request.loadError")).toBeNull();
  });
});
