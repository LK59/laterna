"use client";

import { useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { useToast } from "@/components/Toast";
import { apiAction } from "@/lib/apiAction";
import { fetcher } from "@/lib/swr";

/**
 * Enregistrer un réglage d'une fiche Radarr ou Sonarr, l'un après l'autre.
 *
 * Ces services ne prennent que l'objet entier. Les fiches renvoyaient celui de leur dernier rendu :
 * basculer « Surveillé » puis une saison (ou un profil) avant la relecture remettait le premier réglage
 * à son ancienne valeur, avec deux « enregistré ». Corrigé le 08/10/2026 pour les saisons entre elles
 * seulement, et la fenêtre restait ouverte entre la réponse et la relecture (24/12/2026).
 *
 * Chaque enregistrement attend donc le précédent et part de l'objet relu à cet instant, jamais de celui
 * de l'écran : rien à retenir, et un envoi refusé ne repart pas avec le suivant. `change` reçoit cet
 * objet, pour un réglage qui vit dans une liste (les saisons).
 *
 * `saving` reste vrai jusqu'à la dernière relecture : l'écran montre alors ce que le service a gardé.
 */
export function useRecordSave<T extends object>(key: string, messages: { success: string; error: string }) {
  const { mutate } = useSWRConfig();
  const toast = useToast();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);
  const [saving, setSaving] = useState(false);

  async function send(change: (current: T) => Partial<T>) {
    try {
      const current = (await fetcher(key)) as T;
      // `apiAction` et non `fetch`, qui ne lève pas sur un 404 ou un 502 : l'écran annonçait
      // « enregistré » quoi que le serveur ait répondu.
      await apiAction(key, { method: "PUT", body: JSON.stringify({ ...current, ...change(current) }) });
      toast.success(messages.success);
      await mutate(key);
    } catch {
      toast.error(messages.error);
    } finally {
      waiting.current -= 1;
      if (waiting.current === 0) setSaving(false);
    }
  }

  function save(change: (current: T) => Partial<T>) {
    waiting.current += 1;
    setSaving(true);
    queue.current = queue.current.then(() => send(change));
  }

  return { saving, save };
}
