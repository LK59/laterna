import { PLAYBACK_CLIENTS } from "@/lib/playbackClients";
import { revokeJellyfinDevices } from "@/lib/jellyfinRevoke";
import { closeReplacedSession } from "@/lib/sessionRevocation";
import { NextRequest, NextResponse } from "next/server";
import { jellyfinDeviceName, requestDeviceLabel } from "@/lib/deviceLabel";
import { jellyfinIdentityAuth } from "@/lib/jellyfinAuth";
import { config } from "@/lib/config";
import { createSessionToken, type Role } from "@/lib/auth";
import { sessionDb, userPrefsDb } from "@/lib/db";
import { accountRateLimitedResponse, checkAccountRateLimit, checkRateLimit, rateLimitedResponse, refundAccountRateLimit, refundRateLimit } from "@/lib/rateLimiter";
import { setSignedInCookies } from "@/lib/sessionCookies";
import { getClientIp } from "@/lib/api-helpers";
import { passwordAttempts, hasLeadingSpace, readCredentials } from "@/lib/passwordAttempts";
import { loginToJellyseerr } from "@/lib/jellyseerrIdentity";
import { forwardedFor } from "@/lib/clientAddress";
import { logAuthEvent } from "@/lib/eventLogs";
import { upstreamSignal } from "@/lib/http";
import { APP_VERSION } from "@/lib/appBuild";
import { isKnownLoginAddress, rememberLoginAddress, reserveLoginAttempts } from "@/lib/loginGuard";

/**
 * La borne de `AuthenticateByName`, plus large que les 5 s des autres appels amont : Jellyfin y
 * dérive le mot de passe (PBKDF2) et crée un appareil, ce qu'un serveur occupé par un scan de
 * bibliothèque fait lentement — un refus à tort y coûterait une connexion ratée. Dix secondes
 * restent une attente qu'un écran de connexion peut montrer ; les 300 s d'undici, non.
 */
