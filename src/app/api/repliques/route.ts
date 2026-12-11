import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { config } from "@/lib/config";
import { createRateLimiter } from "@/lib/rateLimiter";
import { OPEN_VIEW, accountViewOf, hiddenByView } from "@/lib/blockedTags";
import { assertVisible } from "@/lib/itemVisibility";
import { cachedJellyfinMoviesAdmin } from "@/lib/server-cache";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { logError } from "@/lib/logger";
import { dialogueIndexHasLines, searchDialogue } from "@/lib/repliques/search";
import { dialogueRetryAfterSeconds, dialogueSearchAllowed, noteDialogueSearchTime } from "@/lib/repliques/searchLimit";

/**
 * Chercher une réplique dans les films (DECISIONS.md §88).
 *
 * Sans `q` : la recherche existe-t-elle ? (option active **et** index non vide) — la section et la
 * puce « Répliques » n'apparaissent qu'à cette condition. Avec `q` : les films dont une réplique
 * répond, quelques répliques chacun ; avec `film` en plus, toutes celles d'un film (« voir plus »).
 *
 * Un film que la vue du compte lui cache (tags bloqués, §54, et sa politique Jellyfin) n'apparaît
 * jamais : il est retiré **dans la requête**, comme le catalogue le retire de ses réponses — l'écran ne
 * le filtre qu'en second.
 * Une borne par compte, la même que la recherche des titres : 120 par minute ; et la sienne, plus
 * serrée, en nombre et en temps de recherche (`searchLimit.ts`, audit du 10/12/2026, F74). Un `429`,
 * de l'une ou de l'autre, s'affiche « trop de recherches », pas comme une panne (`useDialogueSearch`).
 */
export const dynamic = "force-dynamic";

const allowed = createRateLimiter(120, 60_000);
const MAX_QUERY = 200;

export async function GET(req: NextRequest) {
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const headers = { "Cache-Control": "private, no-store" };
  if (!config.repliques.enabled) return NextResponse.json({ available: false }, { headers });
  let available = false;
  try {
    available = dialogueIndexHasLines();
  } catch (error) {
    logError("repliques.search", error);
  }
  const q = (req.nextUrl.searchParams.get("q") ?? "").slice(0, MAX_QUERY).trim();
  if (!available || !q) return NextResponse.json({ available }, { headers });
  if (!allowed(session.jfId ?? session.u ?? "anonyme")) {
    return NextResponse.json({ available, error: "Trop de recherches, réessayez dans une minute." }, { status: 429, headers });
  }
  const film = req.nextUrl.searchParams.get("film");
  if (film !== null && !isJellyfinId(film)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const account = session.jfId ?? session.u ?? "anonyme";
  if (!dialogueSearchAllowed(account)) {
    const retryAfterS = dialogueRetryAfterSeconds(account);
    return NextResponse.json(
      { available, error: "Trop de recherches de répliques, réessayez dans une minute.", retryAfterS },
      { status: 429, headers: { ...headers, "Retry-After": String(retryAfterS) } }
    );
  }

  const none = () => NextResponse.json({ available, terms: [], prefixes: [], films: [] }, { headers });
  // La vue du compte (`accountViewOf`) : ses tags bloqués, et pour un compte limité par bibliothèques,
  // tags autorisés ou contrôle parental, tout ce que Jellyfin ne lui montre pas. Les répliques d'un tel
  // film lui parvenaient alors que le relais des sous-titres les lui refusait (audit du 10/12/2026).
  const view = session.jfId ? await accountViewOf(session.jfId) : OPEN_VIEW;
  const hidden: string[] = [];
  if (view.blocked.length > 0 || view.visible !== null) {
    const items = await cachedJellyfinMoviesAdmin().catch(() => null);
    // Jellyfin muet alors que le compte a des restrictions : rien plutôt qu'un titre caché.
    if (!items) return none();
    for (const item of items) if (hiddenByView(view, item)) hidden.push(item.Id);
  }
  if (film && hidden.includes(film)) return none();
  // Un film nommé : la question posée à Jellyfin pour ce compte, comme le relais des sous-titres —
  // quelle que soit la raison du refus, aucune réplique (verdict gardé par séance).
  if (film && (await assertVisible(session, film))) return none();

  // Le temps de la recherche seule, synchrone : c'est la boucle qu'elle tient (`searchLimit.ts`).
  const started = performance.now();
  try {
    const result = searchDialogue(q, film ? { hidden, itemId: film, perFilm: 30, films: 1 } : { hidden });
    return NextResponse.json({ available, ...result }, { headers });
  } catch (error) {
    // Une requête que FTS5 refuse (syntaxe) ne doit pas devenir une panne de la recherche.
    logError("repliques.search", error, { q });
    return NextResponse.json({ available, terms: [], prefixes: [], films: [] }, { headers });
  } finally {
    noteDialogueSearchTime(account, performance.now() - started);
  }
}
