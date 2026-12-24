"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play, PictureInPicture2, Smartphone, Volume2, VolumeX, X, Cast } from "lucide-react";
import { usePlayback, type PlaybackSession } from "@/components/PlaybackProvider";
import { useT, useLocale } from "@/components/TranslationProvider";
import { formatTime } from "@/lib/playerClock";
import { usePlaybackSession, stopOrphanSession } from "@/lib/usePlaybackSession";
import { PLAYBACK_CLIENTS } from "@/lib/playbackClients";
import { advanceTo, closePlayerSession } from "@/components/player/playerClose";
import { reportPlayback } from "@/lib/reportPlayback";
import { touchHintHeaders } from "@/lib/deviceLabel";
import { labelAudioTracks, labelSubtitleTracks } from "@/lib/trackLabel";
import { SessionTally, WatchedClock, newPlayerSessionId } from "@/lib/playerSessionTally";
import { useWatchedClockRun } from "@/components/player/session/useWatchedClockRun";
import { noteWatching } from "@/lib/resumeRewind";
import { noteSeriesLanguage } from "@/lib/noteSeriesLanguage";
import { toJellyfinLanguage } from "@/lib/trackPreferences";
import { sleepTimerLogFields, sleepTimerStore, type SleepMode } from "@/lib/sleepTimer";
import { useSleepTimer, type SleepTarget } from "@/lib/useSleepTimer";
import type { StableTakeover } from "@/lib/useStableFallback";
import {
  castEndedFields,
  castEstablishedFields,
  serverFailureFields,
  serverSleepFields,
  serverStartFields,
  serverStopFields,
  type ServerPlayerContext,
  type ServerStartWhy,
  type ServerStopWhy,
} from "@/lib/serverPlayerLog";
import {
  chromecastGlobals,
  currentChromecastSession,
  endChromecastSession,
  errorCode,
  errorDetail,
  markChromecastSessionBroken,
  requestChromecastSession,
  type CastSession,
  type RemotePlayerController,
  type RemotePlayerState,
} from "@/lib/chromecast/framework";
import { chromecastErrorReason, chromecastMediaSpec, idleOutcome, isSideLoadable, subtitleTrackId, toLoadRequest, type ChromecastSubtitleFacts } from "@/lib/chromecast/media";
import { usePlayerBackClose } from "@/lib/playerHistory";
import { castNeedsAac, rememberCastNeedsAac } from "@/lib/chromecast/aacMemory";

/**
 * Le plafond de débit demandé à Jellyfin pour un Chromecast.
 *
 * Pas celui du téléphone (`pickMaxBitrate`, qui suit son réseau) : c'est le téléviseur qui va
 * chercher le flux, sur la connexion de la maison. 20 Mb/s couvre un 1080p H.264 transcodé — le
 * plafond du profil (`buildChromecastProfile`) — avec de la marge, sans réclamer un 4K qu'il n'a
 * pas annoncé.
 */
export const CHROMECAST_MAX_BITRATE = 20_000_000;

interface Track {
  id: number;
  label: string;
}

interface RemoteView {
  currentTime: number;
  duration: number;
  paused: boolean;
  volume: number;
  muted: boolean;
  /** Le récepteur charge ou rattrape (`BUFFERING`, ou pas encore de média). */
  waiting: boolean;
}

const NO_REMOTE: RemoteView = { currentTime: 0, duration: 0, paused: false, volume: 1, muted: false, waiting: true };

type Phase = "negotiating" | "loading" | "playing" | "error";

interface StartOptions {
  resumeAt: number;
  audioStreamIndex?: number;
  /** Un sous-titre en images, incrusté par le serveur ; un sous-titre texte n'en passe pas par là. */
  burnedSubtitle?: number;
  /** Le sous-titre texte à allumer dès le chargement. */
  textSubtitle?: number | null;
  why: ServerStartWhy;
  /** Le palier de `noPictureWatchdog` : ce qui l'a déclenché, pour la ligne `start`. */
  trigger?: string;
}

/**
 * Sans image au bout de ce délai après un chargement accepté, le récepteur est tenu pour bloqué
 * (27/10/2026). Un Freebox Player POP (Android TV) a accepté un épisode — H.264 1080p, E-AC3 5.1
 * copié —, lu la liste, l'en-tête et le premier segment, puis plus rien : ni erreur ni lecture, et la
 * page tournait sans fin. Le kit ne dit pas quels sons un récepteur décode ; le seul signe est
 * l'absence d'image.
 */
const CAST_NO_PICTURE_MS = 25_000;

/**
 * La diffusion vers un Chromecast, pilotée depuis la page — DECISIONS.md §64.
 *
 * Ce n'est pas un lecteur : le récepteur lit lui-même le flux que Jellyfin lui prépare, par
 * l'adresse signée du serveur (`castUrl`, laissez-passer de six heures). La page en est la
 * télécommande : lecture/pause, saut, volume, pistes, et « Reprendre sur cet appareil ».
 *
 * Il prend le relais du lecteur natif exactement comme le lecteur serveur pour AirPlay — `cast:
 * true`, donc un choix et non un échec, donc un retour possible (`onCastEnded` → `stepBack`) — et
 * écrit les mêmes lignes au journal, marquées `target: "chromecast"`. Ce qui le distingue :
 *
 *   - **La reprise** est rapportée à Jellyfin depuis la page avec le temps du récepteur, par le
 *     même `usePlaybackSession` que les autres lecteurs.
 *   - **Une piste son** relance le flux à la même position (nouvelle négociation, comme AirPlay) ;
 *     **un sous-titre texte** s'allume sur le récepteur sans relance ; un sous-titre en images est
 *     incrusté par le serveur, donc relance.
 *   - **La fin du film** enchaîne l'épisode suivant si la page est là, sinon ferme.
 *   - **Une session perdue** (téléviseur éteint, diffusion arrêtée depuis un autre appareil) rend
 *     la main au lecteur natif, en pause, à la dernière position connue — la règle d'AirPlay.
 */
