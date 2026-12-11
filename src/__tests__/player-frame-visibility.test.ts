import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Le cadre de l'image d'un titre caché au compte (audit de sécurité du 10/12/2026, F64).
 *
 * La route lisait les vignettes avec la clé d'administration sans demander à Jellyfin si le compte voit
 * le titre : sa géométrie et sa durée approchée sortaient pour un titre caché. Un refus répond désormais
 * comme « rien à agrandir », sans rien mesurer.
 */
const { pictureFrameFor, visible } = vi.hoisted(() => ({ pictureFrameFor: vi.fn(), visible: vi.fn() }));
vi.mock("@/lib/config", () => ({ config: { player: { enabled: true, autoFrame: true } } }));
vi.mock("@/lib/pictureFrame", () => ({ pictureFrameFor: (id: string) => pictureFrameFor(id) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => ({ u: "lea", role: "user", jfId: "f".repeat(32), jti: "j" }) }));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: (...a: unknown[]) => visible(...a) }));

import { GET } from "@/app/api/player/frame/[itemId]/route";

const ID = "5cc324b7fd203b8995285af2d43a2769";
const call = () => GET(new NextRequest(`http://x/api/player/frame/${ID}`), { params: Promise.resolve({ itemId: ID }) });

describe("GET /api/player/frame/[itemId] — droit du compte", () => {
  it("refusé par Jellyfin : `frame: null`, rien n'est mesuré", async () => {
    visible.mockResolvedValue(new Response(null, { status: 404 }));
    pictureFrameFor.mockResolvedValue({ left: 0, top: 0.1, right: 1, bottom: 0.9, aspect: 2.39, samples: 700 });
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ frame: null });
    expect(pictureFrameFor).not.toHaveBeenCalled();
    expect(visible).toHaveBeenCalledWith(expect.objectContaining({ jti: "j" }), ID);
  });

  it("visible : la mesure, comme avant", async () => {
    visible.mockResolvedValue(null);
    pictureFrameFor.mockResolvedValue({ left: 0, top: 0.1, right: 1, bottom: 0.9, aspect: 2.39, samples: 700 });
    expect((await (await call()).json()).frame).toMatchObject({ aspect: 2.39 });
  });
});
