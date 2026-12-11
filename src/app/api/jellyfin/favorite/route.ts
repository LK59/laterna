import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { jellyfin } from "@/lib/clients/jellyfin";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { invalidateKey } from "@/lib/server-cache";
import { upstreamErrorResponse } from "@/lib/api-helpers";
import { assertVisible } from "@/lib/itemVisibility";

/**
 * Marquer un titre comme favori — chez Jellyfin, jamais en base locale.
 *
 * C'est le même principe que « vu » : chaque liste est stockée là où vit sa vérité. Les favoris
 * appartiennent au compte Jellyfin, donc ils suivent la personne dans ses applications, et il
 * n'existe pas deux versions de la même information susceptibles de diverger.
 */

// « Ma liste » lit « vu » et « favoris » depuis deux requêtes ciblées, mises en cache : les
// vider ici évite qu'elle contredise, pendant la durée du cache, le geste qui vient de la
// changer. Deux clés, celles de cette personne seule.
function invalidateOwnLibrary(userId: string) {
  invalidateKey(`jf:played:${userId}`);
  invalidateKey(`jf:favorites:${userId}`);
}

export async function POST(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session?.jfId) {
    return NextResponse.json(errorBody("Compte Jellyfin requis", "jellyfin_account_required"), { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const itemId = body?.itemId as string | undefined;
  const favorite = body?.favorite as boolean | undefined;
  // Écrit avec la clé d'administration : un identifiant qui n'en est pas un est refusé ici,
  // avant tout appel (`jellyfinIdSegment` le refuserait aussi, mais en 502).
  if (!isJellyfinId(itemId) || typeof favorite !== "boolean") {
    return NextResponse.json(errorBody("Paramètres invalides", "invalid_request"), { status: 400 });
  }
  // Écrit avec la clé d'administration pour l'identifiant qu'on lui donne : un titre que ce compte ne
  // voit pas (tags bloqués, politique, lien de partage) se comporte comme un titre absent, sans rien
  // écrire chez Jellyfin — sinon la réponse disait si le titre était dans la bibliothèque (remédiation de
  // l'audit du 10/12/2026, même famille que F10). Verdict mis en mémoire par séance : une question à
  // Jellyfin par titre, pas par geste.
  const refused = await assertVisible(session, itemId);
  if (refused) return refused;

  try {
    if (favorite) await jellyfin.markFavorite(session.jfId, itemId);
    else await jellyfin.unmarkFavorite(session.jfId, itemId);
    invalidateOwnLibrary(session.jfId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    // Texte de l'amont au journal, jamais à un compte ordinaire (F65) — `upstreamErrorResponse`.
    return upstreamErrorResponse(err, "jellyfin-favorite", { status: 502 });
  }
}
