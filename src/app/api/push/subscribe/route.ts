import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/apiErrorCodes";
import { SESSION_COOKIE } from "@/lib/auth"
import { verifySessionFull } from "@/lib/session";
import { pushDb } from "@/lib/db";
import { isAllowedPushEndpoint, MAX_PUSH_SUBSCRIPTIONS_PER_USER, pushOrigin } from "@/lib/pushEndpoint";
import { replaceArrivedPushEndpoint } from "@/lib/passage/service";
import { logError } from "@/lib/logger";
import { getLocaleFromCookie } from "@/lib/i18n";
import { pushAccountReady } from "@/lib/pushAccount";

async function getUser(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionFull(token).catch(() => null);
}

export async function POST(req: NextRequest) {
  const session = await getUser(req);
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const endpoint = body?.endpoint as string | undefined;
  const p256dh   = body?.keys?.p256dh as string | undefined;
  const auth     = body?.keys?.auth as string | undefined;

  if (!endpoint || !p256dh || !auth || typeof p256dh !== "string" || typeof auth !== "string") {
    return NextResponse.json(errorBody("Subscription invalide", "invalid_request"), { status: 400 });
  }
  // Seulement vers un service push connu : le serveur fait un POST vers cette adresse — voir
  // `isAllowedPushEndpoint`.
  if (!isAllowedPushEndpoint(endpoint) || p256dh.length > 200 || auth.length > 100) {
    return NextResponse.json(errorBody("Subscription invalide", "invalid_request"), { status: 400 });
  }

  // Les autres abonnements Apple du compte ne sont plus effacés ici. L'effacement visait les
  // anciens abonnements d'un même appareil, mais il ne savait pas distinguer les appareils : un
  // iPhone et un Mac se désabonnaient l'un l'autre, et le panneau Compte renvoie l'abonnement à
  // chaque ouverture (23/09/2026). Un abonnement périmé répond 410 au premier envoi, et il est
  // alors supprimé (`shouldRemovePushSubscription`).
  // La langue de l'interface de cet appareil, pour que ses notifications partent dans la sienne.
  // Et l'adresse du site où il s'est abonné — celle où une notification déclarative rouvrira l'app
  // (`pushOrigin`).
  // Le compte local est rangé à part des comptes Jellyfin (`pushAccount.ts`, P6).
  const account = await pushAccountReady(session);
  pushDb.upsert(account, endpoint, p256dh, auth, getLocaleFromCookie(req.headers.get("cookie") ?? ""), pushOrigin(req.headers.get("origin")));
  // Rien ne bornait le nombre d'abonnements d'un compte, et chaque notification part vers tous.
  pushDb.trimForUser(account, MAX_PUSH_SUBSCRIPTIONS_PER_USER, endpoint);
  // Arrivé par le passage d'adresse (DECISIONS.md §119) : l'abonnement que cet appareil avait sur
  // l'ancienne adresse est retiré maintenant que la nouvelle reçoit — de ce compte seulement. Dans
  // sa propre garde : l'abonnement qu'on vient d'enregistrer ne doit pas échouer pour lui.
  try {
    replaceArrivedPushEndpoint(session.jti, session.u, endpoint, account);
  } catch (error) {
    logError("push.passage", error);
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const session = await getUser(req);
  if (!session) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const endpoint = body?.endpoint as string | undefined;

  const account = await pushAccountReady(session);
  if (endpoint) {
    // Le sien seulement : l'adresse d'un autre compte n'est pas à ce compte-ci de l'effacer.
    pushDb.removeForUser(account, endpoint);
  } else {
    pushDb.removeByUser(account);
  }
  return NextResponse.json({ ok: true });
}
