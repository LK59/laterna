import { NextRequest, NextResponse } from "next/server";
import { config } from "@/lib/config";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { pictureFrameFor } from "@/lib/pictureFrame";
import { logError } from "@/lib/logger";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { assertVisible } from "@/lib/itemVisibility";

/**
 * Où est l'image dans le cadre d'un fichier — voir `pictureFrame`.
 *
 * Demandé par le lecteur une fois la lecture lancée, jamais avant : rien n'attend cette réponse.
 * `frame: null` dit « rien à agrandir », quelle qu'en soit la raison — pas de vignettes, pas assez
 * pour conclure, réglage coupé ou Jellyfin muet. Le lecteur montre alors le film comme avant.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await props.params;
  if (!isJellyfinId(itemId)) return NextResponse.json({ error: "Élément inconnu" }, { status: 400 });
  if (!config.player.enabled || !config.player.autoFrame) return NextResponse.json({ frame: null });
  // Lu avec la clé d'administration, qui voit tout : le droit du compte sur ce titre est demandé à
  // Jellyfin d'abord, comme pour ses vignettes (`trickplay/tile`). Seule de ses voisines à ne pas le
  // faire, cette route disait d'un titre caché qu'il existe, sa géométrie et sa durée approchée (audit
  // du 10/12/2026). Un refus, quel qu'il soit, répond comme « rien à agrandir » : rien n'en transparaît.
  const refused = await assertVisible(await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value), itemId);
  if (refused) return NextResponse.json({ frame: null });
  try {
    return NextResponse.json({ frame: await pictureFrameFor(itemId) });
  } catch (err) {
    logError("picture-frame", err, { itemId });
    return NextResponse.json({ frame: null });
  }
}
