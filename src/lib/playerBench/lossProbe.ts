/**
 * Le relevé d'une source vidéo que le navigateur reprend en cours de lecture (enquête WebKit du 24/12/2026).
 *
 * WebKit peut recharger l'élément de lui-même : la MediaSource se ferme, perd ses tampons, puis se rouvre
 * vide, sans une erreur, quelques millisecondes plus tard. Le journal du lecteur n'en montrait que la
 * conséquence. Ce relevé-ci note la suite exacte des événements, et surtout **qui** a rechargé : `load`,
 * `src` et `srcObject` sont observés sur l'élément, et un `emptied` qu'aucun de ces gestes n'annonce est
 * une décision du navigateur.
 *
 * Branché par le banc seulement (`lossScenarios.ts`), sur l'élément que le pont montre : rien du lecteur
 * n'est modifié, et `stop` rend l'élément tel qu'il était.
 */

/** `navigateur` : rechargé sans geste de la page ; `code` : une erreur de l'élément ; `page` : notre propre geste. */
export type LossOrigin = "navigateur" | "code" | "page";

export interface LossSeen {
  /** Millisecondes depuis le début du relevé. */
  at: number;
  origin: LossOrigin;
  errorCode: number | null;
  /** La tête au dernier échantillon d'avant la perte : `currentTime` vaut 0 après un rechargement. */
  lastTime: number;
  /** L'heure de l'appareil, à chercher dans ses rapports (Réglages → Données d'analyse). */
  clock: string;
}

export interface LossReport {
  events: string[];
  samples: string[];
  dropped: number;
  losses: LossSeen[];
  /** Un canvas WebGL vit, sur iOS, dans le même processus que la vidéo : perdu au même instant, c'est lui qui est mort. */
  webgl: { available: boolean; lostAt: number[] };
  reopened: boolean;
  appendedBytes: number;
}

type AnySource = {
  readyState: string;
  sourceBuffers: ArrayLike<SourceBuffer>;
} & EventTarget;

const ELEMENT_EVENTS = [
  "abort", "emptied", "loadstart", "loadedmetadata", "error", "play", "playing", "pause", "waiting", "stalled", "seeking", "seeked", "ended",
] as const;
const SOURCE_EVENTS = ["sourceopen", "sourceended", "sourceclose", "startstreaming", "endstreaming"] as const;
/** Un `emptied` arrive dans la tâche qui suit l'appel qui l'a provoqué ; au-delà, l'appel n'y est pour rien. */
const PAGE_CALL_MS = 250;
/** Les bornes d'une ligne du banc : les événements d'abord, les échantillons les plus récents ensuite. */
const MAX_EVENTS = 160;
const MAX_SAMPLES = 260;

const seconds = (value: number) => (Number.isFinite(value) ? value.toFixed(2) : "?");

/** Les plages d'un tampon, ou ce que le lire a levé : un tampon retiré refuse d'être lu. */
function spans(buffer: SourceBuffer): string {
  try {
    const { buffered } = buffer;
    const out: string[] = [];
    for (let i = 0; i < buffered.length; i++) out.push(`${buffered.start(i).toFixed(1)}-${buffered.end(i).toFixed(1)}`);
    return out.join(",") || "vide";
  } catch (error) {
    return error instanceof Error ? error.name : "illisible";
  }
}

