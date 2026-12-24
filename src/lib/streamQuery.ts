import { logError } from "@/lib/logger";

/**
 * Les paramètres qu'une requête du relais de flux peut porter jusqu'à Jellyfin.
 *
 * Revue de sécurité du 20/10/2026 : le relais (`/api/jellyfin/stream/…`) recopiait n'importe quelle
 * chaîne de requête vers Jellyfin, signée de la clé d'administration. Les paramètres d'un
 * transcodage — débit, définition, codecs — étaient donc ceux que le navigateur voulait, sans la
 * politique que Jellyfin applique au compte. La liste reste **large** exprès (décision du
 * propriétaire) : tout ce que les points HLS, `stream.*` et sous-titres de Jellyfin comprennent et
 * que ses propres adresses (`TranscodingUrl`, manifestes, listes de sous-titres) écrivent, pour
 * qu'aucune lecture ne casse. Ce qui borne vraiment l'abus est le nombre de transcodages par compte
 * (`transcodeBudget.ts`) ; cette liste retire ce que Jellyfin n'a aucune raison de recevoir de nous
 * (`CpuCoreLimit`, `LiveStreamId`, `UserId`, et `Params`, l’ancienne forme qui empaquette tous les autres
 * en un seul et contournerait la liste).
 *
 * Noms comparés sans la casse : Jellyfin (ASP.NET) lie ses paramètres ainsi, et ses adresses
 * mélangent `MediaSourceId` et `mediaSourceId`.
 */
const ALLOWED = new Set(
  [
    // Identité de la lecture.
    // Pas `Container` (revue adverse R1 du 11/12/2026, §2 et §3) : il ne sert qu'au flux `stream` sans
    // extension, dont il choisit le conteneur de sortie — et le type de la réponse. `stream?static=true&
    // Container=vtt` faisait servir le film en `text/vtt`, lu en mémoire ; `stream?Container=<x>` ouvrait
    // un ffmpeg par conteneur sous une seule place. Ni l'application ni Jellyfin ne l'écrivent dans une
    // adresse du relais (aucune des 392 554 requêtes du relais inverse, 25/10 → 11/12/2026).
    "MediaSourceId", "PlaySessionId", "DeviceId", "DeviceProfileId", "Tag", "static", "Context",
    // Codecs et pistes.
    "VideoCodec", "AudioCodec", "SubtitleCodec", "AudioStreamIndex", "VideoStreamIndex", "SubtitleStreamIndex", "SubtitleMethod",
    // Débits, définition, cadence, profondeur.
    "VideoBitrate", "AudioBitrate", "MaxStreamingBitrate", "Width", "Height", "MaxWidth", "MaxHeight", "Framerate", "MaxFramerate",
    "MaxVideoBitDepth", "MaxRefFrames", "Profile", "Level", "AudioChannels", "MaxAudioChannels", "TranscodingMaxAudioChannels",
    "AudioSampleRate", "MaxAudioBitDepth", "EnableAudioVbrEncoding",
    // Segmentation HLS.
    "SegmentContainer", "SegmentLength", "MinSegments", "BreakOnNonKeyFrames", "runtimeTicks", "actualSegmentLengthTicks",
    "EnableAdaptiveBitrateStreaming", "EnableTrickplay", "EnableMpegtsM2TsMode",
    // Contraintes et copie.
    "RequireAvc", "RequireNonAnamorphic", "DeInterlace", "TranscodeReasons", "EnableAutoStreamCopy", "AllowVideoStreamCopy",
    "AllowAudioStreamCopy", "CopyTimestamps", "StartTimeTicks",
    // Sous-titres.
    "EnableSubtitlesInManifest", "AlwaysBurnInSubtitleWhenTranscoding", "AddVttTimeMap", "StartPositionTicks", "EndPositionTicks",
    "Index", "Format",
  ].map((name) => name.toLowerCase())
);

/** Les options propres à un codec que Jellyfin écrit dans ses adresses : `h264-profile`, `hevc-rangetype`, `aac-audiochannels`… */
const CODEC_OPTION = /^[a-z0-9]+-[a-z0-9]+$/i;

/**
 * Retirés en amont par le relais lui-même (laissez-passer, jetons) : jamais « écartés » au journal,
 * puisque leur absence est voulue — voir `withoutCastToken` et `stripAccessToken`.
 */
const SILENT = new Set(["casttoken", "api_key", "apikey"]);

export function isAllowedStreamParam(name: string): boolean {
  const lower = name.toLowerCase();
  return ALLOWED.has(lower) || CODEC_OPTION.test(name);
}

function decodedName(pair: string): string {
  const raw = pair.split("=", 1)[0].replace(/\+/g, " ");
  try {
    return decodeURIComponent(raw);
  } catch {
    // Un `%` mal formé : un nom que rien n'accepte, donc écarté.
    return raw;
  }
}

