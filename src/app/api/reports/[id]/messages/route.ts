import { NextRequest, NextResponse } from "next/server";
import { reportsDb } from "@/lib/db";
import { claimReportImages, detail, isOwner, LIMITS, markSeenBy, notifyAdmin, notifyAuthor } from "@/lib/reports";
import { imagesFromForm, saveReportImage } from "@/lib/reportImages";
import { reportCaller, reportError, reportFor, withUploadSlot } from "@/lib/reportRequest";
import { reportMessageAllowed } from "@/lib/writeLimits";

export const dynamic = "force-dynamic";

/**
 * Un commentaire — de l'auteur ou de l'administrateur —, images comprises. L'autre côté est
 * prévenu, et sa pastille s'allume.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = await reportCaller(req);
  if (who instanceof NextResponse) return who;
  // Avant le formulaire, qui peut peser 90 Mo : un commentaire se tape à la main, et vingt par
  // minute n'en sont plus (D12, voir `writeLimits.ts`).
  if (!reportMessageAllowed(who.userId)) return reportError("quota", 429, "Trop de commentaires en peu de temps");
  const report = reportFor((await params).id, who);
  if (report instanceof NextResponse) return report;
  if (report.status === "draft") return reportError("draftNoComment", 409, "Un brouillon ne se commente pas");
  return withUploadSlot(who, async () => {
    const form = await req.formData().catch(() => null);
    if (!form) return reportError("form", 400, "Formulaire illisible");
    const body = typeof form.get("body") === "string" ? String(form.get("body")).trim().slice(0, LIMITS.MAX_MESSAGE) : "";
    const images = imagesFromForm(form);
    if ("code" in images) return reportError(images.code, 400, images.detail);
    if (!body && images.length === 0) return reportError("empty", 400, "Message vide");
    // Un plafond par signalement, commentaires compris : sans lui, un fil pouvait remplir `data/`,
    // le seul volume inscriptible, qui porte aussi la base et les journaux (relu le 24/09/2026).
    // Et le plafond du jour, que les images des commentaires ne comptaient pas : un fil après
    // l'autre, chacun rempli jusqu'à 24, faisait environ 18 Go par jour et par compte (D12). Les
    // deux contrôlés et réservés d'un seul pas, avant le premier `await` (F58).
    const claim = claimReportImages(who, report.id, images.length);
    if ("code" in claim) return reportError(claim.code, claim.status, claim.detail);

    const byAuthor = isOwner(report, who);
    try {
      const message = reportsDb.addMessage(report.id, byAuthor ? "user" : "admin", who.userName, body);
      for (const image of images) if (!(await saveReportImage(report.id, message.id, image.original, image.shown, claim))) break;
    } finally {
      claim.release();
    }
    const updated = reportsDb.get(report.id)!;
    markSeenBy(updated, who);
    if (byAuthor) void notifyAdmin(updated, "comment");
    else void notifyAuthor(updated, "reply");
    return NextResponse.json(detail(updated, who), { status: 201 });
  });
}
