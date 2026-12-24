import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/**
 * 24/12/2026 : le cookie de langue expirait sept jours après la connexion alors que la session se prolonge
 * à l'usage. Le serveur traduit d'après lui, et son absence veut dire « français » : le catalogue et les
 * fiches d'un compte anglais repassaient en français jusqu'à la connexion suivante.
 */
const state = vi.hoisted(() => ({ refresh: false, prefs: 0 }));
vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => state.refresh,
  refreshSessionToken: async () => "renouvele",
}));
vi.mock("@/lib/db", () => ({
  sessionDb: { touch: vi.fn() },
  userPrefsDb: { getLang: (id: string) => ((state.prefs += 1), id === "jf-nadia" ? "de" : "en") },
}));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => ({ u: "nadia", role: "user", jti: "a", jfId: "jf-nadia" }) }));

const YEAR = 60 * 60 * 24 * 365;
const visit = async (pathname: string, cookie: string) => {
  const { proxy } = await import("@/proxy");
  return proxy(new NextRequest(`https://cine.example${pathname}`, { headers: { cookie } }));
};

beforeEach(() => {
  state.refresh = false;
  state.prefs = 0;
});

describe("le cookie de langue suit la session", () => {
  it("dure un an à la connexion, la session sept jours", async () => {
    const { setSignedInCookies } = await import("@/lib/sessionCookies");
    const res = NextResponse.json({});
    setSignedInCookies(res, "jeton", "en");
    expect(res.cookies.get("cine-lang")).toMatchObject({ value: "en", maxAge: YEAR });
    expect(res.cookies.get("cine_session")).toMatchObject({ maxAge: 604800 });
  });

  it("une page sans lui le reçoit, d'après la préférence du compte", async () => {
    const res = await visit("/", "cine_session=t");
    expect(res.cookies.get("cine-lang")).toMatchObject({ value: "de", maxAge: YEAR });
  });

  it("présent, il est prolongé avec la session, et laissé tranquille sinon", async () => {
    expect((await visit("/", "cine_session=t; cine-lang=es")).cookies.get("cine-lang")).toBeUndefined();
    state.refresh = true;
    const res = await visit("/api/cinema/movies", "cine_session=t; cine-lang=es");
    expect(res.cookies.get("cine-lang")).toMatchObject({ value: "es", maxAge: YEAR });
    expect(state.prefs).toBe(0);
  });

  it("une route d'API ordinaire ne lit pas la base pour lui", async () => {
    expect((await visit("/api/cinema/movies", "cine_session=t")).cookies.get("cine-lang")).toBeUndefined();
    expect(state.prefs).toBe(0);
  });
});
