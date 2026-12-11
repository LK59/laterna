import path from "node:path";
import { LOG_DIR, appendJsonLine } from "@/lib/logFile";

/**
 * La piste d'audit (`data/logs/audit.log`, remédiation P1 de l'audit de sécurité du 10/12/2026) : les
 * fichiers d'origine téléchargés (`logDownload`), les gestes de l'administrateur (`logAdminAction`), et
 * l'effacement d'un téléchargement sur l'ancienne adresse après un passage (`passage-freed`, §119).
 *
 * Ces lignes vivaient dans `server.log`, à côté des erreurs que **les navigateurs** y font écrire
 * (`logClientError`) et des gestes hors ligne qu'ils déclenchent : même bornés par compte (F9, F52), une
 * poignée de comptes complices pouvaient encore faire tourner ses soixante archives et emporter la trace
 * de qui a téléchargé quoi, ou de ce que l'administrateur a changé. Ici n'écrit que le serveur, pour un
 * geste réel, et chaque auteur paie la sienne : aucune ligne venue d'un navigateur n'y entre.
 *
 * Chaque auteur a un budget par jour et par sorte de ligne (`LogQuota`, seau = `scope`), car chacun de ces
 * gestes se répète depuis un navigateur : une plage `bytes=0-0` redemandée en boucle écrivait une ligne
 * « fichier téléchargé » à chaque fois, et `POST /api/passage/fetched` réécrit la sienne à chaque appel.
 * Mesuré le 11/12/2026 dans `server.log` : 388 octets au plus par auteur et par jour (13 lignes en tout
 * depuis septembre) — 256 Ko, des centaines de fois au-dessus, soit ~900 téléchargements par jour et par
 * compte. Un compte ne peut donc faire tourner la piste qu'à ce rythme — 512 Ko par jour avec ses deux gestes :
 * seul, plus d'un an pour en chasser les soixante archives ; vingt comptes complices, un mois —, et le premier
 * dépassement se dit le jour même — dans
 * `server.log` (une alarme de l'activité) **et ici** (`noticeKeep`), à la place des lignes tues.
 *
 * Les lignes d'avant restent dans `server.log` jusqu'à ce que sa rotation les emporte : l'activité lit les
 * deux (`offlineDownloads.ts`, la vue Journaux, `reportLogs.ts`).
 */

export const AUDIT_LOG = () => path.join(LOG_DIR, "audit.log");
/** Le même historique que `server.log`, d'où ces lignes viennent : soixante archives de 5 Mo. */
export const AUDIT_LOG_KEEP = 60;
/** 307 octets la plus lourde au 11/12/2026 (un titre d'épisode) ; la liste de `passage-freed` est bornée. */
export const AUDIT_LINE_MAX_BYTES = 16 * 1024;
export const AUDIT_DAILY_BYTES = 256 * 1024;

export type AuditScope = "admin" | "download" | "offline";

/**
 * Une ligne d'audit, au nom de `entry.user`. Ne lève jamais : un disque plein ne coupe ni un téléchargement
 * ni un réglage.
 */
export function appendAuditLine(entry: { timestamp: string; level: string; scope: AuditScope; user: string; message: string } & Record<string, unknown>): void {
  try {
    appendJsonLine(AUDIT_LOG(), entry, {
      keep: AUDIT_LOG_KEEP,
      maxLineBytes: AUDIT_LINE_MAX_BYTES,
      quota: { user: entry.user, bucket: entry.scope, bytesPerDay: AUDIT_DAILY_BYTES, noticeKeep: AUDIT_LOG_KEEP },
    });
  } catch {
    /* une ligne perdue ne coûte rien au geste */
  }
}
