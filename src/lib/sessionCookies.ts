import type { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { SESSION_COOKIE, SESSION_MAX_AGE } from "@/lib/auth";
import { LOCALE_COOKIE } from "@/lib/i18n";

/**
 * Un an, comme le choix d'une langue dans le Compte. Le cookie de langue suivait la durée de la session,
 * sept jours, mais elle seule se prolonge à l'usage : une semaine après la connexion il disparaissait, et le
 * catalogue, les fiches et la recherche repassaient en français pour un compte d'une autre langue (24/12/2026).
 */
const LOCALE_MAX_AGE = 60 * 60 * 24 * 365;

/** La langue de l'interface sur cet appareil — écrite à la connexion, à l'entrée d'un lien, et par le proxy. */
export function setLocaleCookie(res: NextResponse, lang: string): void {
  res.cookies.set(LOCALE_COOKIE, lang, {
    sameSite: "lax",
    secure: config.app.cookieSecure,
    maxAge: LOCALE_MAX_AGE,
    path: "/",
  });
}

/**
 * Les deux cookies d'une connexion réussie — la session et la langue du compte —, écrits une fois.
 *
 * Deux chemins ouvrent une session du foyer : la connexion Jellyfin (`/api/auth/jellyfin`) et le compte
 * administrateur local (`adminSessionResponse`) — mêmes attributs, d'où une seule écriture.
 */
export function setSignedInCookies(res: NextResponse, token: string, lang: string): void {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.app.cookieSecure,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });
  setLocaleCookie(res, lang);
}
