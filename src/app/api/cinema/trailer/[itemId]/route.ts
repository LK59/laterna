import type { NextRequest } from "next/server";
import { config } from "@/lib/config";
import { serveTrailer } from "@/lib/trailers/files";
import { trailerKeyFor } from "@/lib/trailers/resolve";

export const dynamic = "force-dynamic";

/**
 * Les octets d'une bande-annonce déjà prête (DECISIONS.md §218) — c'est `/ready` qui la fait venir. Pas
 * prête, coupée, ou inconnue : 204, l'absence n'est pas une erreur (docs/agents/server.md).
 */
async function serve(req: NextRequest, itemId: string, head: boolean): Promise<Response> {
  try {
    const key = await trailerKeyFor(req, itemId);
    if (key instanceof Response) return key;
    if (!key || !config.trailers.enabled) return new Response(null, { status: 204 });
    return await serveTrailer(key, req.headers.get("range"), head);
  } catch {
    return new Response(null, { status: 503, headers: { "Retry-After": "15" } });
  }
}

type Context = { params: Promise<{ itemId: string }> };

export async function GET(req: NextRequest, { params }: Context) {
  return serve(req, (await params).itemId, false);
}

export async function HEAD(req: NextRequest, { params }: Context) {
  return serve(req, (await params).itemId, true);
}