export class LossProbe {
  private readonly startedAt: number;
  private readonly events: string[] = [];
  private readonly samples: string[] = [];
  private readonly losses: LossSeen[] = [];
  private readonly webglLost: number[] = [];
  private readonly undoSource: (() => void)[] = [];
  private readonly undoElement: (() => void)[] = [];
  private readonly wrapped = new Map<SourceBuffer, () => void>();
  private element: HTMLVideoElement | null = null;
  private source: AnySource | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private webglAvailable = false;
  private pageCallAt = -Infinity;
  private lastTime = 0;
  private dropped = 0;
  private appended = 0;
  private closed = false;
  private reopened = false;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.startedAt = now();
  }

  get lossCount(): number {
    return this.losses.length;
  }

  /** La première perte que la page n'a pas demandée. */
  firstLoss(): LossSeen | null {
    return this.losses.find((loss) => loss.origin !== "page") ?? null;
  }

  /** Suivre cet élément ; sans effet s'il l'est déjà. Une reconstruction peut en monter un autre. */
  follow(element: HTMLVideoElement | null): void {
    if (!element || element === this.element) return;
    this.release();
    this.element = element;
    for (const name of ELEMENT_EVENTS) {
      const listener = () => this.onElement(name);
      element.addEventListener(name, listener);
      this.undoElement.push(() => element.removeEventListener(name, listener));
    }
    this.watchPageCalls(element);
    this.followSource();
    this.note("relevé branché");
  }

  /** Lâcher l'élément avant une fermeture voulue : elle n'est pas une perte. */
  detach(): void {
    this.release();
  }

  /** Le témoin WebGL, présent dans tous les essais pour ne pas en faire varier un seul. */
  armWitness(): void {
    if (this.canvas || typeof document === "undefined") return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 16;
      const gl = canvas.getContext("webgl");
      if (!gl) return;
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      canvas.addEventListener("webglcontextlost", () => {
        this.webglLost.push(this.elapsed());
        this.note("webglcontextlost");
      });
      this.canvas = canvas;
      this.webglAvailable = true;
    } catch {
      /* pas de WebGL : le témoin manque, l'essai reste valable */
    }
  }

  /** Un geste du scénario, à sa place dans la suite des événements. */
  mark(text: string): void {
    this.note(`» ${text}`);
  }

  /** Un échantillon, toutes les 250 ms : la tête, les images, les plages, les octets envoyés. */
  sample(): void {
    const { element } = this;
    if (!element) return;
    this.followSource();
    // Après un rechargement la tête vaut 0 : garder l'endroit où le film en était.
    if (element.readyState > 0 && !element.seeking) this.lastTime = element.currentTime;
    const quality = element.getVideoPlaybackQuality?.();
    const buffers = this.source ? Array.from(this.source.sourceBuffers).map(spans).join(" | ") : "?";
    this.samples.push(
      `${this.elapsed()} t=${seconds(element.currentTime)} rs=${element.readyState} im=${quality?.totalVideoFrames ?? "?"}/${quality?.droppedVideoFrames ?? "?"}` +
        `/${(quality as { corruptedVideoFrames?: number } | undefined)?.corruptedVideoFrames ?? "?"} Mo=${(this.appended / 1e6).toFixed(1)} [${buffers}]`
    );
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
      this.dropped += 1;
    }
  }

  stop(): LossReport {
    this.release();
    this.canvas = null;
    return {
      events: this.events,
      samples: this.samples,
      dropped: this.dropped,
      losses: this.losses,
      webgl: { available: this.webglAvailable, lostAt: this.webglLost },
      reopened: this.reopened,
      appendedBytes: this.appended,
    };
  }

  private elapsed(): number {
    return Math.round(this.now() - this.startedAt);
  }

  private state(): string {
    const { element, source } = this;
    if (!element) return "";
    const buffers = source ? source.sourceBuffers.length : "?";
    return (
      `src=${source?.readyState ?? "?"} tampons=${buffers} rs=${element.readyState} rés=${element.networkState} ` +
      `err=${element.error?.code ?? "-"} t=${seconds(element.currentTime)}${element.paused ? " pause" : ""}${element.seeking ? " saut" : ""}`
    );
  }

  private note(what: string): void {
    if (this.events.length >= MAX_EVENTS) {
      // Les premiers événements sont l'ouverture ; ce sont les derniers qui disent la perte.
      this.events.splice(20, 1);
      this.dropped += 1;
    }
    this.events.push(`${this.elapsed()} ${what} ${this.state()}`.trimEnd());
  }

  private onElement(name: string): void {
    this.note(name);
    if (name === "loadstart") this.followSource();
    if (name === "emptied" || name === "error") this.lost();
  }

  private onSource(name: string): void {
    this.note(name);
    if (name === "sourceclose") {
      this.closed = true;
      this.lost();
    } else if (name === "sourceopen" && this.closed) {
      this.reopened = true;
    }
  }

  /** `sourceclose`, `emptied` et `error` disent la même perte : une seule est comptée par seconde. */
  private lost(): void {
    const at = this.elapsed();
    const previous = this.losses.at(-1);
    if (previous && at - previous.at < 1000) return;
    const errorCode = this.element?.error?.code ?? null;
    const byPage = this.now() - this.pageCallAt <= PAGE_CALL_MS;
    const origin: LossOrigin = byPage ? "page" : errorCode !== null ? "code" : "navigateur";
    this.losses.push({ at, origin, errorCode, lastTime: this.lastTime, clock: new Date().toISOString() });
  }

  private followSource(): void {
    let source: AnySource | null = null;
    try {
      source = (this.element as unknown as { srcObject: AnySource | null } | null)?.srcObject ?? null;
    } catch {
      source = null;
    }
    // Chromium passe par une adresse `blob:` : la source n'est pas joignable, l'élément seul est suivi.
    if (source && "sourceBuffers" in source && source !== this.source) {
      this.undoSource.splice(0).forEach((undo) => undo());
      this.source = source;
      this.closed = false;
      const followed = source;
      for (const name of SOURCE_EVENTS) {
        const listener = () => this.onSource(name);
        followed.addEventListener(name, listener);
        this.undoSource.push(() => followed.removeEventListener(name, listener));
      }
    }
    if (this.source) for (const buffer of Array.from(this.source.sourceBuffers)) this.countAppends(buffer);
  }

  private countAppends(buffer: SourceBuffer): void {
    if (this.wrapped.has(buffer)) return;
    const refused = () => this.note("error (tampon)");
    buffer.addEventListener("error", refused);
    const append = buffer.appendBuffer;
    buffer.appendBuffer = (data: BufferSource) => {
      append.call(buffer, data);
      this.appended += data.byteLength;
    };
    this.wrapped.set(buffer, () => {
      buffer.removeEventListener("error", refused);
      delete (buffer as { appendBuffer?: unknown }).appendBuffer;
    });
  }

  /** `load`, `src` et `srcObject` posés sur l'instance, par-dessus ceux du prototype, qui font le travail. */
  private watchPageCalls(element: HTMLVideoElement): void {
    const called = (what: string) => {
      this.pageCallAt = this.now();
      this.note(`appel de la page : ${what}`);
    };
    const load = element.load;
    element.load = () => {
      called("load()");
      load.call(element);
    };
    this.undoElement.push(() => void delete (element as { load?: unknown }).load);
    for (const name of ["src", "srcObject"] as const) {
      const inherited = findAccessor(element, name);
      if (!inherited?.get || !inherited.set) continue;
      Object.defineProperty(element, name, {
        configurable: true,
        get: () => inherited.get?.call(element),
        set: (value: unknown) => {
          called(`${name} = ${value ? "source" : "rien"}`);
          inherited.set?.call(element, value);
        },
      });
      this.undoElement.push(() => void delete (element as unknown as Record<string, unknown>)[name]);
    }
  }

  private release(): void {
    this.undoSource.splice(0).forEach((undo) => undo());
    this.undoElement.splice(0).forEach((undo) => undo());
    this.wrapped.forEach((undo) => undo());
    this.wrapped.clear();
    this.element = null;
    this.source = null;
  }
}

function findAccessor(target: object, name: string): PropertyDescriptor | undefined {
  for (let proto = Object.getPrototypeOf(target) as object | null; proto; proto = Object.getPrototypeOf(proto) as object | null) {
    const found = Object.getOwnPropertyDescriptor(proto, name);
    if (found) return found;
  }
  return undefined;
}
