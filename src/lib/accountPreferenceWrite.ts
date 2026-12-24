"use client";

import { mutate as globalMutate } from "swr";

const KEY = "/api/user/preferences";
type Prefs = Record<string, unknown>;

/**
 * Par champ : le numéro du dernier geste, les envois sans réponse, et la valeur que le serveur est connu tenir —
 * avec le geste qui l'a confirmée, pour qu'une réponse plus ancienne ne la défasse pas.
 */
type Slot = { last: number; pending: number; confirmed: unknown; confirmedBy: number };
const slots = new Map<string, Slot>();

/**
 * Change une préférence du compte : l'affichage suit tout de suite, le serveur confirme (24/12/2026).
 *
 * Quatre réglages écrivaient chacun la clé avec `optimisticData` et un résultat bâti sur la donnée d'avant.
 * Deux gestes de suite, avant la réponse du premier : SWR rend au second la dernière donnée *validée*, sans le
 * premier changement — le premier interrupteur revenait à son ancienne valeur et y restait, alors que le
 * serveur avait bien les deux. Ici la donnée affichée est changée champ par champ, sur ce qu'elle vaut à cet
 * instant ; un échec ne rend que le champ en échec, à sa dernière valeur confirmée et non à celle affichée avant le
 * geste : le même interrupteur touché deux fois hors ligne revenait sinon au premier geste, que le serveur n'a jamais eu.
 *
 * `value` reçoit la valeur affichée du champ, pour les réglages rangés dans un objet (`homeOwn`).
 */
export async function writeAccountPreference(field: string, value: (shown: unknown) => unknown, body: Prefs): Promise<void> {
  const slot = slots.get(field) ?? { last: 0, pending: 0, confirmed: undefined, confirmedBy: 0 };
  slots.set(field, slot);
  const mine = ++slot.last;
  // Rien en route : ce qui est affiché est ce que le serveur a donné.
  const settled = slot.pending++ === 0;
  const show = (next: (shown: unknown) => unknown) =>
    globalMutate(KEY, (current?: Prefs) => ({ ...(current ?? {}), [field]: next(current?.[field]) }), { revalidate: false });
  try {
    await show((shown) => {
      if (settled) slot.confirmed = shown;
      return value(shown);
    });
    const res = await fetch(KEY, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(String(res.status));
    if (mine > slot.confirmedBy) {
      slot.confirmed = value(slot.confirmed);
      slot.confirmedBy = mine;
    }
  } finally {
    slot.pending--;
    // Reposée même après un succès : une relecture partie pendant l'envoi (retour du réseau) a pu ramener l'ancienne
    // valeur. Un geste plus récent encore en route garde l'affichage ; la dernière réponse reçue le tranche.
    if (mine === slot.last || slot.pending === 0) await show(() => slot.confirmed);
  }
}
