import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { jellyfin } from "@/lib/clients/jellyfin";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { withErrorHandling } from "@/lib/api-helpers";
import { HttpError } from "@/lib/http";
import { sessionDb } from "@/lib/db";
import { revokeJellyfinDevices } from "@/lib/jellyfinRevoke";
import { forgetBeat } from "@/lib/activity/presence";
import { forgetJellyfinToken } from "@/lib/jellyfinToken";
import { logAuthEvent } from "@/lib/eventLogs";
import { logError } from "@/lib/logger";

export const dynamic = "force-dynamic";

const MIN_LENGTH = 8;

/**
 * Changer son mot de passe.
 *
 * L'identité vit chez Jellyfin — la connexion de cette application s'y adosse — donc le
 * changement s'y fait aussi, avec le jeton de la personne et son mot de passe actuel. Rien n'est
 * stocké ici, et la clé d'administration n'est pas utilisée : une session volée ne doit pas
 * suffire à prendre un compte.
 *
 * Et les autres sessions du compte sont fermées (remédiation du 11/12/2026, F43). Jellyfin révoque
 * de lui-même les autres jetons du compte, mais une session de l'application au jeton mort n'est
 * refermée qu'au chargement d'une page (`proxy.ts`) : un cookie volé qui n'appelait que l'API restait
 * valable jusqu'à sept jours après le changement — celui-là même qu'on fait pour l'évincer. La session
 * de l'appelant reste ouverte, et ses jumelles du passage d'adresse (§119) aussi : elles portent le même
 * appareil Jellyfin, donc le jeton que Jellyfin vient de garder. Comme `/api/settings/admin-password`.
 */
export async function POST(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session?.jfId || !session.jfToken) {
    return NextResponse.json(errorBody("Compte Jellyfin requis", "jellyfin_account_required"), { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

  if (!currentPassword || !newPassword) {
    return NextResponse.json(errorBody("Mot de passe actuel et nouveau requis", "password_required"), { status: 400 });
  }
  if (newPassword.length < MIN_LENGTH) {
    return NextResponse.json(errorBody(`Le mot de passe doit faire au moins ${MIN_LENGTH} caractères`, "password_too_short"), { status: 400 });
  }
  if (newPassword === currentPassword) {
    return NextResponse.json(errorBody("Le nouveau mot de passe est identique à l'actuel", "same_password"), { status: 400 });
  }

  return withErrorHandling(async () => {
    await jellyfin.changePassword(session.jfId!, session.jfToken!, currentPassword, newPassword).catch((err: unknown) => {
      // Jellyfin répond 403 à un mot de passe actuel faux (401 : le jeton lui-même est refusé, ce
      // qui n'est pas la même chose). Le message reste le sien pour le journal ; l'écran dit le code.
      if (err instanceof HttpError && err.status === 403) err.code = "wrong_password";
      throw err;
    });
    // Dans sa propre garde : le mot de passe est changé, un ménage qui lèverait ne doit pas le dire raté.
    let closedSessions = 0;
    try {
      closedSessions = closeOtherSessions(session.jfId!, session.jti, session.jfUser ?? session.u);
    } catch (error) {
      logError("player-password", error, { step: "sessions" });
    }
    return { ok: true, closedSessions };
  }, "player-password");
}

/**
 * Ferme les sessions du compte autres que celle-ci et ses jumelles (même appareil Jellyfin). Les
 * appareils devenus orphelins sont retirés chez Jellyfin — qui l'a sans doute déjà fait : un appareil
 * déjà parti n'y est pas une erreur (`revokeJellyfinDevices`).
 */
function closeOtherSessions(userId: string, currentJti: string, user: string): number {
  const ownDevice = sessionDb.jfDevice(currentJti);
  const devices: (string | null)[] = [];
  let closed = 0;
  for (const other of sessionDb.listOthers(userId, currentJti)) {
    if (ownDevice && sessionDb.jfDevice(other.jti) === ownDevice) continue;
    devices.push(sessionDb.delete(other.jti));
    forgetJellyfinToken(other.jti);
    forgetBeat(other.jti);
    closed++;
  }
  if (closed > 0) {
    void revokeJellyfinDevices(devices, "mot de passe changé");
    logAuthEvent("password-changed", { user, closedSessions: closed });
  }
  return closed;
}
