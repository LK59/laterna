import { Fmp4Reader, fragmentIndexAt, parseInit, scanFragments, type Fmp4Fragment, type Fmp4Init } from "./fmp4";

/**
 * Le moteur du lecteur des téléchargements (19/10/2026) — un chemin à part, voulu tel par Victor :
 * rien ici n'est partagé avec le lecteur en ligne (`webcodecs/`, `ExperimentalPlayerHost`), dont la
 * stabilité ne doit pas dépendre d'une fonction en bêta.
 *
 * Le fichier est déjà dans la forme que MediaSource attend (`fmp4.ts`) : on lui confie l'en-tête,
 * puis les fragments dans l'ordre, une minute d'avance au plus, trente secondes derrière la tête
 * au plus. Un saut vide le tampon et repart du fragment qui couvre la position. Rien n'est
 * décodé par nous, et rien n'est réécrit — sauf le fragment trop long (H.264 de Jellyfin : jusqu'à
 * des minutes entre deux IDR), confié par morceaux de quelques secondes que `Fmp4Reader` refait en
 * fragments à part ; un saut y repart de l'image d'entrée la plus proche avant la position, quitte
 * à reculer d'un morceau (`fmp4.ts`, « Le fragment trop long »).
 *
 * Le fichier peut être encore en train d'arriver : `available()` dit jusqu'où il est écrit, et le
 * moteur attend la suite au lieu de déclarer la fin (`complete()` le dit).
 */

export interface OfflineSource {
  /** Les octets demandés, ou moins s'ils ne sont pas encore écrits. */
  read(offset: number, length: number): Promise<Uint8Array>;
  /** Combien d'octets du fichier sont sur l'appareil. */
  available(): number;
  /** Le fichier est-il entier ? */
  complete(): boolean;
  /**
   * L'index des fragments à partir d'une position, quand une source sait le donner d'un coup (le
   * serveur, pour un téléchargement en cours) ; `null` : on l'établit nous-mêmes, sur ce que
   * `localAvailable` dit être sur l'appareil. `done` : cet index est celui du film entier.
   */
  scan?(from: number): Promise<{ fragments: Fmp4Fragment[]; next: number; done?: boolean } | null>;
  /** Ce qui est sur l'appareil, où lire l'index octet par octet reste rapide. */
  localAvailable?(): number;
}

/** L'ouverture demandée est au-delà de ce qui est préparé : l'écran le dit, et rien n'est lu (`open`). */
export class OfflineNotReady extends Error {
  constructor() {
    super("passage pas encore préparé");
  }
}

/**
 * Levée par la source : le fichier a été repréparé de zéro (le serveur a redémarré, `generation`), et
 * l'index de ce moteur ne dit plus rien de juste sur ses octets.
 */
export class OfflineVersionChanged extends Error {
  constructor() {
    super("la version préparée a changé");
  }
}

export interface OfflineEngineEvents {
  onError(message: string): void;
  /**
   * Ce moteur ne lira plus rien, mais un neuf à la même position le peut : le navigateur a repris la
   * MediaSource (`closed`, iPhone en arrière-plan), ou le fichier a été repréparé (`version`).
   */
  onLost?(why: "closed" | "version"): void;
  /** Un saut au-delà de ce qui existe encore (téléchargement et préparation en cours) : on reste au bord. */
  onBeyond?(availableUntil: number): void;
  /** Pour le journal du lecteur et la trace : ouverture, sauts, fin. */
  trace?(line: string): void;
}

/** Une minute d'avance : ~15 Mo à 2 Mb/s, ~30 Mo à 4 Mb/s — loin des plafonds de WebKit (105 Mio). */
const AHEAD_S = 60;
const BEHIND_S = 30;
/** Au-delà du dernier fragment connu, de combien une position peut encore attendre la suite. */
const BEYOND_S = 15;
/** Ce qui manque encore — la suite du fichier, un morceau que le réseau n'a pas rendu : redemandé après. */
const RETRY_PUMP_MS = 2_000;
/** Un trou laissé par le navigateur n'est relu que toutes les dix secondes : la mémoire manque encore. */
const REFILL_EVERY_MS = 10_000;
/** En deçà, l'écart entre ce qui a été confié et ce qui est chargé n'est pas un trou. */
const HOLE_S = 1;
/** Version changée : tant qu'il reste plus que cela dans le tampon, on le joue avant de repartir. */
const VERSION_GRACE_S = 5;
/** L'attente de l'en-tête confié, puis le répit avant l'unique nouvel essai (`open`). */
const APPEND_INIT_MS = 10_000;
const RETRY_ATTACH_MS = 2_000;
/** Le pire d'une ouverture qui finit par passer : lecture, index, deux attachements et le répit. */
export const OFFLINE_OPEN_GUARD_MS = 40_000;

