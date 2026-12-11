// Node.js only (better-sqlite3 is a native module) — safe to import from src/proxy.ts since
// Next.js 16's Proxy always runs on the Node.js runtime (unlike the old Edge-only middleware).
import { verifySessionToken, SESSION_COOKIE, type SessionPayload } from "@/lib/auth";
import { sessionDb } from "@/lib/db";
import { shareIsActive, sharesDb } from "@/lib/share/store";
import { localAdminSessionAllowed, takeLocalAdminRotation } from "@/lib/settings/setup";

export type { SessionPayload };
export { SESSION_COOKIE };

// Full session verification: HMAC + expiry + server-side revocation check
export async function verifySessionFull(
  token: string | undefined | null
): Promise<SessionPayload | null> {
  const payload = await verifySessionToken(token);
  if (!payload) return null;
  // Un jeton sans `jti` ne peut pas être révoqué : il était toléré le temps que les jetons émis
  // avant la révocation expirent, ce qui est fait depuis longtemps. Le tolérer encore, c'est
  // garder une porte que rien ne referme.
  if (!payload.jti) return null;
  // Le compte local (administrateur sans identité Jellyfin) : ses sessions tombent quand ses
  // identifiants changent dans `.env`, et ne valent que pour le compte local actuel (F22, 11/12/2026).
  if (payload.role === "admin" && !payload.jfId) {
    closeRotatedLocalAdminSessions();
    if (!localAdminSessionAllowed(payload.u)) {
      sessionDb.delete(payload.jti);
      return null;
    }
  }
  if (!sessionDb.exists(payload.jti)) return null;
  // Une session de partage ne vit pas plus que son lien : révoqué ou passé, elle tombe à la requête
  // suivante — un film en cours compris (DECISIONS.md §112). Une ligne lue par clé primaire.
  if (payload.role === "share" && !shareIsActive(sharesDb.get(payload.sh ?? ""))) {
    // Et la ligne de session s'en va : les adresses de diffusion de ce lien (`castToken.ts`), qui ne
    // regardent que l'existence de la session, meurent avec elle.
    sessionDb.delete(payload.jti);
    return null;
  }
  return payload;
}

/**
 * Ferme les sessions du compte local si ses identifiants de `.env` ont changé depuis leur ouverture —
 * voir `takeLocalAdminRotation`. Appelée avant toute vérification d'une session locale, et avant d'en
 * ouvrir une (`adminSession.ts`) : la nouvelle ne doit jamais être prise pour une ancienne.
 */
export function closeRotatedLocalAdminSessions(): void {
  const users = takeLocalAdminRotation();
  for (const user of users ?? []) sessionDb.deleteForUser(user);
}
