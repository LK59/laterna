// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import fs from "node:fs";
import path from "node:path";

/**
 * P7 (remédiation de l'audit, 11/12/2026) : deux refus et un effet de la remédiation n'arrivaient à
 * l'écran que sous un message générique.
 * - F3 : « Revenir à la valeur du .env » d'une clé dont l'adresse a été changée ici est refusé (le secret
 *   partirait vers une autre adresse) ; l'écran disait « L'enregistrement a échoué. »
 * - F43 : changer son mot de passe ferme les autres sessions du compte ; l'écran ne disait pas combien.
 */

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("@/components/Toast", () => ({ useToast: () => toast }));
vi.mock("@/components/PushToggle", () => ({ PushToggle: () => <div /> }));
vi.mock("@/components/player/PlayerPanelFrame", () => ({
  PlayerPanelFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (k: string, v?: Record<string, string | number>) => (v ? `${k} ${JSON.stringify(v)}` : k),
  useLocale: () => ({ locale: "fr", setLocale: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("F3 — rendre une clé au .env avant son adresse", () => {
  async function clickReset(deleteResponse: () => Response) {
    const settings = [
      { key: "RADARR_URL", source: "app", value: "http://ailleurs:7878", set: true, hint: null, envPresent: true },
      { key: "RADARR_API_KEY", source: "app", value: null, set: true, hint: "…abcd", envPresent: true },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => (init?.method === "DELETE" ? deleteResponse() : json({ settings, missing: [] }))),
    );
    const { ConfigurationSection } = await import("@/components/settings/ConfigurationSection");
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConfigurationSection cards={[{ group: "radarr", keys: ["RADARR_API_KEY"] }] as never} />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByText("setup.resetEnv"));
  }

  it("le refus dit quoi faire d'abord, pas « l'enregistrement a échoué »", async () => {
    await clickReset(() => json({ error: "invalid", code: "settings-secret-required", fields: ["RADARR_API_KEY"] }, 400));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("setup.errors.secret-reset-first"));
  });

  it("un autre refus garde le message générique", async () => {
    await clickReset(() => json({ error: "unknown" }, 400));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("setup.errors.save"));
  });
});

describe("F43 — le mot de passe changé dit combien d'autres appareils sont déconnectés", () => {
  async function changePassword(answer: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (String(url) === "/api/player/account/password" ? json(answer) : json({ username: "nadia", jfUser: "nadia", role: "user", count: 0, sessions: [] }))),
    );
    const { PlayerAccountPanel } = await import("@/components/player/PlayerAccountPanel");
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <PlayerAccountPanel />
      </SWRConfig>,
    );
    fireEvent.click(await screen.findByText("player.account.changePassword"));
    fireEvent.change(container.querySelector('input[autocomplete="current-password"]')!, { target: { value: "ancien-secret" } });
    const fresh = container.querySelectorAll('input[autocomplete="new-password"]');
    fireEvent.change(fresh[0], { target: { value: "nouveau-secret" } });
    fireEvent.change(fresh[1], { target: { value: "nouveau-secret" } });
    fireEvent.submit(fresh[0].closest("form")!);
  }

  it("avec d'autres sessions fermées : leur nombre", async () => {
    await changePassword({ ok: true, closedSessions: 3 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('player.account.passwordChangedClosed {"n":3}'));
  });

  it("aucune autre session : le message d'avant", async () => {
    await changePassword({ ok: true, closedSessions: 0 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("player.account.passwordChanged"));
  });
});

describe("les nouveaux textes existent dans les quatre langues", () => {
  const dict = (lang: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/locales", `${lang}.json`), "utf8"));
  it.each(["fr", "en", "es", "de"])("%s", (lang) => {
    const d = dict(lang);
    expect(d.setup.errors["secret-reset-first"]).toMatch(/\S/);
    const closed: string = d.player.account.passwordChangedClosed;
    expect(closed.split("|")).toHaveLength(2);
    expect(closed).toContain("{n}");
  });
});
