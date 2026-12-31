import { NextRequest, NextResponse } from "next/server";
import { adminOnly } from "@/lib/activity/adminOnly";
import { downloadStatus, forgetFailures } from "@/lib/trailers/download";
import { clearTrailers, trailerStorage } from "@/lib/trailers/files";
import { refreshTool, toolStatus } from "@/lib/trailers/tool";

export const dynamic = "force-dynamic";

/** L'état des bandes-annonces, pour Configuration → Bandes-annonces (DECISIONS.md §218). */
async function status() {
  const [tool, storage] = await Promise.all([toolStatus(), trailerStorage()]);
  return NextResponse.json({ tool, storage, downloads: downloadStatus() }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(req: NextRequest) {
  const session = await adminOnly(req);
  if (session instanceof NextResponse) return session;
  return status();
}

/** `check` : demander la dernière version ; `update` : l'installer ; `clear` : effacer les fichiers gardés. */
export async function POST(req: NextRequest) {
  const session = await adminOnly(req);
  if (session instanceof NextResponse) return session;
  const { action } = ((await req.json().catch(() => null)) ?? {}) as { action?: unknown };
  if (action === "check") await refreshTool(false);
  else if (action === "update") {
    if (await refreshTool(true)) forgetFailures();
  } else if (action === "clear") {
    await clearTrailers();
    forgetFailures();
  } else return NextResponse.json({ error: "unknown-action" }, { status: 400 });
  return status();
}
