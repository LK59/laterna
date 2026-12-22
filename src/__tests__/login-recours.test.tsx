// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

/**
 * Le bas de la page de connexion. La porte de service (le compte administrateur local) est cachée tant que
 * Jellyfin répond (22/12/2026, DECISIONS.md §205) : elle s'ouvre par `/login?admin`, et revient d'elle-même
 * quand Jellyfin ne peut ouvrir à personne.
 */

const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.query) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k }));
vi.mock("@/components/AppSignature", () => ({ AppSignature: () => null }));
vi.mock("@/lib/liquidGlass/useLiquidDelegation", () => ({ useLiquidDelegation: () => {} }));
vi.mock("@/lib/signOut", () => ({ hardNavigate: () => {}, nextWithFragment: (v: string | null) => v, safeNextPath: (_: unknown, d: string) => d }));

import LoginPage from "@/app/login/page";

let configAnswer: () => Promise<Response>;
let loginStatus = 401;
beforeEach(() => {
  nav.query = "";
  loginStatus = 401;
  configAnswer = async () => Response.json({ localSignIn: false });
  vi.stubGlobal("fetch", (url: string) => (url === "/api/config/public" ? configAnswer() : Promise.resolve(Response.json({ error: "refus" }, { status: loginStatus }))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  const view = render(<LoginPage />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return view;
}
const porte = () => screen.queryByRole("button", { name: "auth.local.heading" });

async function signIn(container: HTMLElement) {
  fireEvent.change(container.querySelector("#login-user")!, { target: { value: "alice" } });
  fireEvent.change(container.querySelector("#login-pass")!, { target: { value: "x" } });
  await act(async () => {
    fireEvent.submit(container.querySelector("#login-user")!.closest("form")!);
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("connexion — les recours", () => {
  it("Jellyfin répond : pas de porte de service ; l'état des services et le lien de partage, sans verre", async () => {
    const { container } = await open();
    expect(porte()).toBeNull();
    expect(container.querySelector("#login-local-form")).toBeNull();
    const etat = screen.getByRole("link", { name: /auth\.statusLink/ });
    const partage = screen.getByRole("link", { name: "share.guest.loginButton" });
    expect(etat.getAttribute("href")).toBe("/status");
    expect(partage.getAttribute("href")).toBe("/partage");
    expect(partage.parentElement).toBe(etat.parentElement);
    expect(etat.parentElement!.className).toMatch(/\bflex-wrap\b/);
    for (const el of [etat, partage]) {
      expect(el.className).not.toContain("glass");
      expect(el.hasAttribute("data-liquid-pan")).toBe(false);
    }
  });

  it("`/login?admin` ouvre directement le formulaire, sous la ligne et sur toute la largeur", async () => {
    for (const query of ["admin", "admin=1&next=/setup"]) {
      nav.query = query;
      const { container, unmount } = await open();
      const form = container.querySelector("#login-local-form")!;
      expect(form).not.toBeNull();
      expect(form.className).toMatch(/\bw-full\b/);
      expect(porte()!.parentElement!.nextElementSibling).toBe(form);
      expect(porte()!.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(porte()!);
      expect(container.querySelector("#login-local-form")).toBeNull();
      unmount();
    }
  });

  it("Jellyfin hors ligne, ou une réponse qui ne vient pas : le lien revient, replié", async () => {
    const answers: (() => Promise<Response>)[] = [
      async () => Response.json({ localSignIn: true }),
      async () => new Response(null, { status: 500 }),
      () => Promise.reject(new TypeError("fetch failed")),
    ];
    for (const answer of answers) {
      configAnswer = answer;
      const { container, unmount } = await open();
      expect(porte()).not.toBeNull();
      expect(porte()!.className).not.toContain("glass");
      expect(container.querySelector("#login-local-form")).toBeNull();
      unmount();
    }
  });

  it("une connexion que Jellyfin n'a pas pu juger fait revenir le lien ; un mot de passe refusé, non", async () => {
    const { container } = await open();
    await signIn(container);
    expect(porte()).toBeNull();
    loginStatus = 502;
    await signIn(container);
    expect(porte()).not.toBeNull();
  });
});
