import { clientAddressOf } from "@/lib/trustedProxy";
import { NextRequest, NextResponse } from "next/server";
import { HttpError, UpstreamUnreachableError, UPSTREAM_UNREACHABLE } from "@/lib/http";
import { logError } from "@/lib/logger";

// A reverse proxy (Nginx, Traefik, Caddy — the deployment this app assumes, see README) APPENDS
// its own address to X-Forwarded-For rather than replacing it, so the header can arrive as
// "<whatever the client sent>, <proxy's address>". Reading the first entry (as this code used to)
// trusts a value the client fully controls, making IP-keyed rate limiting (login brute-force,
// MDBList quota) trivially bypassable by sending a random value per request. The last entry is
// the one appended by the proxy actually connecting to us, which is the one worth trusting for a
// single-hop deployment.
export function getClientIp(req: NextRequest): string {
  // L'adresse de la connexion quand elle ne vient pas d'un relais de confiance — voir `trustedProxy.ts`.
  return clientAddressOf(req.headers) ?? "unknown";
}

export async function withErrorHandling<T>(fn: () => Promise<T>, scope = "api"): Promise<NextResponse> {
  try {
    const data = await fn();
    return NextResponse.json(data);
  } catch (err) {
    return upstreamErrorResponse(err, scope);
  }
}

/**
 * La réponse d'une route dont l'appel a échoué — journal complet, texte d'écran filtré.
 *
 * Le journal garde tout (`logError`). La réponse, elle, ne recopie ce que l'amont a dit qu'à un
 * administrateur (audit du 10/12/2026, F65) : `fetchJson` construit ses erreurs avec la parole de
 * l'amont — « 404 Not Found: <300 octets du corps> », « jellyfin:8096 ne répond pas (ECONNREFUSED) » —,
 * et `withErrorHandling` comme les routes favori, vu, reprise et épisodes les renvoyaient telles quelles
 * à n'importe quel compte du foyer : l'adresse interne d'un service, le corps de ses erreurs. Les pages
 * de gestion, réservées à l'administrateur, gardent le texte entier — c'est leur diagnostic (« This movie
 * has already been added »). Un compte ordinaire reçoit une phrase fixe, le statut et le code — ce que
 * l'écran traduit déjà (`apiErrorText`). `status` impose le statut des routes qui répondaient toujours
 * 502, pour qu'un client qui le lit ne change pas de chemin.
 */
export async function upstreamErrorResponse(
  err: unknown,
  scope: string,
  options: { status?: number; context?: Record<string, unknown> } = {},
): Promise<NextResponse> {
  const status = options.status ?? (err instanceof HttpError ? err.status : 502);
  logError(scope, err, { status, ...options.context });
  const message = await publicErrorMessage(err);
  /**
   * Un code à côté du message quand l'amont est injoignable.
   *
   * Le statut reste 502 — il dit déjà « la faute est en amont » — mais il ne distingue pas un
   * service absent d'un service qui a répondu de travers. Le code, lui, se compare : c'est ce
   * qui permet à l'écran de dire « la bibliothèque ne répond pas » plutôt que de réciter le
   * message d'une couche réseau. Même motif que `jellyfin_reauth_required`.
   */
  if (err instanceof UpstreamUnreachableError) {
    return NextResponse.json({ error: message, code: UPSTREAM_UNREACHABLE }, { status });
  }
  // Un refus nommé par la route (`HttpError` avec un code) : l'écran le traduit, le journal
  // garde la phrase française — voir `apiErrorCodes.ts`.
  if (err instanceof HttpError && err.code) {
    return NextResponse.json({ error: message, code: err.code }, { status });
  }
  return NextResponse.json({ error: message }, { status });
}

/**
 * Une erreur porte-t-elle la parole d'un service amont ? Un service injoignable (hôte et détail
 * réseau), ou un `HttpError` sans code : tous ceux-là sont construits par les clients (`fetchJson`,
 * qBittorrent, Jackett, laterna-xray) avec le statut et le corps de la réponse ; un refus écrit par une
 * route porte toujours un code (`apiErrorCodes.ts`) et reste lisible par tous.
 */
function carriesUpstreamText(err: unknown): boolean {
  return err instanceof UpstreamUnreachableError || (err instanceof HttpError && !err.code);
}

async function publicErrorMessage(err: unknown): Promise<string> {
  const raw = err instanceof Error ? err.message : "Unknown error";
  if (!carriesUpstreamText(err) || (await callerIsAdmin())) return raw;
  if (err instanceof UpstreamUnreachableError) return "Service injoignable";
  return `Le service a répondu par une erreur (${(err as HttpError).status})`;
}

/**
 * Le rôle de l'appelant, lu seulement sur ce chemin d'erreur. Importé à la demande : ce module est
 * chargé par la plupart des routes et par des tests qui n'ont pas de requête. Le moindre échec (hors
 * requête, cookie illisible, base indisponible) vaut « pas administrateur » — le texte filtré est la
 * réponse sûre, et une vérification sur le chemin d'erreur d'un autre ne doit jamais devenir l'erreur.
 */
async function callerIsAdmin(): Promise<boolean> {
  try {
    const [{ cookies }, { verifySessionFull }, { SESSION_COOKIE }] = await Promise.all([
      import("next/headers"),
      import("@/lib/session"),
      import("@/lib/auth"),
    ]);
    const jar = await cookies();
    const session = await verifySessionFull(jar.get(SESSION_COOKIE)?.value);
    return session?.role === "admin";
  } catch {
    return false;
  }
}
