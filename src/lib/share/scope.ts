import { jellyfin } from "@/lib/clients/jellyfin";
import { HttpError } from "@/lib/http";
import { isJellyfinId } from "@/lib/jellyfinPath";
import type { Share } from "@/lib/share/store";

/**
 * Ce qu'un lien de partage couvre (DECISIONS.md §112) : un film — lui seul —, ou une série — elle,
 * ses saisons et ses épisodes, ceux qui arriveront compris.
 *
 * Un film se décide sans rien demander. Pour une série, c'est Jellyfin qui dit à quelle série
 * appartient un élément (`SeriesId`, le même champ que lisent `playback-state` et la langue par
 * série) ; la réponse est gardée par lien et par élément, comme `assertVisible` garde les siennes :
 * les segments d'une ouverture arrivent ensemble, une seule question pour tous.
 *
 * Une question sans réponse (Jellyfin injoignable) vaut un refus : on ne laisse pas passer ce qu'on
 * n'a pas pu vérifier. Mais ce refus n'est pas gardé, et un « oui » déjà connu lui survit, même expiré
 * (24/12/2026, comme `assertVisible`, §203.1) : retenu trente minutes comme une vraie réponse, il coupait
 * l'épisode d'un invité longtemps après le retour de Jellyfin. Un épisode ne change pas de série, et la fin
 * du lien est vérifiée ailleurs.
 */

const TTL_MS = 30 * 60_000;
const MAX = 4_000;
const verdicts = new Map<string, { inScope: boolean; at: number }>();
const inflight = new Map<string, Promise<boolean | null>>();

/** `null` : Jellyfin n'a pas répondu à la question. Seul un élément qu'il dit introuvable est un « non ». */
async function askJellyfin(share: Share, itemId: string): Promise<boolean | null> {
  if (!share.jfUserId) return false;
  try {
    const item = await jellyfin.getItemBasic(share.jfUserId, itemId);
    if (!item) return null;
    const type = (item as { Type?: string }).Type;
    const seriesId = (item as { SeriesId?: string | null }).SeriesId;
    return (type === "Episode" || type === "Season") && seriesId === share.itemId;
  } catch (error) {
    return error instanceof HttpError && (error.status === 404 || error.status === 400) ? false : null;
  }
}

export async function itemInShare(share: Share, itemId: string | null | undefined, now = Date.now()): Promise<boolean> {
  if (!isJellyfinId(itemId)) return false;
  if (itemId === share.itemId) return true;
  if (share.kind !== "series") return false;
  const key = `${share.id}:${itemId}`;
  const known = verdicts.get(key);
  if (known && now - known.at < TTL_MS) return known.inScope;
  let pending = inflight.get(key);
  if (!pending) {
    pending = askJellyfin(share, itemId).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const inScope = await pending;
  if (inScope === null) return known?.inScope ?? false;
  verdicts.delete(key);
  verdicts.set(key, { inScope, at: now });
  while (verdicts.size > MAX) verdicts.delete(verdicts.keys().next().value as string);
  return inScope;
}

export const __testing = { reset: () => { verdicts.clear(); inflight.clear(); } };
