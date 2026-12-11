/**
 * Ce que les relais de Jellyfin (`/api/jellyfin/stream/…`, `/api/jellyfin/stream/subtitle/…`) laissent
 * repartir d'une réponse : son type, et la taille de ce qu'ils lisent en mémoire.
 *
 * Revue de sécurité du 10/12/2026 (F21, F13). Le relais recopiait le `Content-Type` de Jellyfin, et
 * Jellyfin le tire de l'extension que le client demande : `stream.html?static=true` servait les
 * octets d'un fichier de la bibliothèque en `text/html`, sur l'origine de l'application — un fichier
 * piégé venu d'un indexeur public devenait un script exécuté dans la session de qui ouvrait le lien.
 * Et chaque texte (liste, sous-titres) était lu en entier, sans borne : un film demandé sous un nom
 * de liste passait en mémoire.
 */

/**
 * Les types qu'un navigateur ne rend jamais comme un document actif : vidéo, son, listes HLS, WebVTT,
 * images matricielles des aperçus, octets bruts. Pas de `+xml` (un SVG, un document XML peut porter
 * un script), pas de `text/html`. Les paramètres (`; charset=…`) suivent leur type.
 */
const SAFE_TYPE =
  /^(?:video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mp4|octet-stream)|text\/vtt|image\/(?:jpeg|png|webp|gif|avif))\s*(?:;[^\r\n]*)?$/i;

/** Un type textuel quelconque : servi en texte brut, jamais sous le nom que Jellyfin lui donnait. */
const TEXTUAL_TYPE = /mpegurl|^text\/|json|xml|javascript/i;

/**
 * Le type sous lequel une réponse de Jellyfin repart : le sien s'il est sûr, `text/plain` pour un
 * texte (un document HTML s'affiche alors en clair — `X-Content-Type-Options: nosniff` est posé sur
 * toute l'application par `next.config.js`), `application/octet-stream` pour le reste.
 */
export function safeRelayContentType(upstream: string | null | undefined): string {
  const type = (upstream ?? "").trim();
  if (type && SAFE_TYPE.test(type)) return type;
  if (type && TEXTUAL_TYPE.test(type)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

/** Un type que les relais lisent en entier (listes, sous-titres, messages) plutôt que de le laisser couler. */
export function isTextualContentType(contentType: string): boolean {
  return TEXTUAL_TYPE.test(contentType);
}

/**
 * Ce qu'un relais accepte de lire en mémoire pour une liste, des sous-titres ou un message : 16 Mio.
 * La plus longue liste mesurée ici pesait 954 Ko (un épisode, 12/10/2026) ; une piste de sous-titres
 * entière en WebVTT, quelques centaines de kilo-octets. Un film en fait des milliers de fois plus.
 */
export const MAX_RELAY_TEXT_BYTES = 16 * 1024 * 1024;

/** Le corps a dépassé la borne : rien n'a été gardé, et la connexion amont est relâchée. */
export class RelayBodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`Réponse de Jellyfin au-delà de ${limit} octets`);
    this.name = "RelayBodyTooLargeError";
  }
}

type BodySource = Partial<Pick<Response, "headers" | "body" | "arrayBuffer" | "text" | "blob">>;

/**
 * Le corps entier, en texte, à condition qu'il tienne sous `max` octets — sinon
 * `RelayBodyTooLargeError`, et la lecture s'arrête là. La taille annoncée (`Content-Length`) refuse
 * d'emblée ; un corps sans taille, ou qui ment, est compté en route et coupé au premier octet de trop.
 */
export async function readBoundedText(res: BodySource, max = MAX_RELAY_TEXT_BYTES): Promise<string> {
  const declared = Number(res.headers?.get?.("content-length"));
  const body = res.body;
  if (Number.isFinite(declared) && declared > max) {
    await body?.cancel().catch(() => {});
    throw new RelayBodyTooLargeError(max);
  }
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        throw new RelayBodyTooLargeError(max);
      }
      chunks.push(value);
    }
    return new TextDecoder().decode(concat(chunks, total));
  }
  // Une réponse sans flux (un double de test, une réponse déjà matérialisée) : la même borne, après coup.
  const text =
    typeof res.text === "function"
      ? await res.text()
      : typeof res.blob === "function"
        ? await (await res.blob()).text()
        : typeof res.arrayBuffer === "function"
          ? new TextDecoder().decode(await res.arrayBuffer())
          : "";
  if (Buffer.byteLength(text, "utf-8") > max) throw new RelayBodyTooLargeError(max);
  return text;
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
