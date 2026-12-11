/**
 * Une `Map` bornée, qui lâche la moins récemment servie au-delà de sa borne (audit F28, 11/12/2026).
 *
 * Les mémoires de processus qui retiennent « une entrée par titre » (titres traduits, synopsis,
 * accroches, échecs récents, visuels vérifiés) avaient été pensées pour la bibliothèque — un millier
 * de titres — mais se remplissaient de tout identifiant TMDB qu'une route recevait : un compte qui
 * bouclait sur `/api/player/title/movie/<N>` pour N = 1…1 000 000 y laissait chacun jusqu'au
 * redémarrage, et menait le conteneur à sa limite mémoire. Même remède que `remember()` dans
 * `server-cache.ts` (08/10/2026) : une borne en nombre d'entrées, la moins servie part la première.
 *
 * Une sous-classe de `Map` plutôt qu'une fonction à appeler à chaque écriture : ces mémoires sont
 * lues et écrites à plusieurs endroits, et un seul `set` oublié rouvrirait la croissance. `get`
 * remonte l'entrée dans l'ordre d'usage (un `delete` et un `set`, quelques dixièmes de microseconde) :
 * les titres de la bibliothèque, relus à chaque construction du catalogue, ne partent donc jamais
 * avant ceux qu'on n'a demandés qu'une fois.
 */
/**
 * La borne des mémoires « une entrée par titre » (titres traduits, synopsis, accroches, visuels
 * vérifiés). La bibliothèque en compte ~1 200 (films et séries, 11/12/2026), relus à chaque construction
 * du catalogue : 5 000 leur laisse quatre fois la marge, et une entrée lâchée n'est qu'une lecture de
 * `kv_cache` de plus. Quelques Ko par titre : ~25 Mo au pire par mémoire, au lieu de l'illimité.
 */
export const PER_TITLE_MEMORY_MAX = 5000;

export class LruMap<K, V> extends Map<K, V> {
  constructor(readonly max: number) {
    super();
    if (!Number.isInteger(max) || max < 1) throw new Error(`LruMap : borne invalide (${max})`);
  }

  override get(key: K): V | undefined {
    if (!super.has(key)) return undefined;
    const value = super.get(key) as V;
    super.delete(key);
    super.set(key, value);
    return value;
  }

  override set(key: K, value: V): this {
    super.delete(key);
    super.set(key, value);
    while (this.size > this.max) {
      const oldest = this.keys().next();
      if (oldest.done) break;
      super.delete(oldest.value);
    }
    return this;
  }
}

/** Le même, pour un ensemble : la plus anciennement ajoutée part au-delà de la borne. */
export class LruSet<T> extends Set<T> {
  constructor(readonly max: number) {
    super();
    if (!Number.isInteger(max) || max < 1) throw new Error(`LruSet : borne invalide (${max})`);
  }

  override add(value: T): this {
    super.delete(value);
    super.add(value);
    while (this.size > this.max) {
      const oldest = this.values().next();
      if (oldest.done) break;
      super.delete(oldest.value);
    }
    return this;
  }
}
