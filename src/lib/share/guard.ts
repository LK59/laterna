import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { playingSessionsOf } from "@/lib/activity/presence";
import { shareIsActive, sharesDb } from "@/lib/share/store";
import { itemInShare } from "@/lib/share/scope";
import { hasShareStream, noteShareStream, shareStreamDevices } from "@/lib/share/streamLeases";

/**
 * Les vérifications qu'une route fait elle-même pour une session de partage (DECISIONS.md §112) —
 * celles que le proxy ne peut pas faire : l'élément est dans le corps, ou il faut compter les
 * lectures. Pour toute autre session, elles ne font rien et ne demandent rien : les comptes du
 * foyer ne passent par aucun chemin nouveau.
 */

/** `null` : la requête reste dans le titre du lien (ou ce n'est pas une session de partage). */
export async function shareRefusal(session: Pick<SessionPayload, "role" | "sh"> | null | undefined, itemId: unknown): Promise<NextResponse | null> {
  if (session?.role !== "share") return null;
  const share = sharesDb.get(session.sh ?? "");
  if (!shareIsActive(share) || typeof itemId !== "string" || !(await itemInShare(share, itemId.toLowerCase()))) {
    return NextResponse.json({ error: "Ce lien ne donne accès qu'au titre partagé", code: "share-scope" }, { status: 403 });
  }
  return null;
}

type StreamSession = Pick<SessionPayload, "role" | "sh" | "jti" | "jfUser" | "u">;

/**
 * Les **autres** appareils de ce lien qui lisent en ce moment : ceux dont le battement de lecture, que
 * la présence garde, a moins de deux minutes et demie, **et** ceux à qui le relais a servi des octets
 * du titre depuis moins d'une minute (`streamLeases.ts`, 10/12/2026, F33) — un appareil qui ne bat pas
 * comptait pour zéro. Celui qui demande ne se compte pas. Lu par la garde ci-dessous et par la fiche
 * de l'invité (`/api/share/title`, « déjà lu sur N appareils »), pour qu'elles ne divergent pas.
 */
export function otherShareStreams(session: StreamSession, now = Date.now()): string[] {
  const others = new Set(playingSessionsOf(session.jfUser ?? session.u, now));
  for (const jti of shareStreamDevices(session.sh ?? "", now)) others.add(jti);
  others.delete(session.jti);
  return [...others];
}

/**
 * Trois lectures en même temps par lien : à l'ouverture (fiche du lecteur natif, négociation du
 * lecteur serveur) et à la première requête d'octets d'un appareil (le relais, `shareStreamAdmission`),
 * les autres appareils du lien qui lisent — voir `otherShareStreams`. Celui qui demande ne se compte
 * pas : une reprise ou un épisode suivant sur le même appareil passe toujours.
 */
export function shareStreamRefusal(session: StreamSession | null | undefined, now = Date.now()): NextResponse | null {
  if (session?.role !== "share") return null;
  const share = sharesDb.get(session.sh ?? "");
  if (!share) return NextResponse.json({ error: "Lien de partage inconnu" }, { status: 403 });
  const others = otherShareStreams(session, now);
  if (others.length >= share.maxStreams) {
    return NextResponse.json(
      { error: `Ce lien est déjà lu sur ${others.length} appareils en même temps`, code: "share-streams", max: share.maxStreams },
      { status: 429 }
    );
  }
  return null;
}

/**
 * Le relais de flux sert-il des octets du titre à cet appareil d'un lien (10/12/2026, F33, F57, F30) ?
 * Sur **toute** requête d'octets — fichier, maître, variante, segment, cookie ou laissez-passer d'un
 * téléviseur —, et plus seulement sur le fichier lu par plages : une liste HLS demandée à la main ne
 * passait par aucun compte.
 *
 * Un appareil déjà servi il y a moins d'une minute passe sans être recompté — une lecture en cours
 * n'est jamais coupée, même si d'autres appareils se sont ajoutés entre-temps. Un nouveau doit tenir
 * dans la limite ; servi, il est noté. Un lien révoqué ou passé ne sert plus rien, laissez-passer
 * compris, sans attendre le balayage de la minute (`sweepShares`).
 */
export function shareStreamAdmission(session: StreamSession | null | undefined, now = Date.now()): NextResponse | null {
  if (session?.role !== "share") return null;
  const shareId = session.sh ?? "";
  const share = sharesDb.get(shareId);
  if (!shareIsActive(share, now)) return NextResponse.json({ error: "Lien de partage inconnu", code: "share-scope" }, { status: 403 });
  if (!hasShareStream(shareId, session.jti, now)) {
    const refused = shareStreamRefusal(session, now);
    if (refused) return refused;
  }
  noteShareStream(shareId, session.jti, now);
  return null;
}
