// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const success = vi.fn();
const info = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => ({ info, success, error: vi.fn() }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k }));
vi.mock("@/lib/foregroundGate", () => ({ afterForegroundCheck: (f: () => void) => f() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// 18/11/2026 : chaque page de la Gestion demandait l'autorisation des notifications à son ouverture,
// hors de tout geste — refusée avec une erreur par Firefox et Safari, demande non sollicitée dans Chrome.
describe("SSENotifier", () => {
  it("ne demande pas l'autorisation des notifications au montage", async () => {
    const requestPermission = vi.fn(async () => "default");
    vi.stubGlobal("Notification", Object.assign(vi.fn(), { permission: "default", requestPermission }));
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} set onerror(_: unknown) {} set onopen(_: unknown) {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [] }))));
    const { SSENotifier } = await import("@/components/SSENotifier");
    await act(async () => {
      render(<SSENotifier />);
    });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  // 24/12/2026 : Chrome pour Android refuse `new Notification` par une erreur, qui emportait le message.
  it("Chrome pour Android : le message à l'écran s'affiche même si la notification est refusée", async () => {
    const Refused = vi.fn(function () {
      throw new TypeError("Illegal constructor");
    });
    vi.stubGlobal("Notification", Object.assign(Refused, { permission: "granted" }));
    const handlers: Record<string, (e: { data: string }) => void> = {};
    vi.stubGlobal("EventSource", class { addEventListener(type: string, h: (e: { data: string }) => void) { handlers[type] = h; } close() {} set onerror(_: unknown) {} set onopen(_: unknown) {} });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ results: [{ media: { title: "Dune" } }] }))));
    const { SSENotifier } = await import("@/components/SSENotifier");
    await act(async () => {
      render(<SSENotifier />);
    });
    handlers["torrent-started"]({ data: JSON.stringify({ name: "Dune.2021" }) });
    handlers["torrent-complete"]({ data: JSON.stringify({ name: "Dune.2021" }) });
    expect(Refused).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledTimes(1);
  });
});
