/**
 * Au plus `max` opérations de fichier en vol à la fois (13/11/2026).
 *
 * Le parcours lançait d'un coup un `stat` par fichier et un `readdir` par dossier — ~35 000 sur la vraie
 * bibliothèque. Les fils de libuv les finissent plus vite que la boucle ne les relit, et la boucle relit
 * en une passe tout ce qui est fini : mesuré sur la production (`stats-scan-bench.spec.ts`), des blocages
 * de 250 à 770 ms d'un trait pendant le parcours, alors que le reste de l'analyse rendait déjà la main
 * toutes les ~20 ms. Trente-deux en vol bornent ce qu'une passe peut avoir à relire.
 *
 * Sorti de `storage-scan.ts` le 24/12/2026 : le tri n'avait besoin que de cette fonction, et importer
 * l'analyse la lance au chargement — un parcours complet du disque partait à l'ouverture du tri, en même
 * temps que sa collecte.
 */
export function fsSlots(max: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}
