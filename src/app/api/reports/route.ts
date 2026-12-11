import { NextRequest, NextResponse } from "next/server";
import { reportsDb } from "@/lib/db";
import { claimReportImages, detail, markSeenBy, notifyAdmin, reportQuota, seanceFor, readContext, readFields, summarize } from "@/lib/reports";
import { imagesFromForm, saveReportImage } from "@/lib/reportImages";
import { captureReportLogs } from "@/lib/reportLogs";
import { jsonField, reportCaller, reportError, withUploadSlot } from "@/lib/reportRequest";

export const dynamic = "force-dynamic";

/** Mes signalements, brouillons compris, les plus récents d'abord. */
export async function GET(req: NextRequest) {
  const who = await reportCaller(req);
  if (who instanceof NextResponse) return who;
  return NextResponse.json({ reports: reportsDb.listForUser(who.userId).map((r) => summarize(r, who)) });
}

/**
 * Créer un signalement — envoyé, ou gardé en brouillon (`draft`). Un formulaire : `report` (le JSON
 * des choix et du texte), `context`, et les images (`images`, avec `shown` au même rang quand le
 * navigateur a dû convertir). À l'envoi, les journaux de la personne sont figés avec lui et
 * l'administrateur est prévenu.
 */
export async function POST(req: NextRequest) {
  const who = await reportCaller(req);
  if (who instanceof NextResponse) return who;
  // Le plafond du jour avant de lire le formulaire, qui peut peser 90 Mo — un premier tri, sans rien
  // lire. Il est repris après, avec celui des brouillons (c'est le formulaire qui dit s'il en est
  // un) et celui des images, dans le pas synchrone qui crée le signalement.
  const overDay = reportQuota(who, false);
  if (overDay) return reportError("quota", 429, overDay);
  return withUploadSlot(who, async () => {
    const form = await req.formData().catch(() => null);
    if (!form) return reportError("form", 400, "Formulaire illisible");
    // D'ici à `reportsDb.create`, pas un `await` : le contrôle des plafonds et ce qu'ils comptent
    // s'écrivent d'un seul pas (audit du 10/12/2026, F19/F58). Contrôlés avant la lecture du
    // formulaire seulement, des envois simultanés passaient tous.
    const draft = form.get("draft") === "1";
    const over = reportQuota(who, draft);
    if (over) return reportError("quota", 429, over);
    const fields = readFields(jsonField(form, "report"), draft);
    if (typeof fields === "string") return reportError("incomplete", 400, fields);
    const images = imagesFromForm(form);
    if ("code" in images) return reportError(images.code, 400, images.detail);
    // Le même plafond d'images du jour que les commentaires (D12, voir `imageQuota`), réservé.
    const claim = claimReportImages(who, null, images.length);
    if ("code" in claim) return reportError(claim.code, claim.status, claim.detail);

    let report;
    try {
      report = reportsDb.create(who.userId, who.userName, fields, draft, readContext(jsonField(form, "context"), req.headers.get("user-agent")));
      for (const image of images) if (!(await saveReportImage(report.id, null, image.original, image.shown, claim))) break;
    } finally {
      claim.release();
    }
    // Un brouillon supprimé pendant l'envoi de ses images n'existe plus (F5).
    const saved = reportsDb.get(report.id);
    if (!saved) return reportError("notFound", 404, "Signalement introuvable");
    if (!draft) {
      const logs = captureReportLogs(who.userName, { id: fields.itemId, title: fields.itemTitle });
      reportsDb.setLogs(report.id, logs);
      reportsDb.setSeance(report.id, seanceFor(fields, logs));
      markSeenBy(saved, who);
      void notifyAdmin(saved, "new");
    }
    return NextResponse.json(detail(reportsDb.get(report.id)!, who), { status: 201 });
  });
}
