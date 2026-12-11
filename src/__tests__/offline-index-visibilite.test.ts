import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse, type NextRequest } from "next/server";

/**
 * L'index des fragments d'une version hors ligne redemande le droit du compte sur le titre, comme ses
 * octets (`/file`, F70 — remédiation de l'audit du 10/12/2026) : un titre retiré au compte depuis la
 * demande n'est plus servi, même par son index ; une panne de Jellyfin (503) ne refuse pas une version
 * déjà accordée.
 */
const s = vi.hoisted(() => ({ verdict: null as null | number }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => ({ u: "lea", role: "user", jfId: "jf-lea", jti: "j" }) }));
vi.mock("@/lib/offline/jobs", () => ({
  offlineJobFor: () => ({ id: "a".repeat(32), itemId: "b".repeat(32), status: "done", generation: 2 }),
  offlineIndex: async () => ({ fragments: [[0, 100]] }),
}));
vi.mock("@/lib/itemVisibility", () => ({
  assertVisible: async () => (s.verdict === null ? null : new NextResponse(null, { status: s.verdict })),
}));

import { GET } from "@/app/api/offline/jobs/[jobId]/index/route";

const req = { cookies: { get: () => ({ value: "t" }) }, nextUrl: new URL("https://x/api/offline/jobs/a/index?from=0") } as unknown as NextRequest;
const params = { params: Promise.resolve({ jobId: "a".repeat(32) }) };

beforeEach(() => {
  s.verdict = null;
});

describe("index d'une version hors ligne", () => {
  it("titre retiré au compte : 404, rien de l'index", async () => {
    s.verdict = 404;
    const res = await GET(req, params);
    expect(res.status).toBe(404);
  });

  it("Jellyfin injoignable : l'index reste servi (version déjà accordée)", async () => {
    s.verdict = 503;
    const res = await GET(req, params);
    expect(res.status).toBe(200);
  });

  it("titre visible : servi comme avant", async () => {
    const res = await GET(req, params);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ fragments: [[0, 100]], generation: 2, done: true });
  });
});