export interface FilteredStreamQuery {
  /** La chaîne à envoyer, `?…` ou vide — les paires gardées le sont octet pour octet. */
  search: string;
  /** Les paramètres gardés, décodés, au premier exemplaire de chaque nom (sans la casse). */
  params: Map<string, string>;
  /** Les noms écartés parce qu'inconnus (les jetons retirés exprès n'y sont pas). */
  dropped: string[];
}

/**
 * La chaîne de requête réduite aux paramètres permis.
 *
 * Les paires gardées ne sont ni décodées ni réencodées : la chaîne part telle que Jellyfin l'a
 * écrite. Un nom répété (`PlaySessionId=a&playsessionid=b`) ne garde que son premier exemplaire —
 * celui que Jellyfin lit —, pour que le relais et lui ne comptent jamais deux séances différentes.
 */
export function filterStreamQuery(search: string): FilteredStreamQuery {
  const body = search.startsWith("?") ? search.slice(1) : search;
  const kept: string[] = [];
  const params = new Map<string, string>();
  const dropped: string[] = [];
  for (const pair of body.split("&")) {
    if (!pair) continue;
    const name = decodedName(pair);
    const lower = name.toLowerCase();
    if (!isAllowedStreamParam(name)) {
      if (!SILENT.has(lower)) dropped.push(name);
      continue;
    }
    if (params.has(lower)) continue;
    const rawValue = pair.includes("=") ? pair.slice(pair.indexOf("=") + 1) : "";
    let value: string;
    try {
      value = decodeURIComponent(rawValue.replace(/\+/g, " "));
    } catch {
      value = rawValue;
    }
    params.set(lower, value);
    kept.push(pair);
  }
  return { search: kept.length ? `?${kept.join("&")}` : "", params, dropped };
}

/**
 * Cette adresse incruste-t-elle un sous-titre dans l'image ? Jellyfin écrit `SubtitleMethod=Encode` dans des
 * transcodages ordinaires aussi : sans index de piste, rien n'est incrusté. Lu par la négociation (incrustation
 * non demandée) et par le relais (délai de l'extraction) — `params` vient de `filterStreamQuery`, noms en minuscules.
 */
export function burnsSubtitle(params: Map<string, string>): boolean {
  const index = params.get("subtitlestreamindex");
  return params.get("subtitlemethod")?.toLowerCase() === "encode" && !!index && Number(index) >= 0;
}

/**
 * Chaque nom écarté, journalisé une fois par processus (`server.log`, `stream.param-dropped`) : si
 * Jellyfin se met à écrire un paramètre que la liste ne connaît pas et qu'une lecture casse, la
 * ligne dit lequel. La valeur n'est jamais écrite — elle pourrait être un secret. Le nombre de noms
 * retenus est borné : un client qui invente des noms en boucle ne fait pas grossir la mémoire.
 */
const LOGGED_KEY = Symbol.for("cine-app.streamParamDropped");
const MAX_LOGGED_NAMES = 500;

export function logDroppedStreamParams(dropped: string[], context: Record<string, unknown>): void {
  if (dropped.length === 0) return;
  const holder = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  const logged = (holder[LOGGED_KEY] ??= new Set());
  for (const raw of dropped) {
    const name = raw.slice(0, 64);
    const key = name.toLowerCase();
    if (logged.has(key) || logged.size >= MAX_LOGGED_NAMES) continue;
    logged.add(key);
    logError("stream.param-dropped", `Paramètre de flux écarté : ${name}`, { param: name, ...context });
  }
}

/** Pour les tests. */
export function resetDroppedStreamParamLog(): void {
  (globalThis as unknown as Record<symbol, Set<string> | undefined>)[LOGGED_KEY]?.clear();
}