const JELLYFIN_AUTH_TIMEOUT_MS = 10_000;

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRateLimit(ip)) return rateLimitedResponse(ip);

  // Types et longueurs vérifiés avant tout travail : ce qui suit compare, journalise et appelle
  // Jellyfin avec ces valeurs, et la route est publique — voir `readCredentials`.
  const credentials = readCredentials(await req.json().catch(() => null));
  if (!credentials) {
    return NextResponse.json({ error: "Identifiants requis" }, { status: 400 });
  }
  const { username, password } = credentials;
  // Et par compte (revue du 20/10/2026, `checkAccountRateLimit`) — mais seulement depuis une adresse
  // d'où ce compte ne s'est jamais connecté : un inconnu ne doit pas pouvoir fermer la porte à son
  // propriétaire (F7, `loginGuard.ts`).
  const known = isKnownLoginAddress(username, ip);
  if (!known && !checkAccountRateLimit(username)) {
    refundRateLimit(ip);
    return accountRateLimitedResponse(username);
  }
  // « iPad · Safari » : l'indice tactile de la page de connexion distingue l'iPad du Mac. Le même
  // libellé va au journal des connexions, à la session et à Jellyfin.
  const device = requestDeviceLabel(req);

  let jellyfinRes: Response;
  // Aucun essai n'est parti : refusé avant tout appel parce que le verrouillage de Jellyfin approche.
  let heldBack = false;
  // DeviceId used to be a single hardcoded constant ("cine-app-server") shared by every login,
  // from every user, every browser tab, every re-login — Jellyfin treats DeviceId as identifying
  // one physical device, so every fresh AuthenticateByName call under that same DeviceId
  // re-registers "the device" and can invalidate whichever token was previously issued to it,
  // even for a completely different person. With several people using cine-app against the
  // same server, this is what was silently kicking the video player's stored token out from
  // under someone else — not time-based (no fixed-hours expiry), triggered by ANYONE logging
  // in. A fresh random id per login makes every login its own distinct "device" to Jellyfin, so
  // tokens can never collide/evict each other this way again.
  // Gardé avec la session : c'est par lui que la déconnexion révoque ce jeton-là (`jellyfinRevoke.ts`).
  const deviceId = `cine-app-${crypto.randomUUID()}`;
  try {
    // La forme donnée d'abord, la forme sans espace finale seulement si la première échoue — voir
    // `passwordAttempts`. Dans le cas courant il n'y a qu'un seul appel, comme avant.
    jellyfinRes = new Response(null, { status: 401 });
    const candidates = passwordAttempts(password);
    // Chaque essai compte chez Jellyfin, la forme sans espace finale comprise (F20) : depuis une adresse
    // inconnue, les deux formes sont réservées d'un seul pas, avant tout appel, et seulement tant que le
    // compte reste loin de son verrouillage — essais en vol compris (`reserveLoginAttempts`).
    const attempts = await reserveLoginAttempts(username, candidates.length, known);
    heldBack = attempts.granted === 0;
    try {
      for (let i = 0; i < attempts.granted; i++) {
        let settled = false;
        try {
          jellyfinRes = await fetch(`${config.jellyfin.url}/Users/AuthenticateByName`, {
            method: "POST",
            headers: {
              // Sans quoi Jellyfin inscrit chaque connexion depuis l'adresse du conteneur.
              ...(await forwardedFor()),
              "Content-Type": "application/json",
              // Le vrai nom de l'appareil, plus « Server » : le tableau de bord de Jellyfin montrait
              // tous les comptes sur un même appareil anonyme (29/09/2026).
              Authorization: jellyfinIdentityAuth({ client: PLAYBACK_CLIENTS.stable, device: jellyfinDeviceName(device), deviceId, version: APP_VERSION }),
            },
            body: JSON.stringify({ Username: username, Pw: candidates[i] }),
            signal: upstreamSignal(JELLYFIN_AUTH_TIMEOUT_MS),
          });
          attempts.settle(jellyfinRes.ok);
          settled = true;
        } finally {
          // Sans réponse (Jellyfin injoignable) : compté comme un échec — on ne sait pas s'il l'a compté.
          if (!settled) attempts.settle(false);
        }
        if (jellyfinRes.ok) break;
      }
    } finally {
      attempts.release();
    }
  } catch {
    logAuthEvent("login-failed", { user: username, ip, device, reason: "serveur média injoignable" });
    return NextResponse.json({ error: "Impossible de contacter Jellyfin" }, { status: 502 });
  }

  if (heldBack) {
    // Rien n'a été essayé : le compte ne perd pas de place — mais l'adresse, si (revue R3, §2). Rendue
    // elle aussi, rien ne bornait plus une boucle anonyme sur un compte retenu : une lecture de Jellyfin
    // et une ligne d'`auth.log` par requête, sans fin, depuis une seule adresse. Le même refus que le
    // compteur par compte — rien n'y dit que le compte existe.
    refundAccountRateLimit(username);
    logAuthEvent("login-failed", { user: username, ip, device, reason: "verrouillage Jellyfin proche (adresse inconnue)" });
    return accountRateLimitedResponse(username);
  }

  // Un Jellyfin qui démarre ou qui plante répond 5xx : ce n'est pas un mot de passe faux, et la page de
  // connexion doit alors proposer le compte administrateur (§205).
  if (jellyfinRes.status >= 500) {
    logAuthEvent("login-failed", { user: username, ip, device, reason: `serveur média en erreur (${jellyfinRes.status})` });
    return NextResponse.json({ error: "Impossible de contacter Jellyfin" }, { status: 502 });
  }

  if (!jellyfinRes.ok) {
    logAuthEvent("login-failed", {
      user: username,
      ip,
      device,
      reason: hasLeadingSpace(password) ? "mot de passe refusé (espace en tête)" : "mot de passe refusé",
    });
    // Nommer ce qu'on voit dans ce que la personne a tapé, jamais ce qu'on sait du mot de passe
    // attendu. Une espace de tête est invisible et ne pardonne pas : la signaler transforme six
    // tentatives identiques en une correction.
    // Un code à côté du message, comme partout ailleurs dans ce dépôt : le serveur ne connaît pas
    // la langue de qui lit, et l'écran de connexion est justement celui qu'on atteint avant toute
    // préférence. Le message reste rempli pour qui ne saurait pas lire le code.
    return NextResponse.json(
      {
        error: "Identifiants Jellyfin invalides",
        ...(hasLeadingSpace(password) ? { code: "password-leading-space" } : {}),
      },
      { status: 401 }
    );
  }

  // Une connexion réussie rend sa place au compteur : seuls les échecs comptent (BUREAU-2,
  // `refundRateLimit`).
  refundRateLimit(ip);
  if (!known) refundAccountRateLimit(username);
  const data = await jellyfinRes.json();
  const isAdmin = data.User?.Policy?.IsAdministrator === true;
  const jellyfinUsername: string = data.User?.Name ?? username;
  const jellyfinId: string = data.User?.Id ?? "";
  const jellyfinToken: string = data.AccessToken ?? "";
  const role: Role = isAdmin ? "admin" : "user";
  // Cette adresse est désormais connue du compte, sous le nom tapé et sous le sien.
  rememberLoginAddress([username, jellyfinUsername], ip);

  // Logs into Jellyseerr AS this same user, with the same credentials they just used here — the
  // only correct way to attribute a later request (e.g. from the "Demander" buttons) to them
  // specifically, since Jellyseerr auto-links an account to this exact Jellyfin identity the
  // first time it sees it (same mechanism as logging into Jellyseerr's own web UI). Best-effort:
  // a Jellyseerr outage or misconfiguration must not block signing into cine-app itself, whose
  // own auth is against Jellyfin, not Jellyseerr. A Jellyfin account Jellyseerr doesn't know yet
  // is imported and retried — see `loginToJellyseerr`. Each call there is bounded (5 s for the
  // login, 8 s through `fetchJson`) and an unreachable Jellyseerr stops at the first: this await
  // used to wait on undici's 300 s alone, contradicting the rule above.
  const jellyseerrCookie = config.jellyseerr.apiKey
    ? await loginToJellyseerr(username, password, jellyfinId || undefined, jellyfinUsername).catch(() => null)
    : null;

  const { token, jti } = await createSessionToken(
    jellyfinUsername,
    role,
    jellyfinUsername,
    jellyfinId,
    jellyfinToken,
    jellyseerrCookie ?? undefined
  );
  const userId = jellyfinId || jellyfinUsername;
  const expired = sessionDb.create(jti, userId, device, deviceId);
  // Les sessions expirées que ce passage vient d'effacer : leurs jetons ne serviront plus.
  void revokeJellyfinDevices(expired, "session expirée");
  await closeReplacedSession(req, "remplacée par une connexion");
  logAuthEvent("login", { user: jellyfinUsername, ip, device, role });
  if (expired.length) logAuthEvent("expired", { user: jellyfinUsername, count: expired.length });
  const lang = userPrefsDb.getLang(userId, config.app.language);
  const res = NextResponse.json({ ok: true, role });
  setSignedInCookies(res, token, lang);
  return res;
}
