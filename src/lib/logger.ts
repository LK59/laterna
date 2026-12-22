import { redactLogText } from "@/lib/stripAccessToken";
import { SERVER_LOG_FILE, SERVER_LOG_KEEP, appendJsonLine } from "@/lib/logFile";
import { appendAuditLine } from "@/lib/auditLog";

// Minimal structured logging — no external dependency, still readable via
// `docker logs`, but each line is a single JSON object so it can be grepped
// or parsed (e.g. `docker logs cine-app | jq 'select(.scope=="qbittorrent")'`).

/**
 * Et sur disque, parce que `docker logs` ne survit pas au déploiement.
 *
 * Le conteneur est recréé à chaque mise à jour, et l'application est redéployée plusieurs fois
 * par jour : une erreur qu'un spectateur rencontre le soir a disparu avant qu'on la cherche. La
 * seule classe de panne qu'on ne pouvait pas instruire était donc celle du serveur — alors même
 * que le journal du lecteur, lui, est écrit dans un fichier depuis le début, et que c'est
 * précisément lui qui a permis de trouver les vraies causes plutôt que de les deviner.
 *
 * Les deux sorties, et pas l'une ou l'autre : la console reste ce qu'on regarde en direct pendant
 * qu'on travaille, le fichier ce qu'on relit après coup.
 *
 * Le fichier et ses soixante générations sont déclarés dans `logFile.ts` (le budget par compte y
 * écrit ses dépassements) et réexportés ici, où on les a toujours cherchés.
 *
 * Trois générations jusqu'au 24/09/2026 : depuis qu'il reçoit aussi les erreurs des navigateurs, une
 * boucle d'erreurs sur un seul téléphone pouvait remplir 5 Mo en une soirée, et l'unique archive
 * d'avant emportait alors les erreurs serveur des jours précédents.
 */
export { SERVER_LOG_FILE, SERVER_LOG_KEEP };

/**
 * Une panne amont, journalisée au plus une fois par service et par minute (14/10/2026, §92).
 *
 * Jellyfin injoignable, `server.log` recevait la même ligne `ENOTFOUND` en boucle — le catalogue,
 * l'index « vu », chaque route —, des centaines par heure pour un seul fait, et les autres erreurs
 * s'y noyaient. La première passe ; les suivantes de la minute sont comptées, et la ligne d'après
 * dit combien ont été tues (`suppressed`).
 */
const UPSTREAM_LOG_EVERY_MS = 60_000;
// Sur `globalThis`, effacée avant chaque test (`vitest.setup.ts`) : la limite d'un test ne doit pas
// taire la ligne qu'un autre attend.
type LogLimitHolder = { __cineUpstreamLogged?: Map<string, { at: number; suppressed: number }> };
function upstreamLoggedMap(): Map<string, { at: number; suppressed: number }> {
  const holder = globalThis as LogLimitHolder;
  return (holder.__cineUpstreamLogged ??= new Map());
}

/** Pour les tests. */
export function resetUpstreamLogLimit(): void {
  upstreamLoggedMap().clear();
}

function upstreamHostOf(err: unknown): string | null {
  if (!(err instanceof Error) || (err as { code?: unknown }).code !== "upstream_unreachable") return null;
  const host = (err as { host?: unknown }).host;
  if (typeof host === "string" && host) return host;
  // Sans hôte nommé : le début du message (« hôte ne répond pas (…) »).
  return err.message.split(" ")[0] || "amont";
}

export function logError(scope: string, err: unknown, context?: Record<string, unknown>, now = Date.now()): void {
  const host = upstreamHostOf(err);
  let suppressed = 0;
  if (host) {
    const upstreamLogged = upstreamLoggedMap();
    const seen = upstreamLogged.get(host);
    if (seen && now - seen.at < UPSTREAM_LOG_EVERY_MS) {
      seen.suppressed += 1;
      return;
    }
    suppressed = seen?.suppressed ?? 0;
    upstreamLogged.set(host, { at: now, suppressed: 0 });
  }
  const entry = {
    timestamp: new Date().toISOString(),
    level: "error",
    scope,
    message: err instanceof Error ? err.message : String(err),
    ...context,
    ...(host ? { upstream: host } : {}),
    ...(suppressed > 0 ? { suppressed } : {}),
  };
  console.error(JSON.stringify(entry));
  /**
   * La pile, sur disque seulement.
   *
   * Elle est ce qui distingue « Jellyfin a refusé » de « on a appelé Jellyfin depuis un endroit
   * qu'on ne soupçonnait pas », et c'est exactement ce qu'on veut relire après coup. Elle
   * encombrerait la console en direct, où le message suffit — d'où sa présence ici et là seule.
   */
  appendJsonLine(SERVER_LOG_FILE, {
    ...entry,
    stack: err instanceof Error && err.stack ? err.stack.split("\n").slice(0, 6).join(" | ") : undefined,
  }, { keep: SERVER_LOG_KEEP });
}