export function ChromecastPlayer({
  session,
  mode,
  takeover,
  continuesSession,
  onCastEnded,
}: {
  session: PlaybackSession;
  mode: "full" | "mini";
  takeover: StableTakeover | null;
  continuesSession?: string;
  onCastEnded: (resumeAt: number, paused?: boolean) => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const playback = usePlayback();
  const { itemId, bench } = session;
  const nextEpisode = session.getNextEpisode?.(itemId) ?? null;

  const [phase, setPhase] = useState<Phase>("negotiating");
  /** Pourquoi le téléviseur ne lit pas, en mots pour le journal — l'écran, lui, dit une phrase traduite. */
  const [error, setError] = useState<string | null>(null);
  const [remote, setRemote] = useState<RemoteView>(NO_REMOTE);
  const [device, setDevice] = useState<string | null>(() => deviceOf(currentChromecastSession()));
  const [serverTitle, setServerTitle] = useState<string | null>(null);
  const title = serverTitle ?? session.title;
  const [audioTracks, setAudioTracks] = useState<Track[]>([]);
  const [currentAudio, setCurrentAudio] = useState<number | null>(null);
  const [subtitles, setSubtitles] = useState<ChromecastSubtitleFacts[]>([]);
  const [currentSubtitle, setCurrentSubtitle] = useState<number | null>(null);
  const [playSession, setPlaySession] = useState<{
    itemId: string;
    playSessionId: string;
    mediaSourceId: string;
    playMethod?: "DirectPlay" | "DirectStream" | "Transcode";
  } | null>(null);

  // La position, qui n'avance qu'avec le récepteur : semée au point de reprise, pour qu'un arrêt
  // pendant le chargement ne rapporte pas 0:00 — la même règle que le lecteur serveur.
  const lastKnownTime = useRef(takeover?.resumeAt ?? session.resumeAt ?? 0);
  const pausedRef = useRef(false);
  const generation = useRef(0);
  /** Fermé par la croix ou la fin : plus rien à rapporter ni à rendre. */
  const closedRef = useRef(false);
  /** La main est rendue au lecteur natif : la fin de session qui suit n'est pas un incident. */
  const handedBackRef = useRef(false);
  /** Un chargement est en cours : l'arrêt de l'ancien média qu'il provoque n'est pas une fin. */
  const loadingRef = useRef(false);
  /** Une image a joué sur le récepteur dans cette séance — la ligne `cast` part une fois. */
  const establishedRef = useRef(false);
  const currentAudioRef = useRef<number | null>(null);
  const currentSubtitleRef = useRef<number | null>(null);
  /** Le sous-titre que montrait le lecteur natif au relais, tant qu'aucune liste de pistes n'est arrivée. */
  const carriedSubtitleRef = useRef<number | null>(null);
  const subtitlesRef = useRef<ChromecastSubtitleFacts[]>([]);
  /** L'index Jellyfin d'une piste son → sa langue, d'après la dernière négociation. */
  const audioLanguagesRef = useRef<Map<number, string | null>>(new Map());
  /** Le récepteur a lu ou mis en pause le média chargé : il a une image. */
  const pictureRef = useRef(false);
  /**
   * Le son ré-encodé en AAC stéréo pour ce téléviseur, depuis qu'un chargement est resté sans image
   * (`CAST_NO_PICTURE_MS`) : gardé pour les relances qui suivent — une piste, un sous-titre, l'épisode
   * suivant —, qui buteraient sur le même son.
   */
  const aacAudioRef = useRef(false);
  /** L'AAC vient du souvenir de ce téléviseur (`aacMemory.ts`), pas d'un palier de cette séance. */
  const aacRememberedRef = useRef(false);
  /** Le palier AAC vient d'être pris : la première image qui suit l'apprend pour ce téléviseur. */
  const aacLearnRef = useRef(false);
  /**
   * Un chargement de cette instance a réussi : ce que le récepteur décrit est notre média. Avant, le
   * kit peut encore décrire celui d'une diffusion précédente — sa position (7:00, la fin de l'épisode
   * d'avant) devenait le point de reprise des « Réessayer » de l'épisode suivant (29/11/2026).
   */
  const ownMediaRef = useRef(false);
  /** Un chargement a été refusé : « Réessayer » rouvre une session au lieu de reprendre celle-là. */
  const freshSessionRef = useRef(false);
  /** La session est fermée exprès pour en rouvrir une : sa fin ne rend pas la main au téléphone. */
  const renewingRef = useRef(false);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** `start` lui-même, pour la relance que décide son propre délai. */
  const startRef = useRef<(opts: StartOptions) => Promise<void>>(async () => {});

  // Le journal : une séance par titre, la même que celle du lecteur natif qui a passé la main.
  const agent = typeof navigator === "undefined" ? undefined : navigator.userAgent;
  const [firstSession] = useState(() => continuesSession ?? newPlayerSessionId());
  const logSession = useRef({ itemId, id: firstSession });
  const logContext = useRef<ServerPlayerContext>({ itemId, title, cast: true, target: "chromecast", bench, session: firstSession, agent });
  const tallyRef = useRef(new SessionTally());
  const restartsRef = useRef<Partial<Record<ServerStartWhy, number>>>({});
  const subtitleSwitchesRef = useRef(0);
  const [watched] = useState(() => new WatchedClock());
  useEffect(() => {
    if (logSession.current.itemId !== itemId) {
      logSession.current = { itemId, id: newPlayerSessionId() };
      tallyRef.current = new SessionTally();
      restartsRef.current = {};
      subtitleSwitchesRef.current = 0;
      establishedRef.current = false;
    }
    logContext.current = { itemId, title, cast: true, target: "chromecast", bench, session: logSession.current.id, agent };
  }, [itemId, title, bench, agent]);

  const playing = phase === "playing" && !remote.paused && !remote.waiting;
  useWatchedClockRun(watched, playing);

  const { stop: stopPlaybackNow, savePaused } = usePlaybackSession(
    useCallback(() => lastKnownTime.current, []),
    // Rien pour un banc d'essai, comme les deux autres lecteurs.
    playSession && !bench ? { ...playSession, client: PLAYBACK_CLIENTS.stable } : null,
    useCallback(() => pausedRef.current, [])
  );

  const stopFields = useCallback(
    (why: ServerStopWhy, ended = false) =>
      serverStopFields(logContext.current, why, lastKnownTime.current, watched.take(Date.now()), {
        ...sleepTimerLogFields(sleepTimerStore.get()),
        duration: remote.duration || null,
        ended,
        tally: tallyRef.current.summary(Date.now()),
        subtitleSwitches: subtitleSwitchesRef.current,
        restarts: restartsRef.current,
        error,
      }),
    [watched, remote.duration, error]
  );

  /**
   * La minuterie de veille (DECISIONS.md §43) : choisie dans le lecteur natif, elle survit au relais.
   * La télécommande l'ignorait — le téléviseur jouait toute la nuit, et l'épisode suivant partait malgré
   * « Fin de l'épisode » (24/12/2026). Le même moteur que les lecteurs, sur le récepteur au lieu d'un
   * élément (`sleepTargetRef`, posé avec le contrôleur du kit).
   */
  const sleepTargetRef = useRef<SleepTarget | null>(null);
  const onSlept = useCallback(
    (sleptMode: SleepMode) => {
      reportPlayback("pause", serverSleepFields(logContext.current, sleptMode, lastKnownTime.current));
      // « Fin de l'épisode » ferme aussitôt, et l'arrêt porte déjà la position : un battement « en pause »
      // parti en même temps pouvait arriver après lui et rouvrir la séance chez Jellyfin (24/12/2026).
      if (sleptMode !== "episode") savePaused();
    },
    [savePaused]
  );
  const { holdAtEnd } = useSleepTimer(sleepTargetRef, onSlept);

  /** Rend la main au lecteur natif, à la dernière position connue. */
  const handBack = useCallback(
    (source: string, paused: boolean) => {
      if (handedBackRef.current || closedRef.current) return;
      handedBackRef.current = true;
      generation.current++;
      const at = lastKnownTime.current;
      reportPlayback("fallback", castEndedFields(logContext.current, source, at, watched.take(Date.now())));
      if (!bench) noteWatching(itemId);
      onCastEnded(at, paused);
    },
    [onCastEnded, watched, itemId, bench]
  );

  /**
   * Négocie le flux pour le Chromecast puis le charge sur le récepteur.
   *
   * Chaque appel prend un numéro ; un appel dépassé (une piste choisie pendant qu'une autre se
   * négociait) abandonne, et referme chez Jellyfin la séance qu'il venait d'ouvrir — comme le
   * lecteur serveur (`stopOrphanSession`).
   */
  const start = useCallback(
    async (opts: StartOptions) => {
      const mine = ++generation.current;
      setPhase("negotiating");
      setError(null);
      if (opts.why !== "open" && opts.why !== "handover") restartsRef.current[opts.why] = (restartsRef.current[opts.why] ?? 0) + 1;
      // Un téléviseur resté noir sans l'AAC la dernière fois : chargé en AAC d'emblée.
      if (!aacAudioRef.current && castNeedsAac(deviceOf(currentChromecastSession()))) {
        aacAudioRef.current = true;
        aacRememberedRef.current = true;
      }
      let data: Record<string, unknown>;
      try {
        const res = await fetch("/api/jellyfin/playback/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...touchHintHeaders() },
          body: JSON.stringify({
            itemId,
            maxBitrate: CHROMECAST_MAX_BITRATE,
            ...(opts.audioStreamIndex !== undefined ? { audioStreamIndex: opts.audioStreamIndex } : {}),
            ...(opts.burnedSubtitle !== undefined ? { subtitleStreamIndex: opts.burnedSubtitle } : {}),
            ...(opts.resumeAt > 0 ? { startTicks: Math.floor(opts.resumeAt * 10_000_000) } : {}),
            codecSupport: { video: {}, audio: {} },
            nativeHls: true,
            castTarget: "chromecast",
            ...(aacAudioRef.current ? { forceAudioTranscode: true } : {}),
            ...(bench ? { bench: true } : {}),
          }),
        });
        data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
      } catch (e) {
        if (mine !== generation.current) return;
        const reason = e instanceof Error ? e.message : "négociation impossible";
        reportPlayback("error", serverFailureFields(logContext.current, `chromecast : négociation refusée — ${reason}`));
        setError(`négociation refusée — ${reason}`);
        setPhase("error");
        return;
      }
      const negotiated = {
        itemId,
        playSessionId: String(data.playSessionId ?? ""),
        mediaSourceId: String(data.mediaSourceId ?? ""),
        playMethod: ((data.playbackInfo as { playMethod?: string } | undefined)?.playMethod ?? "Transcode") as "DirectPlay" | "DirectStream" | "Transcode",
      };
      if (mine !== generation.current || closedRef.current || handedBackRef.current) {
        void stopOrphanSession({ ...negotiated, client: PLAYBACK_CLIENTS.stable }, opts.resumeAt);
        return;
      }
      const castUrl = typeof data.castUrl === "string" ? data.castUrl : null;
      const isDirectPlay = data.isDirectPlay === true;
      if (typeof data.title === "string") setServerTitle(data.title);

      const audioFacts = (Array.isArray(data.audioTracks) ? data.audioTracks : []) as {
        index: number;
        language: string | null;
        title: string | null;
        codec: string | null;
        channels: number | null;
        profile: string | null;
        isDefault: boolean;
      }[];
      setAudioTracks(
        labelAudioTracks(
          audioFacts.map((a) => ({
            number: a.index,
            language: a.language,
            name: a.title,
            isDefault: a.isDefault,
            isForced: false,
            codecId: a.codec,
            channels: a.channels,
            profile: a.profile,
          })),
          {
            locale,
            originalLanguage: typeof data.originalLanguage === "string" ? data.originalLanguage : null,
            canaux: (n: number) => t("player.trackLabel.channels", { n }),
            piste: (n: number) => t("player.trackLabel.track", { n }),
          }
        ).map((e) => ({ id: e.number, label: e.label }))
      );
      audioLanguagesRef.current = new Map(audioFacts.map((a) => [a.index, a.language]));
      // Sans piste demandée, celle que Jellyfin sert — comme le lecteur de la page (`PlayerHost`).
      const servedAudio = typeof data.audioStreamIndex === "number" ? data.audioStreamIndex : undefined;
      const audio = opts.audioStreamIndex ?? servedAudio ?? audioFacts.find((a) => a.isDefault)?.index ?? null;
      currentAudioRef.current = audio;
      setCurrentAudio(audio);

      const subtitleFacts = (Array.isArray(data.subtitleTracks) ? data.subtitleTracks : []) as {
        index: number;
        url: string;
        language: string | null;
        title: string | null;
        isDefault: boolean;
        isForced?: boolean;
        isHearingImpaired?: boolean;
        isExternal?: boolean;
        isText?: boolean | null;
      }[];
      const labels = new Map(
        labelSubtitleTracks(
          subtitleFacts.map((st) => ({
            number: st.index,
            language: st.language ?? null,
            name: st.title ?? null,
            isDefault: st.isDefault,
            isForced: st.isForced ?? false,
            isHearingImpaired: st.isHearingImpaired,
            isExternal: st.isExternal,
          })),
          {
            locale,
            forces: t("player.trackLabel.forced"),
            complets: t("player.trackLabel.full"),
            malentendants: t("player.trackLabel.sdh"),
            externe: t("player.trackLabel.external"),
            piste: (n: number) => t("player.trackLabel.track", { n }),
          }
        ).map((e) => [e.number, e.label])
      );
      const facts: ChromecastSubtitleFacts[] = subtitleFacts.map((st) => ({
        index: st.index,
        url: st.url,
        label: labels.get(st.index) ?? String(st.index),
        language: st.language ?? null,
        isText: st.isText ?? null,
      }));
      subtitlesRef.current = facts;
      setSubtitles(facts);
      // Le sous-titre du lecteur natif, allumé dès le chargement s'il est dans ce flux : il se perdait en
      // passant au téléviseur, alors qu'AirPlay le garde (24/12/2026).
      // Gardé jusqu'à une négociation réussie : la première refusée, « Réessayer » le perdait.
      const carried = facts.find((st) => st.index === carriedSubtitleRef.current && isSideLoadable(st));
      carriedSubtitleRef.current = null;
      const textSubtitle = opts.textSubtitle ?? carried?.index ?? null;
      const subtitle = opts.burnedSubtitle ?? textSubtitle;
      currentSubtitleRef.current = subtitle;
      setCurrentSubtitle(subtitle);

      setPlaySession(negotiated);
      const cast = currentChromecastSession();
      const globals = chromecastGlobals();
      reportPlayback("start", {
        ...serverStartFields(
          logContext.current,
          { directPlay: isDirectPlay, nativeHls: true, resumeAt: opts.resumeAt, audioStreamIndex: opts.audioStreamIndex },
          { why: opts.why, ...(opts.why === "ladder" ? { rung: 1, trigger: opts.trigger } : {}) }
        ),
        hls: isDirectPlay ? "aucun" : "récepteur",
        ...(device ? { device } : {}),
        ...(aacRememberedRef.current ? { castAac: "mémorisé" } : {}),
      });
      if (!castUrl || !cast || !globals) {
        // Plus de session : le téléviseur s'est éteint ou la liste a été fermée entre-temps.
        handBack("session perdue avant le chargement", true);
        return;
      }

      setPhase("loading");
      loadingRef.current = true;
      pictureRef.current = false;
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
      const spec = chromecastMediaSpec({
        castUrl,
        isDirectPlay,
        title: typeof data.title === "string" ? data.title : session.title,
        startSeconds: opts.resumeAt,
        subtitles: facts,
        selectedSubtitle: textSubtitle,
        origin: window.location.origin,
      });
      try {
        const answer = await cast.loadMedia(toLoadRequest(globals.chromeCast, spec));
        if (typeof answer === "string" && answer) throw answer;
      } catch (e) {
        loadingRef.current = false;
        if (mine !== generation.current) return;
        const code = errorCode(e);
        const detail = errorDetail(e);
        // Cette session ne sera plus reprise sans rouvrir la liste (`markChromecastSessionBroken`).
        markChromecastSessionBroken();
        freshSessionRef.current = true;
        reportPlayback(
          "error",
          serverFailureFields(logContext.current, `chromecast : ${chromecastErrorReason(code)}`, { code, ...(detail ? { detail } : {}), ...(device ? { device } : {}) })
        );
        setError(chromecastErrorReason(code));
        setPhase("error");
        return;
      }
      loadingRef.current = false;
      ownMediaRef.current = true;
      if (mine !== generation.current) return;
      setPhase("playing");
      // Un sous-titre texte choisi pendant le chargement n'avait pas encore de média où s'allumer : le
      // menu le cochait et le téléviseur n'en montrait aucun (24/12/2026).
      const chosen = currentSubtitleRef.current;
      if (chosen !== subtitle) editTracks(cast, chosen === null ? [] : [subtitleTrackId(chosen)]);
      // Accepté n'est pas lu : sans image au bout du délai, une relance avec le son en AAC stéréo —
      // ce que tous les récepteurs décodent —, puis une erreur dite plutôt qu'une attente sans fin.
      watchdogRef.current = setTimeout(() => {
        watchdogRef.current = null;
        if (mine !== generation.current || closedRef.current || handedBackRef.current || pictureRef.current) return;
        if (!aacAudioRef.current && !isDirectPlay) {
          aacAudioRef.current = true;
          aacLearnRef.current = true;
          // Le sous-titre du moment, pas celui du chargement : il a pu changer entre-temps.
          void startRef.current({ ...opts, ...subtitleOptions(currentSubtitleRef.current, subtitlesRef.current), why: "ladder", trigger: `aucune image en ${CAST_NO_PICTURE_MS / 1000} s → son en AAC` });
          return;
        }
        reportPlayback("error", serverFailureFields(logContext.current, "chromecast : le téléviseur n'a pas démarré la lecture", device ? { device } : {}));
        setError("le téléviseur n'a pas démarré la lecture");
        setPhase("error");
      }, CAST_NO_PICTURE_MS);
      if (!establishedRef.current) {
        establishedRef.current = true;
        reportPlayback("cast", { ...castEstablishedFields(logContext.current, opts.resumeAt), ...(device ? { device } : {}) });
      }
    },
    [itemId, bench, locale, t, session.title, device, handBack]
  );
  useEffect(() => {
    startRef.current = start;
  }, [start]);

  // L'ouverture, puis chaque épisode suivant (le même composant, un autre `itemId`).
  const takeoverRef = useRef(takeover);
  useEffect(() => {
    const first = takeoverRef.current;
    takeoverRef.current = null;
    const resumeAt = first?.resumeAt ?? session.resumeAt ?? 0;
    const audioStreamIndex = first?.audioStreamIndex ?? session.initialAudioStreamIndex;
    // Rien de l'épisode d'avant ne vaut pour celui-ci, et `start` attend une réponse avant de le savoir.
    // La position de fin de l'épisode 1 restait celle de l'épisode 2 jusqu'à sa première image : elle
    // partait à Jellyfin dès la première seconde (de quoi le marquer vu), et servait à « Réessayer » et à
    // « Reprendre sur cet appareil » (24/12/2026). Le média que décrit encore le récepteur n'est plus le
    // nôtre non plus, et les index de pistes ne désignent rien dans un autre fichier.
    lastKnownTime.current = resumeAt;
    ownMediaRef.current = false;
    currentAudioRef.current = audioStreamIndex ?? null;
    currentSubtitleRef.current = null;
    carriedSubtitleRef.current = first?.castSubtitle?.index ?? null;
    subtitlesRef.current = [];
    void start({
      resumeAt,
      audioStreamIndex,
      why: first ? "handover" : "open",
    });
    // Une nouvelle séance par épisode, rien d'autre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  // La télécommande n'est pas un film : elle quitte le plein écran que le lecteur de la page laisse, celui de
  // la page entière depuis le 24/12/2026 (`toggleFullscreen`, PlayerControls) — il partait avec son conteneur.
  useEffect(() => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
  }, []);

  // Le récepteur, tel que le kit le décrit : position, pause, volume, état — et sa fin.
  const controllerRef = useRef<{ player: RemotePlayerState; controller: RemotePlayerController } | null>(null);
  const finishRef = useRef<() => void>(() => {});
  useEffect(() => {
    const globals = chromecastGlobals();
    if (!globals) return;
    let player: RemotePlayerState;
    let controller: RemotePlayerController;
    try {
      player = new globals.framework.RemotePlayer();
      controller = new globals.framework.RemotePlayerController(player);
    } catch {
      return;
    }
    controllerRef.current = { player, controller };
    sleepTargetRef.current = {
      // Le temps ne compte que quand notre média joue vraiment : ni pause, ni attente, ni chargement.
      get paused() {
        return !ownMediaRef.current || loadingRef.current || player.isPaused || player.playerState !== "PLAYING";
      },
      ended: false,
      // Pas de descente du son : ce volume est celui du téléviseur, pas du film. Comme sur iPhone, la
      // pause a lieu, la descente non.
      get volume() {
        return 1;
      },
      set volume(_level) {},
      // Le kit n'a qu'une bascule : jamais sur un récepteur déjà en pause, elle le relancerait.
      pause: () => {
        if (!player.isPaused) controller.playOrPause();
      },
    };
    const events = globals.framework.RemotePlayerEventType;
    const read = () => {
      // Le média d'une diffusion précédente n'est pas le nôtre : ni sa position ni son image.
      const loaded = player.isMediaLoaded && ownMediaRef.current;
      if (loaded && (player.playerState === "PLAYING" || player.playerState === "PAUSED")) {
        if (!pictureRef.current && aacLearnRef.current) {
          aacLearnRef.current = false;
          rememberCastNeedsAac(deviceOf(currentChromecastSession()));
        }
        pictureRef.current = true;
      }
      if (loaded && Number.isFinite(player.currentTime) && player.currentTime > 0 && !loadingRef.current) lastKnownTime.current = player.currentTime;
      pausedRef.current = player.isPaused;
      setRemote({
        currentTime: loaded ? player.currentTime : lastKnownTime.current,
        duration: loaded ? player.duration : 0,
        paused: player.isPaused,
        volume: player.volumeLevel,
        muted: player.isMuted,
        waiting: !loaded || player.playerState === "BUFFERING",
      });
      setDevice(deviceOf(currentChromecastSession()) ?? null);
    };
    const onConnected = () => {
      // Le téléviseur s'est éteint, ou la diffusion a été arrêtée depuis Chrome ou un autre
      // appareil : la règle d'AirPlay — le film revient sur la page, en pause.
      if (!player.isConnected && !renewingRef.current) handBack("téléviseur", true);
    };
    const onState = () => {
      read();
      if (player.playerState !== "IDLE" || loadingRef.current || !ownMediaRef.current) return;
      const outcome = idleOutcome(currentChromecastSession()?.getMediaSession()?.idleReason);
      if (outcome === "finished") finishRef.current();
      else if (outcome === "error") {
        reportPlayback("error", serverFailureFields(logContext.current, "chromecast : le récepteur a interrompu la lecture sur une erreur"));
        setError("le récepteur a interrompu la lecture sur une erreur");
        setPhase("error");
      } else if (outcome === "stopped") handBack("arrêté sur le téléviseur", true);
    };
    controller.addEventListener(events.ANY_CHANGE, read);
    controller.addEventListener(events.IS_CONNECTED_CHANGED, onConnected);
    controller.addEventListener(events.PLAYER_STATE_CHANGED, onState);
    read();
    return () => {
      controller.removeEventListener(events.ANY_CHANGE, read);
      controller.removeEventListener(events.IS_CONNECTED_CHANGED, onConnected);
      controller.removeEventListener(events.PLAYER_STATE_CHANGED, onState);
      controllerRef.current = null;
      sleepTargetRef.current = null;
    };
  }, [handBack]);

  /**
   * Fermer : le bilan, l'arrêt chez Jellyfin, et le téléviseur arrêté — comme la croix d'AirPlay. La
   * suite commune aux quatre hôtes (`closePlayerSession`, DECISIONS.md §114), sans fondu ni plein
   * écran : la page n'est ici qu'une télécommande.
   */
  const close = useCallback(
    (ended = false) => {
      closePlayerSession({
        // Une main rendue au lecteur natif porte déjà la séance : rien à fermer d'ici.
        claim: () => {
          if (closedRef.current || handedBackRef.current) return false;
          closedRef.current = true;
          generation.current++;
          return true;
        },
        leaveFullscreen: false,
        reportStop: () => reportPlayback("stop", stopFields("close", ended)),
        stopReporting: stopPlaybackNow,
        release: () => endChromecastSession(true),
        playback,
        openId: session.openId,
        itemId,
        refresh: true,
      });
    },
    [stopFields, stopPlaybackNow, session.openId, playback, itemId]
  );
  // Retour ferme la télécommande comme sa croix, téléviseur arrêté compris (`playerHistory.ts`).
  const closeByBack = useCallback(() => close(), [close]);
  usePlayerBackClose(closeByBack);

  // La fin du film : l'épisode suivant si la page est là pour l'enchaîner, sinon la fermeture.
  useEffect(() => {
    finishRef.current = () => {
      if (closedRef.current || handedBackRef.current) return;
      lastKnownTime.current = Math.max(lastKnownTime.current, remote.duration || 0);
      // « Fin de l'épisode » : rien ne suit, et le téléviseur s'arrête comme à la fin d'un film.
      const held = holdAtEnd();
      // La garde de la séance close est juste au-dessus, avant la position de fin.
      const advanced = advanceTo(held ? null : nextEpisode, {
        over: false,
        reportStop: () => reportPlayback("stop", stopFields("next", true)),
        stopReporting: stopPlaybackNow,
        playback,
      });
      if (!advanced) close(true);
    };
  }, [nextEpisode, stopFields, stopPlaybackNow, playback, close, remote.duration, holdAtEnd]);

  // Démonté sans fermeture ni retour (un autre film lancé, la page qui s'en va) : le téléviseur est
  // arrêté et le bilan écrit. Différé d'un tour : le double montage du mode strict de React ne
  // doit pas couper la diffusion qu'il vient d'ouvrir.
  // Un seul objet pour toute la vie de l'instance : chaque montage le lit et l'incrémente, et le tour
  // différé y relit le dernier compte — un remontage entre-temps annule l'arrêt.
  const lifeRef = useRef({ mounts: 0 });
  const stopFieldsRef = useRef(stopFields);
  useEffect(() => {
    stopFieldsRef.current = stopFields;
  }, [stopFields]);
  useEffect(() => {
    const life = lifeRef.current;
    const token = ++life.mounts;
    return () => {
      if (watchdogRef.current) clearTimeout(watchdogRef.current);
      setTimeout(() => {
        if (life.mounts !== token || closedRef.current || handedBackRef.current) return;
        closedRef.current = true;
        reportPlayback("stop", stopFieldsRef.current("unmount"));
        endChromecastSession(true);
      }, 0);
    };
  }, []);

  /**
   * « Réessayer ». Après un chargement refusé, la session est fermée et la liste des récepteurs
   * rouverte, dans le geste même (Chrome n'ouvre sa liste que sur un appui) : relancer sur la même
   * session échouait à chaque fois (29/11/2026). Liste fermée sans choix et plus de session : le film
   * revient sur l'appareil, en pause.
   */
  const retry = useCallback(() => {
    const opts: StartOptions = {
      resumeAt: lastKnownTime.current,
      ...(currentAudioRef.current !== null ? { audioStreamIndex: currentAudioRef.current } : {}),
      // Le sous-titre aussi : oublié, « Réessayer » relançait sans lui et le menu retombait à « Aucun ».
      ...subtitleOptions(currentSubtitleRef.current, subtitlesRef.current),
      why: "retry",
    };
    if (!freshSessionRef.current) {
      void start(opts);
      return;
    }
    renewingRef.current = true;
    void requestChromecastSession().then((answer) => {
      renewingRef.current = false;
      if (closedRef.current || handedBackRef.current) return;
      if (answer.ok) {
        freshSessionRef.current = false;
        if (answer.device) setDevice(answer.device);
        void start(opts);
      } else if (answer.code !== "cancel") {
        handBack(`session Cast à rouvrir — ${chromecastErrorReason(answer.code)}`, true);
      } else if (!currentChromecastSession()) {
        handBack(chromecastErrorReason("cancel"), true);
      }
    });
  }, [start, handBack]);

  const resumeHere = useCallback(() => {
    // Le téléviseur s'arrête : le film reprend ici, là où il en était, et continue.
    const wasClosed = closedRef.current || handedBackRef.current;
    handBack("retour demandé sur l'appareil", false);
    if (!wasClosed) endChromecastSession(true);
  }, [handBack]);

  const togglePlay = () => controllerRef.current?.controller.playOrPause();
  const seekTo = (seconds: number) => {
    const c = controllerRef.current;
    if (!c) return;
    c.player.currentTime = seconds;
    c.controller.seek();
    lastKnownTime.current = seconds;
    // Montrée sans attendre le récepteur, sinon la barre revient un instant à l'ancienne position.
    setRemote((r) => ({ ...r, currentTime: seconds }));
  };
  const setVolume = (level: number) => {
    const c = controllerRef.current;
    if (!c) return;
    c.player.volumeLevel = level;
    c.controller.setVolumeLevel();
  };
  const toggleMute = () => controllerRef.current?.controller.muteOrUnmute();

  const changeAudio = (id: number) => {
    if (id === currentAudioRef.current) return;
    tallyRef.current.audioSwitched();
    // Un choix à la main compte pour la langue retenue par série (§110), comme dans les deux lecteurs.
    if (!bench) noteSeriesLanguage(itemId, toJellyfinLanguage(audioLanguagesRef.current.get(id) ?? null));
    void start({
      resumeAt: lastKnownTime.current,
      audioStreamIndex: id,
      ...subtitleOptions(currentSubtitleRef.current, subtitlesRef.current),
      why: "audio",
    });
  };

  const changeSubtitle = (id: number | null) => {
    if (id === currentSubtitleRef.current) return;
    subtitleSwitchesRef.current += 1;
    const wasBurned = burnedOf(currentSubtitleRef.current, subtitlesRef.current) !== null;
    const target = id === null ? null : subtitlesRef.current.find((s) => s.index === id) ?? null;
    const needsStream = wasBurned || (target !== null && !isSideLoadable(target));
    if (!needsStream) {
      // Du texte vers du texte (ou rien) : allumé sur le récepteur, sans relancer le flux.
      currentSubtitleRef.current = id;
      setCurrentSubtitle(id);
      editTracks(currentChromecastSession(), id === null ? [] : [subtitleTrackId(id)]);
      return;
    }
    void start({
      resumeAt: lastKnownTime.current,
      ...(currentAudioRef.current !== null ? { audioStreamIndex: currentAudioRef.current } : {}),
      ...(target && !isSideLoadable(target) ? { burnedSubtitle: target.index } : { textSubtitle: id }),
      why: "audio",
    });
  };

  if (mode === "mini") {
    return (
      <div className="player-liquid fixed bottom-4 right-4 z-[60] flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full p-1 player-pill" data-chromecast="mini">
        <span className="flex min-w-0 items-center gap-2 pl-3 text-sm text-white">
          <Cast size={16} className="shrink-0" />
          <span className="truncate">{title}</span>
        </span>
        <button type="button" onClick={togglePlay} aria-label={remote.paused ? t("player.play") : t("player.pause")} className="player-pill-btn">
          {remote.paused ? <Play size={20} /> : <Pause size={20} />}
        </button>
        <button type="button" onClick={() => playback.expand()} aria-label={t("player.chromecast.expand")} className="player-pill-btn">
          <PictureInPicture2 size={20} />
        </button>
      </div>
    );
  }

  const seekable = phase === "playing" && remote.duration > 0;
  const busy = phase === "negotiating" || phase === "loading" || (phase === "playing" && remote.waiting);
  return (
    <div className="player-liquid fixed inset-0 z-[60] flex flex-col bg-black text-white" data-chromecast="full" role="dialog" aria-label={title}>
      <div className="flex items-center justify-between gap-3 p-4" style={{ paddingTop: "max(1rem, calc(env(safe-area-inset-top) + 1rem))" }}>
        <button type="button" onClick={() => close()} aria-label={t("common.close")} className="player-pill player-pill-btn player-pill-solo">
          <X size={24} />
        </button>
        <button type="button" onClick={() => playback.minimize()} aria-label={t("player.minimize")} className="player-pill player-pill-btn player-pill-solo">
          <PictureInPicture2 size={22} />
        </button>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
        <Cast size={40} className="text-subtle" aria-hidden />
        <div className="flex max-w-xl flex-col gap-2">
          <h2 className="text-balance text-xl font-semibold sm:text-2xl">{title}</h2>
          {/* « Bêta » tant qu'aucune diffusion n'a été vue réussir au journal (DECISIONS §64) : ouvert à
              tous sans essai sur un vrai récepteur, un échec doit se lire comme un essai. */}
          <span className="mx-auto rounded-full border border-white/20 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
            {t("player.chromecast.beta")}
          </span>
          <p className="text-sm text-muted" data-chromecast-status>
            {phase === "error"
              ? t("player.chromecast.failed")
              : phase === "playing"
                ? t("player.chromecast.playingOn", { device: device ?? t("player.chromecast.tv") })
                : t("player.chromecast.loading")}
          </p>
        </div>

        {phase === "error" ? (
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="player-capsule"
              onClick={retry}
            >
              {t("player.chromecast.retry")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={togglePlay}
            disabled={phase !== "playing"}
            aria-label={remote.paused ? t("player.play") : t("player.pause")}
            className="player-pill player-center-btn rounded-full disabled:opacity-50"
            data-size="main"
          >
            {busy ? <Loader2 size={32} className="animate-spin" /> : remote.paused ? <Play size={32} /> : <Pause size={32} />}
          </button>
        )}
      </div>

      <div className="flex flex-col gap-3 p-4" style={{ paddingBottom: "max(1rem, calc(env(safe-area-inset-bottom) + 1rem))" }}>
        {/* Remontée quand elle se désactive : un glissement interrompu par une relance ne doit rien laisser. */}
        <CastSeekBar key={seekable ? "active" : "inactive"} label={t("player.chromecast.position")} position={remote.currentTime} duration={remote.duration} disabled={!seekable} onSeek={seekTo} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {/* Les options prennent le fond sombre et le texte blanc de `globals.css` (`select option`) :
                un `text-black` posé ici les rendait illisibles, noir sur sombre (27/10/2026). */}
            {audioTracks.length > 1 && (
              <label className="player-pill flex items-center gap-2 px-3 py-1 text-sm">
                <span className="text-subtle">{t("player.audio")}</span>
                <select
                  className="max-w-[12rem] bg-transparent text-white"
                  value={currentAudio ?? ""}
                  onChange={(e) => changeAudio(Number(e.target.value))}
                  disabled={phase === "negotiating"}
                >
                  {audioTracks.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {subtitles.length > 0 && (
              <label className="player-pill flex items-center gap-2 px-3 py-1 text-sm">
                <span className="text-subtle">{t("player.subtitles")}</span>
                <select
                  className="max-w-[12rem] bg-transparent text-white"
                  value={currentSubtitle ?? ""}
                  onChange={(e) => changeSubtitle(e.target.value === "" ? null : Number(e.target.value))}
                  disabled={phase === "negotiating"}
                >
                  <option value="">
                    {t("player.none")}
                  </option>
                  {subtitles.map((s) => (
                    <option key={s.index} value={s.index}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="player-pill flex items-center gap-1 p-1">
              <button type="button" onClick={toggleMute} aria-label={t("player.mute")} className="player-pill-btn">
                {remote.muted || remote.volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
              </button>
              <input
                type="range"
                aria-label={t("player.volume")}
                className="h-5 w-24 accent-white"
                min={0}
                max={1}
                step={0.05}
                value={remote.muted ? 0 : remote.volume}
                onChange={(e) => setVolume(Number(e.target.value))}
              />
            </div>
          </div>
          <button type="button" onClick={resumeHere} className="player-pill flex items-center gap-2 px-4 py-2 text-sm">
            <Smartphone size={18} />
            {t("player.chromecast.resumeHere")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Le délai qui réunit en un seul saut les crans d'une flèche du clavier tenue. */
const SEEK_COMMIT_MS = 200;

/**
 * La barre de position : le curseur suit le doigt, le téléviseur ne reçoit qu'un saut, au relâchement.
 *
 * `onChange` de React part à chaque cran d'un `range` : un seul glissement envoyait des dizaines de
 * sauts au récepteur, et le curseur, piloté par sa position, revenait en arrière sous le doigt
 * (24/12/2026). L'événement `change` du navigateur, lui, ne part qu'une fois la valeur posée — doigt ou
 * souris relâchés, cran de clavier, lecteur d'écran : tous les gestes, sans les énumérer.
 */
function CastSeekBar({
  label,
  position,
  duration,
  disabled,
  onSeek,
}: {
  label: string;
  position: number;
  duration: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}) {
  const [dragged, setDragged] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onSeekRef = useRef(onSeek);
  useEffect(() => {
    onSeekRef.current = onSeek;
  }, [onSeek]);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** La valeur a bougé depuis le dernier saut : un appui qui ne déplace rien n'en est pas un. */
    let moved = false;
    const onMove = () => {
      moved = true;
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const onCommit = () => {
      if (!moved) return;
      moved = false;
      const target = Number(input.value);
      timer = setTimeout(() => {
        timer = null;
        onSeekRef.current(target);
        setDragged(null);
      }, SEEK_COMMIT_MS);
    };
    input.addEventListener("input", onMove);
    input.addEventListener("change", onCommit);
    return () => {
      input.removeEventListener("input", onMove);
      input.removeEventListener("change", onCommit);
      if (timer) clearTimeout(timer);
    };
  }, []);
  const max = Math.max(duration, 1);
  const shown = dragged ?? position;
  return (
    <div className="flex items-center gap-3 text-xs tabular-nums text-muted">
      <span className="w-14 shrink-0 text-left">{formatTime(shown)}</span>
      <input
        ref={inputRef}
        type="range"
        aria-label={label}
        className="h-5 min-w-0 flex-1 accent-white"
        min={0}
        max={max}
        step={1}
        value={Math.min(shown, max)}
        disabled={disabled}
        onChange={(e) => setDragged(Number(e.target.value))}
        // Un geste que le navigateur reprend (défilement) n'est pas un choix : la vraie position revient.
        onPointerCancel={() => setDragged(null)}
      />
      <span className="w-14 shrink-0 text-right">{formatTime(duration)}</span>
    </div>
  );
}

/** Le nom du récepteur, tel qu'il se présente. */
function deviceOf(session: CastSession | null): string | null {
  try {
    return session?.getCastDevice()?.friendlyName?.trim() || null;
  } catch {
    return null;
  }
}

/** Le sous-titre en cours, s'il est en images (donc incrusté par le serveur) — sinon `null`. */
function burnedOf(current: number | null, subtitles: ChromecastSubtitleFacts[]): number | null {
  if (current === null) return null;
  const track = subtitles.find((s) => s.index === current);
  return track && !isSideLoadable(track) ? current : null;
}

/** Le sous-titre en cours, dans les termes d'une relance : incrusté s'il est en images, allumé sinon. */
function subtitleOptions(current: number | null, subtitles: ChromecastSubtitleFacts[]): Pick<StartOptions, "burnedSubtitle" | "textSubtitle"> {
  const burned = burnedOf(current, subtitles);
  return burned !== null ? { burnedSubtitle: burned } : { textSubtitle: current };
}

/** Allume une piste texte sur le récepteur, sans relancer le flux. Un refus ne casse rien. */
function editTracks(session: CastSession | null, activeTrackIds: number[]): void {
  const globals = chromecastGlobals();
  const media = session?.getMediaSession();
  if (!globals || !media) return;
  try {
    media.editTracksInfo(new globals.chromeCast.media.EditTracksInfoRequest(activeTrackIds), () => {}, () => {});
  } catch {
    // Le récepteur garde sa piste.
  }
}
