import { NextRequest } from "next/server";
import { sonarr } from "@/lib/clients/sonarr";
import { cachedSeries, invalidateLibrary } from "@/lib/server-cache";
import { withErrorHandling } from "@/lib/api-helpers";

export async function GET() {
  return withErrorHandling(() => cachedSeries());
}

export async function POST(req: NextRequest) {
  const payload = await req.json();
  return withErrorHandling(async () => {
    const added = await sonarr.addSeries(payload);
    // La page relit la liste aussitôt : sans ça, elle recevait l'ancienne, sans le titre (24/12/2026).
    invalidateLibrary();
    return added;
  });
}