/**
 * Les formes de chemin que le relais de flux sert — et elles seules (revue de sécurité du 10/12/2026,
 * F13, F14, F15, F21).
 *
 * Le dernier segment, choisi par le client, décidait seul du traitement : `stream.vtt?static=true`
 * faisait servir par Jellyfin le **film entier**, que la branche des sous-titres lisait en mémoire
 * (`res.text()`, plusieurs gigaoctets — le conteneur tué, toute la maison privée d'application) ;
 * `stream.html?static=true` le renvoyait sous le type que Jellyfin tire de l'extension demandée,
 * `text/html`, sur l'origine de l'application ; `hls1/subtitles/0.mp4` passait pour des sous-titres et
 * lançait un ffmpeg hors du compte des transcodages ; `Trickplay/…?MediaSourceId=<autre>` lisait les
 * aperçus d'un titre masqué. La forme se décide désormais ici, sur une liste fermée — celle de ce que
 * Jellyfin écrit lui-même dans ses adresses et ses listes :
 *
 *   - `stream.<conteneur vidéo/son>` avec `static=true` — le fichier, seulement (voir plus bas) ;
 *   - `master.m3u8`, `main.m3u8`, `hls1/main/<n>.mp4|ts` — le maître, la variante, les segments ;
 *   - `<source>/Subtitles/<n>/subtitles.m3u8` et `…/stream.vtt` — les sous-titres d'un maître ;
 *   - `Trickplay/<largeur>/tiles.m3u8` et `…/<n>.jpg` — les aperçus qu'un maître annonce aux lecteurs
 *     qui les lisent (Apple TV).
 *
 * Tout autre chemin est refusé, et nommé une fois dans `server.log` (`stream.path-refused`) : si
 * Jellyfin se met à écrire une forme que la liste ne connaît pas, la ligne dit laquelle.
 *
 * **Plus de flux progressif, plus de `stream` nu** (revue adverse R1 du 11/12/2026, §2 et §3). Jellyfin
 * nomme la sortie d'un transcodage d'après le fichier, l'appareil, la séance **et le conteneur** :
 * `stream.mp4`, `stream.mkv`, `stream.webm`… sans `static`, puis `stream?Container=<x>`, ouvraient chacun
 * un ffmpeg sous une seule place du compte (`transcodeBudget.ts`) — une cinquantaine par séance. Et
 * `stream?static=true&Container=vtt` faisait servir le film entier sous un type textuel. Personne ne les
 * émet : tous les profils de l'application transcodent en HLS (`deviceProfile.ts`), la lecture directe
 * (`playback/start`, `direct`) écrit `stream.<conteneur>?static=true`, les téléchargements hors ligne
 * parlent à Jellyfin sans passer par ici (`offline/jobs.ts`), et le relais inverse n'a vu, du 25/10 au
 * 11/12/2026, que `stream.mkv` et `stream.mp4`, tous `static=true`. `stream` sans extension est refusé
 * ici ; `stream.<x>` sans `static=true`, par `isRefusedProgressive`.
 */
export type StreamShape =
  | { kind: "file" }
  | { kind: "master" }
  | { kind: "variant" }
  | { kind: "segment" }
  | { kind: "subtitle-playlist"; mediaSourceId: string }
  | { kind: "subtitle-segment"; mediaSourceId: string }
  | { kind: "trickplay-playlist" }
  | { kind: "trickplay-tile" };

/**
 * Les conteneurs d'un fichier de bibliothèque, tels que Jellyfin les nomme (`MediaSource.Container`,
 * premier élément) : vidéo et son seulement — jamais un format que le navigateur afficherait comme un
 * document ni un texte que la branche des listes lirait en entier. Large exprès : un conteneur qui
 * manquerait ne casserait qu'une lecture directe, et le lecteur serveur prendrait la suite.
 */
const MEDIA_CONTAINERS = new Set([
  "mkv", "mk3d", "mka", "webm", "mp4", "m4v", "m4a", "mov", "qt", "3gp", "3g2", "avi", "divx", "xvid",
  "ts", "mts", "m2ts", "m2t", "mpegts", "tp", "trp", "mpeg", "mpg", "mpe", "m2v", "m1v", "vob", "evo",
  "ogv", "ogg", "ogm", "oga", "opus", "wmv", "wma", "asf", "flv", "f4v", "rm", "rmvb", "wtv", "dvr-ms",
  "mxf", "dv", "iso", "mp3", "aac", "ac3", "eac3", "dts", "flac", "wav", "mp2",
]);

/** Une source média dans un chemin : l'identifiant Jellyfin, nu ou en forme GUID. */
const SOURCE_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function classifyStreamPath(path: readonly string[]): StreamShape | null {
  const lower = path.map((segment) => segment.toLowerCase());
  if (lower.length === 1) {
    const [name] = lower;
    if (name === "master.m3u8") return { kind: "master" };
    if (name === "main.m3u8") return { kind: "variant" };
    const file = /^stream\.([a-z0-9_-]{1,10})$/.exec(name);
    if (file && MEDIA_CONTAINERS.has(file[1])) return { kind: "file" };
    return null;
  }
  if (lower.length === 3 && lower[0] === "hls1" && lower[1] === "main" && /^-?\d{1,6}\.(?:mp4|ts)$/.test(lower[2])) {
    return { kind: "segment" };
  }
  if (lower.length === 3 && lower[0] === "trickplay" && /^\d{1,5}$/.test(lower[1])) {
    if (lower[2] === "tiles.m3u8") return { kind: "trickplay-playlist" };
    if (/^\d{1,6}\.jpg$/.test(lower[2])) return { kind: "trickplay-tile" };
    return null;
  }
  if (lower.length === 4 && SOURCE_ID.test(path[0]) && lower[1] === "subtitles" && /^\d{1,4}$/.test(lower[2])) {
    if (lower[3] === "subtitles.m3u8") return { kind: "subtitle-playlist", mediaSourceId: path[0] };
    if (lower[3] === "stream.vtt") return { kind: "subtitle-segment", mediaSourceId: path[0] };
  }
  return null;
}

