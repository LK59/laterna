import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { closeReplacedSession } from "@/lib/sessionRevocation";
import { config } from "@/lib/config";
import { setLocaleCookie } from "@/lib/sessionCookies";
import { getClientIp } from "@/lib/api-helpers";
import { forwardedFor } from "@/lib/clientAddress";
import { requestDeviceLabel } from "@/lib/deviceLabel";
import { createRateLimiter, rateKey } from "@/lib/rateLimiter";
import { logError } from "@/lib/logger";
import { isShareCode } from "@/lib/share/store";
import { redeemShare } from "@/lib/share/service";

/**
 * L'entrée d'un lien de partage (DECISIONS.md §112) : `{ code, password }` contre une session
 * `share`. Publique (`publicPaths.ts`), donc freinée deux fois : par adresse, comme la connexion,
 * et par lien — un lien qui circule ne s'essaie pas depuis cent adresses. Un refus ne dit jamais
 * pourquoi.
 *
 * Par adresse *comme la connexion* (remédiation du 11/12/2026, F32/F78) : la clé était l'adresse
 * exacte, et une IPv6 en change à chaque requête dans son /64 — `rateKey` les regroupe, comme partout.
 * Et par lien, seuls les **échecs** comptent : la place d'une entrée réussie est rendue, pour que les
 * appareils du même invité ne s'épuisent pas l'un l'autre. Les deux compteurs sont bornés en mémoire.
 * Reste qu'un tiers qui a le lien sans le mot de passe peut encore épuiser ses vingt échecs de
 * l'heure ; l'invité garde alors la session qu'il a déjà, et l'administrateur peut renouveler le lien.
 */
const perAddress = createRateLimiter(10, 15 * 60_000);
const perCode = createRateLimiter(20, 60 * 60_000);

const MAX_PASSWORD = 64;

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const body = (await req.json().catch(() => null)) as { code?: unknown; password?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!isShareCode(code) || !password || password.length > MAX_PASSWORD) {
    return NextResponse.json({ error: "Code ou mot de passe incorrect", code: "share-refused" }, { status: 400 });
  }
  // Par /48 en IPv6, comme le passage (revue R3, §6, F78) : un abonné reçoit souvent un /48 entier, et
  // chacun de ses 65 536 /64 avait dix essais à lui.
  const addressKey = rateKey(ip, 48);
  if (!perAddress(addressKey)) {
    return NextResponse.json({ error: "Trop d'essais, réessayez plus tard", code: "rate_limited" }, { status: 429 });
  }
  if (!perCode(code)) {
    // Refusé sans essai : l'adresse ne perd pas sa place pour un lien qu'un autre a épuisé.
    perAddress.refund(addressKey);
    return NextResponse.json({ error: "Trop d'essais, réessayez plus tard", code: "rate_limited" }, { status: 429 });
  }
  try {
    const result = await redeemShare(code, password, { ip, device: requestDeviceLabel(req), forwarded: await forwardedFor() });
    if (!result) return NextResponse.json({ error: "Code ou mot de passe incorrect", code: "share-refused" }, { status: 401 });
    // Seuls les échecs comptent.
    perAddress.refund(addressKey);
    perCode.refund(code);
    // La session que ce navigateur avait — un compte du foyer, un autre lien — est fermée, pas
    // seulement remplacée dans le cookie : comme une déconnexion, son jeton Jellyfin est retiré.
    await closeReplacedSession(req, "remplacée par un lien de partage");
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, result.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.app.cookieSecure,
      maxAge: Math.max(1, Math.floor((result.share.expiresAt - Date.now()) / 1000)),
      path: "/",
    });
    // La langue de l'installation, celle que l'écran d'un invité prend : sans ce cookie, le titre et le
    // synopsis que le serveur traduit lui arrivaient en français sous une interface anglaise (24/12/2026).
    setLocaleCookie(res, config.app.language);
    return res;
  } catch (err) {
    // `redeemShare` ne lève qu'après un mot de passe juste (compte du lien illisible, Jellyfin
    // injoignable) : ce n'est pas un échec de l'invité, il garde ses places (revue R3, §6).
    perAddress.refund(addressKey);
    perCode.refund(code);
    logError("share.redeem", err);
    return NextResponse.json({ error: "Le serveur média ne répond pas", code: "share-unavailable" }, { status: 502 });
  }
}