/**
 * Une erreur née dans un navigateur, au même journal que celles du serveur.
 *
 * Le même fichier et non un troisième : une panne se lit le plus souvent des deux côtés à la fois
 * — une route qui répond mal, un écran qui en meurt — et les deux lignes côte à côte, à la même
 * minute, racontent ce qu'aucune ne dit seule. `scope: "client"` suffit à les séparer avec `jq`.
 *
 * Tout ici vient du navigateur, donc c'est lui qui déciderait de la place prise sur disque : les
 * chaînes sont coupées, et seuls les champs connus passent. `user` vient de la session, jamais du
 * corps de la requête.
 */
const CLIENT_FIELDS = ["source", "name", "url", "digest", "agent", "build"] as const;

/**
 * Une erreur de navigateur, en octets écrits, et ce qu'un compte peut en écrire par jour (revue de
 * sécurité du 10/12/2026, F52). Les coupes ci-dessous comptent des caractères : en `U+0001`, une ligne
 * forgée pesait ~35 Ko, et la limite de 30 par minute laissait un seul compte faire tourner les 300 Mo
 * de `server.log` en quelques heures — et avec eux les téléchargements et les actions de
 * l'administrateur que l'activité y lit. Mesuré au 11/12/2026 : 942 octets la plus lourde, 47 en
 * tout depuis septembre. Le budget est celui des erreurs de ce compte seulement : les lignes d'audit
 * (`logDownload`, `logAdminAction`) n'en dépendent pas, si bien qu'un compte qui l'épuise ne fait pas
 * taire ses propres téléchargements.
 */
export const CLIENT_ERROR_LINE_MAX_BYTES = 16 * 1024;
export const CLIENT_ERROR_DAILY_BYTES = 1024 * 1024;

export function logClientError(user: string, report: Record<string, unknown>): void {
  // Sans jeton (`redactLogText`, revue de sécurité du 20/10/2026) : le message d'une erreur réseau,
  // l'adresse de la page ou une pile recopient des adresses qui peuvent porter `ApiKey=` ou
  // `castToken=`. Après la coupe, qui reste la même borne.
  const text = (value: unknown, max: number) => (typeof value === "string" && value ? redactLogText(value.slice(0, max)) : undefined);
  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level: "error",
    scope: "client",
    user,
    message: text(report.message, 500) ?? "(sans message)",
  };
  for (const field of CLIENT_FIELDS) {
    const value = text(report[field], 300);
    if (value) entry[field] = value;
  }
  console.error(JSON.stringify(entry));
  const stack = text(report.stack, 4000);
  appendJsonLine(SERVER_LOG_FILE, {
    ...entry,
    // Même forme que la pile d'une erreur serveur : six lignes, sur une seule.
    stack: stack ? stack.split("\n").slice(0, 6).map((line) => line.trim()).join(" | ") : undefined,
  }, { keep: SERVER_LOG_KEEP, maxLineBytes: CLIENT_ERROR_LINE_MAX_BYTES, quota: { user, bucket: "client", bytesPerDay: CLIENT_ERROR_DAILY_BYTES } });
}

/**
 * Une action de l'administrateur sur le compte de quelqu'un — fermer ses sessions, corriger une
 * position, marquer un titre vu. En `info` : ce n'est pas une erreur, mais c'est ce qu'on veut
 * retrouver le jour où quelqu'un demande pourquoi sa reprise a changé. Dans la piste d'audit
 * (`audit.log`, `auditLog.ts`) depuis le 11/12/2026 — `server.log` avant, que les navigateurs font tourner.
 * `scope`, `user` et `message` posés après le contexte : aucun champ de celui-ci ne les remplace.
 */
export function logAdminAction(admin: string, action: string, context: Record<string, unknown>): void {
  const entry = { timestamp: new Date().toISOString(), level: "info", ...context, scope: "admin" as const, user: admin, message: action };
  console.log(JSON.stringify(entry));
  appendAuditLine(entry);
}

/**
 * Un fichier téléchargé depuis le lecteur (« Télécharger le fichier », 19/10/2026) : qui, quel titre,
 * quelle taille. En `info`, dans la piste d'audit (`audit.log`) avec les actions de l'administrateur,
 * lisible dans Activité. Une ligne par téléchargement, pas par plage : une reprise après coupure n'en
 * écrit pas d'autre.
 */
export function logDownload(user: string, context: { itemId: string; title: string | null; sizeBytes: number | null }): void {
  try {
    const entry = { timestamp: new Date().toISOString(), level: "info", scope: "download" as const, user, message: "fichier téléchargé", ...context };
    console.log(JSON.stringify(entry));
    appendAuditLine(entry);
  } catch {
    /* un disque plein ne doit pas couper un téléchargement */
  }
}