/**
 * Un fichier demandé sans `static=true` : un flux progressif, que personne n'émet et que le relais refuse
 * (revue adverse R1 du 11/12/2026, §2) — voir l'en-tête de `classifyStreamPath`.
 */
export function isRefusedProgressive(shape: StreamShape, isStatic: boolean): boolean {
  return shape.kind === "file" && !isStatic;
}

/**
 * Cette forme fait-elle tourner (ou garde-t-elle en vie) un ffmpeg chez Jellyfin ? Le maître, la
 * variante, un segment — `static` n'y change rien, Jellyfin l'ignore là — ou un `stream.*` progressif
 * qui n'est pas `static` (refusé avant d'arriver ici, `isRefusedProgressive` ; gardé compté si la garde
 * venait à manquer). Jamais les sous-titres ni les aperçus, et seulement sur la forme exacte :
 * un `subtitles/` glissé dans un chemin de segment n'en fait plus des sous-titres (F14).
 */
export function isTranscodeShape(shape: StreamShape, isStatic: boolean): boolean {
  if (shape.kind === "master" || shape.kind === "variant" || shape.kind === "segment") return true;
  if (shape.kind === "file") return !isStatic;
  return false;
}

/** Les octets d'un titre partent-ils vers un lecteur (ce que compte la limite d'un lien de partage) ? */
export function isMediaShape(shape: StreamShape): boolean {
  return shape.kind === "file" || shape.kind === "master" || shape.kind === "variant" || shape.kind === "segment";
}

const REFUSED_PATHS_KEY = Symbol.for("cine-app.streamPathRefused");

/**
 * Un chemin refusé, journalisé une fois par forme (`server.log`, `stream.path-refused`) — les nombres
 * et les identifiants ramenés à `N` et `ID`, pour qu'une forme ne s'écrive qu'une fois quel que soit le
 * titre, et que la mémoire reste bornée.
 */
export function logRefusedStreamPath(path: readonly string[], why?: string): void {
  const shape =
    path
      .map((segment) => segment.slice(0, 40).replace(/[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "ID").replace(/\d+/g, "N"))
      .join("/") + (why ? ` (${why})` : "");
  const holder = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  const logged = (holder[REFUSED_PATHS_KEY] ??= new Set());
  if (logged.has(shape) || logged.size >= MAX_LOGGED_NAMES) return;
  logged.add(shape);
  logError("stream.path-refused", `Chemin de flux refusé : ${shape}`, { shape });
}

/** Pour les tests. */
export function resetRefusedStreamPathLog(): void {
  (globalThis as unknown as Record<symbol, Set<string> | undefined>)[REFUSED_PATHS_KEY]?.clear();
}

/**
 * La chaîne de requête d'un transcodage, l'image et/ou le son forcés en copie (10/12/2026, F24) : pour
 * un compte que la politique Jellyfin prive de ré-encodage (`streamPolicyFor`). Jellyfin refuse ce
 * ré-encodage au compte lui-même, mais le relais lui parle sous la clé d'administration ; `copy` lui
 * fait faire exactement ce qu'il permettrait au compte — remuxer sans ré-encoder. La négociation, faite
 * au nom du compte, ne lui propose de toute façon jamais mieux : une lecture légitime d'un tel compte
 * est déjà une copie, et n'en est pas changée. Les autres paires partent telles quelles.
 */
export function forceStreamCopy(search: string, force: { video: boolean; audio: boolean }): string {
  if (!force.video && !force.audio) return search;
  const body = search.startsWith("?") ? search.slice(1) : search;
  const forced = new Map<string, string>();
  if (force.video) forced.set("videocodec", "VideoCodec=copy");
  if (force.audio) forced.set("audiocodec", "AudioCodec=copy");
  const out: string[] = [];
  for (const pair of body.split("&")) {
    if (!pair) continue;
    const lower = decodedName(pair).toLowerCase();
    const replacement = forced.get(lower);
    if (replacement === undefined) out.push(pair);
    else if (replacement) {
      out.push(replacement);
      forced.set(lower, "");
    }
  }
  for (const replacement of forced.values()) if (replacement) out.push(replacement);
  return out.length ? `?${out.join("&")}` : "";
}