type MediaSourceLike = MediaSource;

function createMediaSource(): MediaSourceLike {
  // iPhone : ManagedMediaSource seulement (iOS 17.1+). Partout ailleurs, MediaSource.
  const managed = (globalThis as { ManagedMediaSource?: { new (): MediaSource } }).ManagedMediaSource;
  if (managed) return new managed();
  if (typeof MediaSource === "undefined") throw new Error("MediaSource indisponible sur cet appareil");
  return new MediaSource();
}

export function offlinePlaybackSupported(mime: string): boolean {
  const managed = (globalThis as { ManagedMediaSource?: { isTypeSupported(t: string): boolean } }).ManagedMediaSource;
  if (managed) return managed.isTypeSupported(mime);
  return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(mime);
}

/** Une étape qui ne répond pas devient une erreur nommée, au lieu d'un écran noir sans fin. */
function within<T>(promise: Promise<T>, ms: number, stage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`bloqué à l'étape « ${stage} »`)), ms);
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error: unknown) => (clearTimeout(timer), reject(error))
    );
  });
}

export class OfflineEngine {
  /** Où en est l'ouverture — dit par l'erreur et par le journal quand elle n'aboutit pas. */
  stage = "lecture de l'en-tête";
  private mediaSource: MediaSourceLike | null = null;
  private buffer: SourceBuffer | null = null;
  private url: string | null = null;
  private init: Fmp4Init | null = null;
  private reader: Fmp4Reader | null = null;
  private fragments: Fmp4Fragment[] = [];
  private scanned = 0;
  /** Le prochain fragment à confier au tampon. */
  private nextIndex = 0;
  /**
   * Après un saut (ou une ouverture en cours de film) : l'instant à montrer, pour que le premier
   * morceau confié commence à une image d'entrée qui le précède (`Fmp4Reader.fragment`). Effacé
   * dès que cet ajout est fait — la suite se lit dans l'ordre.
   */
  private seekFrom: number | undefined;
  private pumping = false;
  /**
   * Les sauts passent un par un, et la boucle d'ajout se tait tant qu'il en reste un (relecture du
   * 19/10/2026) : deux appuis rapides sur +10 s faisaient courir le second `remove` pendant que la
   * boucle relancée par le premier ajoutait — `InvalidStateError`, et « Lecture impossible ».
   */
  private seekChain: Promise<void> = Promise.resolve();
  private seekPending = 0;
  /** Une seule relecture de l'index à la fois : deux en parallèle ajoutaient deux fois les mêmes fragments. */
  private rescanning: Promise<void> | null = null;
  private closed = false;
  /** Change à chaque saut : une boucle d'ajout partie avant lui s'arrête d'elle-même. */
  private generation = 0;
  private ended = false;
  /** L'index du serveur a dit « film entier » : la fin est connue avant que l'appareil ait tout (24/12/2026). */
  private indexedAll = false;
  private opened = false;
  /**
   * La seule relance en attente. Chaque `timeupdate` sans suite en armait une de plus, et chacune se
   * réarmait : une dizaine de demandes d'index par seconde au lieu d'une toutes les deux (24/12/2026).
   */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Le navigateur a retiré du média devant la tête (ManagedMediaSource) : à relire (`refill`). */
  private evicted = false;
  private refilledAt = 0;
  /** Jusqu'où le tampon a été rempli depuis le dernier vidage : en deçà, ce qui n'y est plus a été retiré. */
  private givenTo = 0;
  private removing = false;
  /** La dernière position atteinte en lisant — où revenir après un saut au-delà de ce qui existe. */
  private settled = 0;
  private readonly onTime = () => {
    if (!this.video.seeking) this.settled = this.video.currentTime;
    // Une relance attend déjà : elle passera, inutile de redemander à chaque battement.
    if (this.retryTimer === null) void this.pump();
  };
  private readonly onSeeking = () => void this.seek(this.video.currentTime);

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly source: OfflineSource,
    private readonly duration: number | null,
    private readonly events: OfflineEngineEvents
  ) {}

  /** Ouvre le fichier et attache la source à l'élément ; rend le type MIME confié. */
  async open(startAt: number): Promise<string> {
    const head = await within(this.source.read(0, Math.min(this.source.available(), 4 * 1024 * 1024)), 15_000, this.stage);
    const init = parseInit(head);
    if (!init) throw new Error("Le début du fichier n'est pas encore téléchargé");
    if (!offlinePlaybackSupported(init.mime)) throw new Error(`Format non lu par cet appareil (${init.mime})`);
    this.init = init;
    this.reader = new Fmp4Reader((o, l) => this.source.read(o, l), init.tracks);
    this.scanned = init.end;
    this.stage = "index des fragments";
    await within(this.rescan(), 20_000, this.stage);
    // Une reprise au-delà de ce qui est préparé (film vu à moitié en ligne, téléchargement à peine
    // commencé) : le saut qui la refusait revenait « où l'on était », c'est-à-dire à cette même position
    // — une boucle sans image, un message et une demande d'index par tour (24/12/2026). Refusée ici,
    // avant de toucher à l'élément : ouvrir plus tôt aurait écrasé la vraie reprise.
    if (this.beyond(startAt)) throw new OfflineNotReady();

    try {
      await this.attach(init);
    } catch (error) {
      // Un en-tête que le navigateur ne prend pas en 10 s, ouvert juste après la fermeture d'une autre
      // lecture (iPad sous Chrome, 24/11/2026 : trois fois en une soirée, 4 à 12 s après un « close », et
      // un nouvel essai une minute plus tard passait) : on démonte cette MediaSource, on laisse 2 s au
      // navigateur pour libérer la précédente, et on recommence une fois. Un refus franc ne repasse pas.
      if (!(error instanceof Error) || !error.message.startsWith("bloqué à l'étape « en-tête") || this.closed) throw error;
      this.events.trace?.("hors ligne : en-tête sans réponse en 10 s — MediaSource démontée, nouvel essai dans 2 s");
      this.detach();
      await new Promise((r) => setTimeout(r, RETRY_ATTACH_MS));
      if (this.closed) throw error;
      await this.attach(init);
    }
    this.stage = "premier fragment";
    this.events.trace?.(`hors ligne : ouvert, ${this.fragments.length} fragments sur l'appareil, ${init.mime}`);
    this.video.addEventListener("timeupdate", this.onTime);
    this.video.addEventListener("seeking", this.onSeeking);
    if (startAt > 0) this.video.currentTime = startAt;
    this.settled = startAt;
    this.nextIndex = Math.max(0, fragmentIndexAt(this.fragments, startAt));
    this.seekFrom = startAt > 0 ? startAt : undefined;
    this.opened = true;
    void this.pump();
    return init.mime;
  }

  /**
   * Le navigateur a repris la MediaSource : iOS le fait à une page restée derrière, et une source
   * fermée ne se rouvre pas (`mseSource.ts`, `lost`). Seul un moteur neuf peut continuer.
   */
  get lost(): boolean {
    return this.opened && !this.closed && this.mediaSource?.readyState === "closed";
  }

  /** Le film entier est-il connu — sur l'appareil, ou par l'index d'une copie finie du serveur ? */
  private whole(): boolean {
    return this.indexedAll || this.source.complete();
  }

  /** Une position que ni l'appareil ni le serveur n'ont encore. */
  private beyond(target: number): boolean {
    return !this.whole() && target > (this.fragments[this.fragments.length - 1]?.time ?? 0) + BEYOND_S;
  }

  /** Une erreur du tampon ou de la lecture : la perte de la source, un changement de version, ou une vraie panne. */
  private fail(error: unknown): void {
    if (this.closed) return;
    const why = this.lost ? "closed" : error instanceof OfflineVersionChanged ? "version" : null;
    if (why && this.events.onLost) this.events.onLost(why);
    else this.events.onError(error instanceof Error ? error.message : String(error));
  }

  /** Une MediaSource neuve attachée à l'élément, l'en-tête confié. */
  private async attach(init: Fmp4Init): Promise<void> {
    this.stage = "ouverture de MediaSource";
    const mediaSource = createMediaSource();
    this.mediaSource = mediaSource;
    // Une fermeture que nous n'avons pas demandée (`detach` oublie la source avant).
    mediaSource.addEventListener("sourceclose", () => {
      if (this.mediaSource === mediaSource && this.lost) this.fail(new Error("source fermée par le navigateur"));
    });
    // ManagedMediaSource exige que la lecture à distance soit coupée pour s'attacher.
    this.video.disableRemotePlayback = true;
    await within(
      new Promise<void>((resolve) => {
        mediaSource.addEventListener("sourceopen", () => resolve(), { once: true });
        // `srcObject` d'abord, comme le lecteur en ligne (`mseSource.ts`) : c'est ainsi que Safari
        // attache une ManagedMediaSource ; l'adresse `blob:` sinon.
        try {
          (this.video as HTMLVideoElement & { srcObject: unknown }).srcObject = mediaSource;
        } catch {
          this.url = URL.createObjectURL(mediaSource);
          this.video.src = this.url;
        }
      }),
      10_000,
      this.stage
    );
    this.stage = "en-tête confié au navigateur";
    this.buffer = mediaSource.addSourceBuffer(init.mime);
    this.buffer.addEventListener("bufferedchange", (event) => this.onBufferedChange(event));
    if (this.duration && Number.isFinite(this.duration)) mediaSource.duration = this.duration;
    await within(this.append(init.bytes), APPEND_INIT_MS, this.stage);
  }

  /** L'élément rendu à vide (comme `close`, sans fermer le moteur). */
  private detach(): void {
    try {
      (this.video as HTMLVideoElement & { srcObject: unknown }).srcObject = null;
      this.video.removeAttribute("src");
      this.video.load();
    } catch {
      /* l'élément est déjà démonté */
    }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.buffer = null;
    this.mediaSource = null;
  }

  /** Pour le panneau technique : le type confié à MediaSource et les fragments connus. */
  describe(): { mime: string | null; fragments: number; lastFragmentAt: number | null } {
    const last = this.fragments[this.fragments.length - 1];
    return { mime: this.init?.mime ?? null, fragments: this.fragments.length, lastFragmentAt: last ? last.time : null };
  }

  /** Où le fichier est lisible : jusqu'à la fin du dernier fragment présent. */
  playableUntil(): number {
    if (this.whole()) return this.duration ?? Infinity;
    const last = this.fragments[this.fragments.length - 1];
    return last ? last.time : 0;
  }

  /** Rapporte les fragments arrivés depuis la dernière lecture de l'index. */
  private rescan(): Promise<void> {
    this.rescanning ??= this.readIndex().finally(() => {
      this.rescanning = null;
    });
    return this.rescanning;
  }

  private async readIndex(): Promise<void> {
    if (!this.init) return;
    const video = this.init.tracks.find((t) => t.kind === "video")!;
    const remote = await this.source.scan?.(this.scanned).catch((error: unknown) => {
      if (error instanceof OfflineVersionChanged) throw error;
      return null;
    });
    if (remote) {
      if (remote.done) this.indexedAll = true;
      this.fragments.push(...remote.fragments.filter((f) => f.offset >= this.scanned));
      this.scanned = Math.max(this.scanned, remote.next);
      return;
    }
    const limit = this.source.localAvailable?.() ?? this.source.available();
    const { fragments, next } = await scanFragments((o, l) => this.source.read(o, l), this.scanned, limit, video);
    this.fragments.push(...fragments);
    this.scanned = next;
  }

  private append(bytes: Uint8Array): Promise<void> {
    const buffer = this.buffer;
    if (!buffer) return Promise.reject(new Error("tampon fermé"));
    return new Promise<void>((resolve, reject) => {
      const done = () => {
        buffer.removeEventListener("updateend", done);
        buffer.removeEventListener("error", fail);
        resolve();
      };
      const fail = () => {
        buffer.removeEventListener("updateend", done);
        buffer.removeEventListener("error", fail);
        reject(new Error("le navigateur a refusé un fragment"));
      };
      buffer.addEventListener("updateend", done);
      buffer.addEventListener("error", fail);
      buffer.appendBuffer(bytes as BufferSource);
    });
  }

  private remove(from: number, to: number): Promise<void> {
    const buffer = this.buffer;
    if (!buffer || to <= from) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        this.removing = false;
        resolve();
      };
      buffer.addEventListener("updateend", done, { once: true });
      buffer.remove(from, to);
      this.removing = true;
    });
  }

  /**
   * ManagedMediaSource (iPhone, Safari) a le droit de retirer du média quand la mémoire manque, et le dit
   * par `bufferedchange`. Rien ne l'écoutait ici : la tête s'arrêtait sur le trou, et l'avance mesurée
   * jusqu'à son bord restant courte, le moteur versait tout le reste du fichier (24/12/2026). Une
   * MediaSource ordinaire n'a pas cet événement.
   */
  private onBufferedChange(event: Event): void {
    const removed = (event as Event & { removedRanges?: TimeRanges }).removedRanges;
    if (this.closed || this.removing || !removed) return;
    for (let i = 0; i < removed.length; i++) {
      if (removed.end(i) <= this.video.currentTime + 0.1) continue;
      this.evicted = true;
      void this.pump();
      return;
    }
  }

  /** Relit ce que le navigateur a retiré devant la tête : ce qui suit le trou part, et tout revient dans l'ordre. */
  private async refill(now: number): Promise<void> {
    const hole = this.bufferedEndAround(now);
    if (hole >= this.givenTo - HOLE_S) return;
    this.refilledAt = Date.now();
    this.events.trace?.(`hors ligne : média retiré par le navigateur, relu depuis ${hole.toFixed(1)} s`);
    await this.remove(hole, this.timelineEnd());
    this.ended = false;
    this.givenTo = hole;
    this.nextIndex = Math.max(0, fragmentIndexAt(this.fragments, hole));
    this.seekFrom = hole;
  }

  private timelineEnd(): number {
    return this.mediaSource && Number.isFinite(this.mediaSource.duration) ? this.mediaSource.duration : 1e7;
  }

  /** Attendre que le tampon ait fini son opération en cours : on n'ajoute ni ne vide pendant. */
  private async idle(): Promise<void> {
    while (this.buffer?.updating) await new Promise((r) => this.buffer!.addEventListener("updateend", r, { once: true }));
  }

  private bufferedEndAround(t: number): number {
    const ranges = this.video.buffered;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= t + 0.5 && ranges.end(i) >= t) return ranges.end(i);
    return t;
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.closed || !this.buffer || this.seekPending > 0) return;
    this.clearRetry();
    this.pumping = true;
    const generation = this.generation;
    /** Arrêtée sur quelque chose qui viendra : à reprendre par la relance, plus rien d'autre ne le ferait. */
    let later = false;
    try {
      while (!this.closed && generation === this.generation && this.seekPending === 0) {
        const now = this.video.currentTime;
        // Derrière la tête : gardé trente secondes, pour revenir un peu en arrière sans relire. Plus une
        // fois la fin confiée : un `remove` rouvre la source, que rien ne refermait — sur Chrome et Firefox,
        // le film s'arrêtait sur sa dernière image sans jamais finir (24/12/2026).
        if (!this.ended && now - BEHIND_S > 1 && this.video.buffered.length && this.video.buffered.start(0) < now - BEHIND_S) {
          await this.idle();
          if (generation !== this.generation || this.seekPending > 0) break;
          await this.remove(0, now - BEHIND_S);
          continue;
        }
        if (this.evicted) {
          if (Date.now() - this.refilledAt < REFILL_EVERY_MS) {
            later = true;
            break;
          }
          await this.idle();
          if (generation !== this.generation || this.seekPending > 0 || this.closed) break;
          this.evicted = false;
          await this.refill(now);
          continue;
        }
        if (this.ended || this.bufferedEndAround(now) - now >= AHEAD_S) break;
        if (this.nextIndex >= this.fragments.length) {
          await this.rescan();
          if (this.nextIndex < this.fragments.length) continue;
          if (this.whole() && this.mediaSource?.readyState === "open") {
            this.ended = true;
            this.mediaSource.endOfStream();
            this.events.trace?.("hors ligne : fin du fichier confiée");
          }
          break;
        }
        const fragment = this.fragments[this.nextIndex];
        const onDevice = this.source.complete();
        const piece = await this.reader!.fragment(fragment, this.seekFrom);
        if (generation !== this.generation || this.closed) break;
        if (!piece) {
          // Tout devait être sur l'appareil et n'y est plus (stockage évincé) : le dire, sans attendre en vain.
          if (onDevice) throw new Error("il manque une partie du fichier sur l'appareil");
          // Le réseau n'a pas rendu ce morceau. Tampon vidé, l'image arrêtée n'envoie plus de
          // `timeupdate` : sans relance, la lecture ne repartait jamais au retour du réseau (24/12/2026).
          later = true;
          break;
        }
        if (!piece.entry) {
          // Aucune image d'entrée avant la position dans ce morceau : on part de la dernière du
          // précédent. Le premier morceau d'un fragment en a toujours une — la garde ne sert qu'à
          // ne jamais boucler.
          if (this.nextIndex === 0) this.seekFrom = undefined;
          else {
            this.nextIndex -= 1;
            this.seekFrom = Infinity;
          }
          continue;
        }
        await this.idle();
        if (generation !== this.generation || this.seekPending > 0 || this.closed) break;
        await this.append(piece.bytes);
        const ranges = this.video.buffered;
        if (ranges.length) this.givenTo = Math.max(this.givenTo, ranges.end(ranges.length - 1));
        // Un saut arrivé pendant l'ajout a déjà posé sa position et son point de départ : n'y touche pas.
        if (generation !== this.generation) break;
        this.seekFrom = undefined;
        this.nextIndex += 1;
      }
    } catch (error) {
      // Version changée : ce qui est dans le tampon reste bon — on le joue, la nouvelle avance pendant ce temps.
      const now = this.video.currentTime;
      if (error instanceof OfflineVersionChanged && !this.lost && this.bufferedEndAround(now) - now > VERSION_GRACE_S) later = true;
      else this.fail(error);
    } finally {
      this.pumping = false;
    }
    // Un fichier qui arrive encore : on repasse plus tard voir s'il a grandi.
    if (this.closed || generation !== this.generation || this.seekPending > 0) return;
    if (later || (!this.ended && this.nextIndex >= this.fragments.length)) {
      this.clearRetry();
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.pump();
      }, RETRY_PUMP_MS);
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private seek(target: number): Promise<void> {
    this.seekPending += 1;
    const run = this.seekChain
      .then(() => this.applySeek(target))
      .catch((error) => this.fail(error))
      .finally(() => {
        this.seekPending -= 1;
        // Le dernier saut passé, la boucle reprend d'où il l'a posée.
        if (this.seekPending === 0) void this.pump();
      });
    this.seekChain = run;
    return run;
  }

  private async applySeek(target: number): Promise<void> {
    if (this.closed || !this.buffer) return;
    await this.rescan();
    const index = fragmentIndexAt(this.fragments, target);
    if (index < 0) return;
    // Au-delà de ce que le serveur a préparé : le message, et retour là où on était (Victor,
    // 19/10/2026) — la tête restait au bord de ce qui existe, sur une attente sans fin.
    if (this.beyond(target)) {
      this.events.onBeyond?.(this.fragments[this.fragments.length - 1].time);
      this.video.currentTime = this.settled;
      return;
    }
    // Déjà dans le tampon : rien à faire, la boucle d'ajout reprend d'elle-même.
    const ranges = this.video.buffered;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= target && ranges.end(i) > target + 1) return;
    this.generation += 1;
    this.events.trace?.(`hors ligne : saut à ${target.toFixed(1)} s, fragment ${index}`);
    // La boucle en cours s'arrête au prochain pas (`seekPending`) ; on attend qu'elle l'ait fait, puis
    // la fin de l'opération du tampon, avant de le vider.
    while (this.pumping) await new Promise((r) => setTimeout(r, 20));
    await this.idle();
    if (this.closed || !this.buffer) return;
    // Rouvrir un flux déclaré fini : un `remove` le repasse en `open`, et la fin sera redite.
    this.ended = false;
    this.evicted = false;
    await this.remove(0, this.timelineEnd());
    this.givenTo = 0;
    this.nextIndex = index;
    this.seekFrom = target;
  }

  close(): void {
    this.closed = true;
    this.clearRetry();
    this.video.removeEventListener("timeupdate", this.onTime);
    this.video.removeEventListener("seeking", this.onSeeking);
    this.detach();
  }
}
