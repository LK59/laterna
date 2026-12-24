// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Trois cartes de l'Administration ne disaient rien quand le réseau échouait (24/12/2026). */
const answers = vi.hoisted(() => ({ byKey: {} as Record<string, unknown> }));
const mutate = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("swr", () => ({ default: (key: string) => ({ data: answers.byKey[key], mutate }) }));
vi.mock("@/lib/swr", () => ({ fetcher: vi.fn() }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/Toast", () => ({ useToast: () => toast }));
vi.mock("@/components/settings/AdminTools", () => ({ ConfigCardFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { AdminPasswordCard } from "@/components/settings/AdminPasswordCard";
import { LoginBackgroundCard } from "@/components/settings/LoginBackgroundCard";
import { StreamDeckCard } from "@/components/settings/StreamDeckCard";

beforeEach(() => {
  answers.byKey = {
    "/api/settings/admin-password": { user: "gerant", source: "setup" },
    "/api/admin/login-background": { background: { v: "1", dim: 40 } },
    "/api/admin/streamdeck/tokens": { tokens: [{ id: "t1", name: "Bureau", lastUsedAt: null }] },
  };
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("réseau coupé", () => {
  it("mot de passe administrateur : le dit sous le formulaire, sans rien affirmer de l'enregistrement", async () => {
    render(<AdminPasswordCard />);
    for (const [name, value] of [["current", "ancien"], ["next", "nouveau-secret"], ["confirm", "nouveau-secret"]]) {
      fireEvent.change(screen.getByLabelText(`setup.adminPassword.${name}`), { target: { value } });
    }
    fireEvent.click(screen.getByText("setup.adminPassword.save"));
    expect(await screen.findByText("errors.codes.network")).toBeTruthy();
  });

  it("Stream Deck : créer et révoquer", async () => {
    render(<StreamDeckCard />);
    fireEvent.click(screen.getByText("streamdeck.revoke"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("streamdeck.name"), { target: { value: "Salon" } });
    fireEvent.click(screen.getByText("streamdeck.create"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("image de connexion : la retirer", async () => {
    render(<LoginBackgroundCard />);
    fireEvent.click(screen.getByText("loginBackground.remove"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("loginBackground.error"));
  });
});

describe("le curseur d'assombrissement", () => {
  it("la réponse d'un premier réglage ne ramène pas en arrière celui qui suit", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    render(<LoginBackgroundCard />);
    const slider = screen.getByRole("slider") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "50" } });
    fireEvent.keyUp(slider);
    fireEvent.change(slider, { target: { value: "60" } });
    await act(async () => answer(new Response(JSON.stringify({ background: { v: "1", dim: 50 } }), { status: 200 })));
    expect(mutate).toHaveBeenCalled();
    expect(slider.value).toBe("60");
  });
});
