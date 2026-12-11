import { config } from "@/lib/config";
import { jellyfinAuthHeaders } from "@/lib/jellyfinAuth";
import { jellyfinFetch } from "@/lib/jellyfinBreaker";
import { jellyfinIdSegment } from "@/lib/jellyfinPath";

/**
 * La source média qu'une requête du relais de flux nomme appartient-elle bien au titre de l'adresse
 * (revue de sécurité du 10/12/2026, F15) ?
 *
 * Le droit du compte (`assertVisible`) et la porte d'un lien de partage ne regardent que l'identifiant
 * du chemin ; la source (`MediaSourceId=` dans la chaîne de requête, ou le premier segment d'un chemin
 * de sous-titres) partait telle quelle, sous la clé d'administration. Or Jellyfin résout les aperçus
 * d'un titre par `mediaSourceId ?? itemId` : `/api/jellyfin/stream/<titre visible>/Trickplay/320/0.jpg?
 * MediaSourceId=<titre masqué>` rendait les vignettes d'un film caché au compte par ses tags bloqués,
 * ou extérieur au titre d'un lien de partage.
 *
 * La règle : une source égale au titre passe sans rien demander — c'est le cas de toute la
 * bibliothèque ici (un fichier par titre, recensement du 11/12/2026) et de tout ce que la négociation
 * écrit. Une autre (un titre à plusieurs versions) doit figurer parmi les sources que Jellyfin donne
 * pour ce titre ; la réponse est gardée dix minutes. Sans réponse de Jellyfin : la dernière connue, même
 * périmée (revue adverse R1 du 11/12/2026, §5) — chaque plage et chaque segment passe ici, et une lecture
 * en cours répondait 403 à tout dès que le coupe-circuit s'ouvrait pour un autre appel lent, alors que
 * les octets du film, eux, passent exprès sans lui (`relayJellyfinFetch`). La même règle que
 * `streamPolicyFor`. Jamais aucune réponse pour ce titre : refusée — seul un titre à plusieurs versions
 * peut en pâtir, et sa lecture reprend dès que Jellyfin répond.
 */

const TTL_MS = 10 * 60_000;
const MAX_ITEMS = 2_000;
const TIMEOUT_MS = 5_000;

const KEY = Symbol.for("cine-app.streamMediaSources");

type Cache = Map<string, { sources: Set<string>; at: number }>;

function cache(): Cache {
  const holder = globalThis as unknown as Record<symbol, Cache | undefined>;
  return (holder[KEY] ??= new Map());
}

/** Un identifiant ramené à la forme que Jellyfin compare : minuscules, sans tirets. */
const norm = (id: string) => id.toLowerCase().replace(/-/g, "");

async function sourcesOf(itemId: string, now: number): Promise<Set<string> | null> {
  const key = norm(itemId);
  const known = cache().get(key);
  if (known && now - known.at < TTL_MS) return known.sources;
  try {
    const res = await jellyfinFetch(`${config.jellyfin.url}/Items?Ids=${jellyfinIdSegment(itemId)}&Fields=MediaSources&EnableImages=false&EnableUserData=false`, {
      headers: jellyfinAuthHeaders(config.jellyfin.apiKey),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return known?.sources ?? null;
    }
    const body = (await res.json()) as { Items?: Array<{ Id?: string; MediaSources?: Array<{ Id?: string }> }> };
    const item = body.Items?.find((i) => typeof i.Id === "string" && norm(i.Id) === key);
    // Jellyfin a répondu, sans ce titre : une vraie réponse, rien de périmé n'est servi à sa place.
    if (!item) return null;
    const sources = new Set((item.MediaSources ?? []).map((s) => (typeof s.Id === "string" ? norm(s.Id) : "")).filter(Boolean));
    const all = cache();
    all.delete(key);
    all.set(key, { sources, at: now });
    while (all.size > MAX_ITEMS) {
      const oldest = all.keys().next().value;
      if (oldest === undefined) break;
      all.delete(oldest);
    }
    return sources;
  } catch {
    return known?.sources ?? null;
  }
}

/** `true` : la source est ce titre, ou l'une de ses versions. Absente : rien à vérifier. */
export async function mediaSourceBelongs(itemId: string, mediaSourceId: string | null | undefined, now = Date.now()): Promise<boolean> {
  if (!mediaSourceId) return true;
  if (norm(mediaSourceId) === norm(itemId)) return true;
  if (!/^[0-9a-f]{32}$/.test(norm(mediaSourceId))) return false;
  const sources = await sourcesOf(itemId, now);
  return !!sources?.has(norm(mediaSourceId));
}

/** Pour les tests. */
export function forgetStreamMediaSources(): void {
  cache().clear();
}
