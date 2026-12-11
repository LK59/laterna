import { NextRequest, NextResponse } from "next/server";
import { requestDeviceLabel } from "@/lib/deviceLabel";
import { config } from "@/lib/config";
import { accountRateLimitedResponse, checkAccountRateLimit, checkRateLimit, rateLimitedResponse, refundAccountRateLimit, refundRateLimit } from "@/lib/rateLimiter";
import { getClientIp } from "@/lib/api-helpers";
import { timingSafeEquals } from "@/lib/timingSafeEquals";
import { passwordAttempts, hasLeadingSpace, readCredentials } from "@/lib/passwordAttempts";
import { logAuthEvent } from "@/lib/eventLogs";
import { adminSessionResponse } from "@/lib/adminSession";
import { SetupVerifyBusyError, verifySetupAdmin } from "@/lib/settings/setup";
import { isKnownLoginAddress, localLoginAccount, rememberLoginAddress } from "@/lib/loginGuard";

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
  // Et par compte (revue du 20/10/2026) — seulement depuis une adresse d'où ce compte ne s'est jamais
  // connecté : vingt essais par heure d'un inconnu fermaient la porte à l'administrateur lui-même (F7,
  // `loginGuard.ts`).
  // Sous sa propre clé, à part d'un compte Jellyfin du même nom (revue R3, §6, `localLoginAccount`).
  const account = localLoginAccount(username);
  const known = isKnownLoginAddress(account, ip);
  if (!known && !checkAccountRateLimit(account)) {
    refundRateLimit(ip);
    return accountRateLimitedResponse(account);
  }

  // La forme donnée d'abord, la forme sans espace finale ensuite — voir `passwordAttempts`. Les
  // deux passent par `timingSafeEquals` : une comparaison qui s'arrête au premier caractère
  // différent laisse deviner le mot de passe, et ce n'est pas parce qu'il y en a deux qu'on peut
  // se le permettre une fois.
  // Le compte de `.env`, ou celui créé par l'assistant de premier lancement (DECISIONS.md §48) —
  // gardé haché, vérifié par `verifySetupAdmin`.
  let isAdmin: boolean;
  if (config.app.adminPassword) {
    isAdmin = username === config.app.adminUser && passwordAttempts(password).some((candidate) => timingSafeEquals(candidate, config.app.adminPassword));
  } else {
    try {
      // Hors de la boucle d'événements, une vérification à la fois (revue R3, §4) ; l'adresse connue
      // passe devant une rafale.
      isAdmin = await verifySetupAdmin(username, passwordAttempts(password), { priority: known });
    } catch (err) {
      if (!(err instanceof SetupVerifyBusyError)) throw err;
      // Rien n'a été vérifié : le compte ne perd pas de place, l'adresse si — c'est elle qui inonde.
      if (!known) refundAccountRateLimit(account);
      return NextResponse.json(
        { error: "Trop de tentatives, réessayez plus tard", code: "rate_limited", retryAfterS: 5 },
        { status: 429, headers: { "Retry-After": "5" } }
      );
    }
  }

  if (!isAdmin) {
    logAuthEvent("login-failed", { user: username, ip, device: requestDeviceLabel(req), reason: "compte local refusé" });
    return NextResponse.json(
      { error: "Identifiants invalides", ...(hasLeadingSpace(password) ? { code: "password-leading-space" } : {}) },
      { status: 401 }
    );
  }

  // Seuls les échecs comptent — voir `refundRateLimit` (BUREAU-2).
  refundRateLimit(ip);
  if (!known) refundAccountRateLimit(account);
  rememberLoginAddress([account], ip);
  return adminSessionResponse(req, username, ip);
}
