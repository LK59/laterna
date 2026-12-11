import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { reportsDb, type ReportRow } from "@/lib/db";
import { canSee, whoIs, type Who } from "@/lib/reports";
import { crossSiteWrite } from "@/lib/crossSite";
import { SESSION_EXPIRED_HEADER } from "@/lib/sessionExpired";
import { REPORT_BODY_LIMIT } from "@/lib/reportLimits";
import { apiSessionVerdict } from "@/lib/sessionRevocation";
import { takeUploadSlot } from "@/lib/reportUploads";

/**
 * Ce que l'écran sait dire d'un refus, dans la langue du compte (`report.errors.<code>`). Le
 * `error` qui l'accompagne reste en français : il est pour le journal et pour qui lit la réponse
 * brute, jamais affiché tel quel (un compte réglé en anglais lisait « Formulaire illisible »).
 */
export type ReportErrorCode =
  | "unauthenticated"
  | "notFound"
  | "form"
  | "notImage"
  | "tooLarge"
  | "tooMany"
  | "empty"
  | "notDraft"
  | "draftNoComment"
  | "refused"
  | "incomplete"
  | "quota"
  // Un autre envoi du compte, ou trop d'envois de toute l'installation, est en cours (`reportUploads.ts`).
  | "busy"
  // Posé aussi par le téléphone avant d'envoyer (`prepareImage.ts`) ; le serveur le renvoie quand
  // un corps annoncé dépasse `REPORT_BODY_LIMIT` — la même phrase à l'écran.
  | "requestTooLarge";

export function reportError(code: ReportErrorCode, status: number, detail?: string): NextResponse {
  return NextResponse.json({ error: detail ?? code, code }, { status });
}

/**
 * La session de qui appelle, ou la réponse qui la refuse — et ce que le proxy faisait pour ces
 * routes, qu'il ne voit plus.
 *
 * Les signalements sont sortis du matcher du proxy (A2, 29/09/2026, voir `HORS_PROXY`) : il fallait
 * laisser Next garder 100 Mo de *chaque* corps d'API pour leurs captures, et vingt POST anonymes
 * suffisaient à remplir la mémoire. Tout ce qui suit passe donc ici, et **avant que la route ne
 * lise le corps** — chaque route l'appelle en premier. Dans l'ordre du proxy : l'écriture venue
 * d'une autre page (la même fonction que lui), puis la session, avec l'en-tête qui dit à la page
 * que c'est la sienne qui a disparu et pas un service amont, puis ce que Jellyfin a dit de son
 * jeton (`apiSessionVerdict`, la même règle que le proxy — audit du 10/12/2026, F48). Le corps
 * annoncé trop lourd vient après la session : un anonyme n'apprend rien de nos limites. Une route
 * qui ne lit qu'un petit JSON passe sa propre borne (`bodyLimit`).
 */
export async function reportCaller(req: NextRequest, opts: { bodyLimit?: number } = {}): Promise<Who | NextResponse> {
  if (crossSiteWrite(req)) return reportError("refused", 403, "Requête refusée");
  const session = await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) return sessionGone();
  // Un lien de partage ne signale rien (DECISIONS.md §112) : ces routes sont hors du proxy, sa porte
  // fermée par défaut ne les couvre pas.
  if (session.role === "share") return reportError("refused", 403, "Requête refusée");
  // Ce que Jellyfin a dit du jeton, comme le proxy le fait pour toute autre route d'API (audit du
  // 10/12/2026, F48) : un administrateur rétrogradé ou désactivé, ou son cookie volé, gardait sinon
  // la lecture de tous les signalements tant qu'il n'appelait que ces routes. Le cookie est effacé
  // comme par le proxy.
  if (apiSessionVerdict(session) === "closed") {
    const gone = sessionGone();
    gone.cookies.delete(SESSION_COOKIE);
    return gone;
  }
  // La plupart des routes ne lisent qu'un petit JSON (l'état d'un signalement) : elles n'acceptent
  // pas les 100 Mo d'un envoi d'images (F6).
  if (Number(req.headers?.get("content-length")) > (opts.bodyLimit ?? REPORT_BODY_LIMIT)) return reportError("requestTooLarge", 413, "Envoi trop lourd");
  // Un corps sans longueur annoncée (`Transfer-Encoding: chunked`) passait sous la limite ci-dessus,
  // et `formData()` le gardait entier en mémoire (audit du 08/10/2026). Un navigateur annonce
  // toujours la longueur d'un formulaire ou d'un JSON : un corps qui ne le fait pas est refusé.
  if (req.headers?.get("transfer-encoding") && !req.headers.get("content-length")) {
    return reportError("requestTooLarge", 411, "Longueur requise");
  }
  return whoIs(session);
}

function sessionGone(): NextResponse {
  const refused = reportError("unauthenticated", 401, "Non authentifié");
  refused.headers.set(SESSION_EXPIRED_HEADER, "1");
  return refused;
}

/**
 * Lit un envoi d'images sous une place (`reportUploads.ts`, F6/F85) : prise **avant** de lire le corps,
 * rendue quand la route a fini — images converties comprises, puisque `sharp` aussi tient de la
 * mémoire. Sans place libre, 429 `busy` et le corps n'est pas lu.
 */
export async function withUploadSlot(who: Who, run: () => Promise<NextResponse>): Promise<NextResponse> {
  const slot = takeUploadSlot(who.userId);
  if (!slot) {
    const busy = reportError("busy", 429, "Un autre envoi est en cours");
    busy.headers.set("Retry-After", "5");
    return busy;
  }
  try {
    return await run();
  } finally {
    slot.release();
  }
}

/** Le signalement demandé, s'il existe et que cet appelant peut le voir — sinon 404, sans dire lequel des deux. */
export function reportFor(id: string, who: Who): ReportRow | NextResponse {
  const n = Number(id);
  const report = Number.isInteger(n) && n > 0 ? reportsDb.get(n) : null;
  if (!report || !canSee(report, who)) return reportError("notFound", 404, "Signalement introuvable");
  return report;
}

/** Le JSON d'un champ de formulaire. */
export function jsonField(form: FormData, name: string): unknown {
  const raw = form.get(name);
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
