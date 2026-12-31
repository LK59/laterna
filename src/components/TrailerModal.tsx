"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { SubtitleLayer } from "@/components/player/SubtitleLayer";
import { useLocale, useT } from "@/components/TranslationProvider";
import { liquidButtonRef } from "@/lib/liquidGlass/liquid";
import { restoreRememberedVolume } from "@/lib/rememberedVolume";
import { subtitleStyleStore, type ChromeEdges } from "@/lib/subtitleStyle";
import { languageName } from "@/lib/trackLabel";
import { requestTrailer, type ReadyTrailer } from "@/lib/trailers/ready";
import { useTrailerSettings } from "@/lib/trailers/useTrailerSettings";
import { trailerSubtitlesWanted, useTrailerLine, useTrailerSubtitles, useTrailerSubtitlesWanted } from "@/lib/trailers/useTrailerSubtitles";
import { useDelayedClose } from "@/lib/useDelayedClose";
import { usePlayerFocus } from "@/lib/usePlayerFocus";

// À part : les fiches s'ouvrent bien plus souvent que leur bande-annonce.
const PlayerControls = dynamic(() => import("@/components/PlayerControls").then((m) => m.PlayerControls), { ssr: false });

/** Au-delà, le lecteur de YouTube démarre plus vite que notre copie n'arrive. */
const PATIENCE_MS = 12_000;
/** Sans repli permis, on attend ce que le serveur s'accorde lui-même, ou presque. */
const PATIENCE_ALONE_MS = 60_000;

/** Le cadre, à la taille du popup ; sur un petit écran, tout l'écran — les commandes du film n'y tiendraient pas. */
const FRAME =
  "relative aspect-video w-[min(64rem,100%,calc((100dvh_-_4rem)*16/9))] overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/10 " +
  "max-sm:absolute max-sm:inset-0 max-sm:aspect-auto max-sm:w-full max-sm:rounded-none max-sm:bg-black/70 max-sm:ring-0 " +
  "[@media(max-height:30rem)]:absolute [@media(max-height:30rem)]:inset-0 [@media(max-height:30rem)]:aspect-auto [@media(max-height:30rem)]:w-full [@media(max-height:30rem)]:rounded-none";

/** La seule piste du menu. */
const SUBTITLES = 1;

type Screen = "waiting" | "playing" | "youtube" | "failed";

/**
 * La bande-annonce, en popup par-dessus la fiche (DECISIONS.md §218).
 *
 * Notre copie, sous les commandes du lecteur de films (`PlayerControls`) — les mêmes boutons, les mêmes
 * gestes, le même son retenu. Quand elle ne se lit pas (yt-dlp dépassé, titre sans fichier, option
 * coupée), le lecteur de YouTube dans la fenêtre d'origine, ou un message si le repli est coupé.
 */
export function TrailerModal({ itemId, youtubeKey, title, onClose }: {
  /** Le titre chez Jellyfin ; absent (pas encore dans la bibliothèque), le lecteur de YouTube. */
  itemId?: string;
  youtubeKey: string;
  title: string;
  onClose: () => void;
}) {
  const t = useT();
  const { closing, requestClose } = useDelayedClose(onClose, 210);
  const settings = useTrailerSettings();
  const own = !!itemId && settings?.enabled !== false;
  const fallback = settings?.fallback !== false;
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [trailer, setTrailer] = useState<ReadyTrailer | null>(null);
  const [failed, setFailed] = useState<false | "youtube" | "failed">(false);
  const [shown, setShown] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const screen: Screen = !own ? "youtube" : failed ? (fallback ? failed : "failed") : shown ? "playing" : "waiting";
  usePlayerFocus(frameRef, screen === "playing");
  const { locale } = useLocale();
  const subtitled = useTrailerSubtitlesWanted();
  // Demandés même coupés : leur bouton n'existe que s'il y en a.
  const subtitles = useTrailerSubtitles(trailer && settings?.subtitles && itemId ? itemId : null);
  const line = useTrailerLine(videoRef, subtitled ? subtitles : null);
  const subtitleStyle = useSyncExternalStore(subtitleStyleStore.subscribe, subtitleStyleStore.snapshot, subtitleStyleStore.serverSnapshot);
  const [chromeEdges, setChromeEdges] = useState<ChromeEdges | null>(null);
  const subtitleTracks = useMemo(
    () => (subtitles?.language ? [{ id: SUBTITLES, label: languageName(subtitles.language, locale) ?? subtitles.language }] : []),
    [subtitles, locale],
  );

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    restoreRememberedVolume(video);
    // Dans l'appui même qui ouvre la fenêtre : Safari retient que cet élément a été demandé, et le
    // laisse partir avec le son quelques secondes plus tard, une fois la copie arrivée.
    video.load();
  }, []);

  const asking = own && !trailer && !failed && settings !== undefined;
  useEffect(() => {
    if (!asking || !itemId) return;
    const leaving = new AbortController();
    const patience = setTimeout(() => setFailed("youtube"), fallback ? PATIENCE_MS : PATIENCE_ALONE_MS);
    void requestTrailer(itemId, leaving.signal).then((ready) => {
      if (leaving.signal.aborted) return;
      clearTimeout(patience);
      if (ready.state === "ready") setTrailer(ready);
      else setFailed(ready.gone ? "failed" : "youtube");
    });
    return () => {
      clearTimeout(patience);
      leaving.abort();
    };
  }, [asking, itemId, fallback]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !trailer) return;
    void video.play().catch((error: unknown) => {
      // Le son refusé sans geste : muette plutôt qu'arrêtée, le bouton du son est sous la main.
      if ((error as DOMException)?.name !== "NotAllowedError") return;
      video.muted = true;
      void video.play().catch(() => setShown(true));
    });
  }, [trailer]);

  // Le bouton plein écran des commandes agrandit la page : le cadre la remplit alors, et la rend en sortant.
  useEffect(() => {
    let mine = false;
    const changed = () => {
      mine = !!document.fullscreenElement;
      setExpanded(mine);
    };
    document.addEventListener("fullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      if (mine && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestClose]);

  const noop = useCallback(() => {}, []);
  if (typeof document === "undefined") return null;
  const label = `${title}${title.includes(" — ") ? "" : ` — ${t("cinema.trailer")}`}`;
  const classic = screen === "youtube" || screen === "failed";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className={`fixed inset-0 z-70 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs ${closing ? "animate-fade-out" : "animate-fade-in"}`}
      onClick={requestClose}
    >
      {classic ? (
        <div className={`relative w-full max-w-4xl ${closing ? "animate-fade-out-scale" : "animate-fade-in-scale"}`} onClick={(e) => e.stopPropagation()}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <p className="truncate text-sm font-medium text-white">{title}</p>
            <button
              ref={liquidButtonRef}
              data-liquid
              onClick={requestClose}
              aria-label={t("common.close")}
              className="nav-glass flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white"
            >
              <X size={18} />
            </button>
          </div>
          <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/10">
            {screen === "youtube" ? (
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeKey)}?autoplay=1&rel=0`}
                title={title}
                allow="autoplay; encrypted-media; picture-in-picture"
                allowFullScreen
                className="absolute inset-0 h-full w-full border-0"
              />
            ) : (
              <p role="status" className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted">{t("cinema.trailerUnavailable")}</p>
            )}
          </div>
        </div>
      ) : (
        <div
          ref={frameRef}
          data-trailer-frame={screen}
          className={`${expanded ? "absolute inset-0 bg-black" : FRAME} ${closing ? "animate-fade-out-scale" : "animate-fade-in-scale"}`}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Le temps d'arriver, le grand visuel du titre, assombri : jamais un cadre noir vide. */}
          {!shown && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/jellyfin/image?itemId=${itemId}&kind=backdrop`}
              alt=""
              className="absolute inset-0 h-full w-full object-cover opacity-35"
              onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
            />
          )}
          <video
            ref={videoRef}
            playsInline
            src={trailer ? `${trailer.src}#t=${trailer.start}` : undefined}
            // Sur téléphone, la fiche reste derrière : les bandes noires du fichier y feraient deux traits.
            style={trailer?.bars ? { clipPath: `inset(${trailer.bars * 100}% 0)` } : undefined}
            className={`h-full w-full object-contain max-sm:absolute max-sm:top-1/2 max-sm:h-auto max-sm:-translate-y-1/2 ${shown ? "" : "opacity-0"}`}
            onPlaying={() => setShown(true)}
            onEnded={requestClose}
            onError={() => { if (trailer) setFailed("youtube"); }}
          />
          {!shown && (
            <>
              <span role="status" aria-label={t("common.loading")} className="absolute inset-0 m-auto h-9 w-9 animate-spin rounded-full border-2 border-white/20 border-t-white" />
              <button type="button" onClick={requestClose} aria-label={t("common.close")} data-liquid ref={liquidButtonRef}
                className="player-pill player-pill-btn player-pill-solo absolute left-4 top-[max(1rem,calc(env(safe-area-inset-top)_+_1rem))] sm:left-6 lg:left-8">
                <X size={24} />
              </button>
            </>
          )}
          {shown && <SubtitleLayer primary={line} style={subtitleStyle} chromeEdges={chromeEdges} />}
          {shown && itemId && (
            <div className="absolute inset-0 z-10">
              <PlayerControls
                trailer
                videoRef={videoRef}
                containerRef={frameRef}
                itemId={itemId}
                title={label}
                onClose={requestClose}
                onMinimize={noop}
                onTogglePlaybackInfo={noop}
                audioTracks={[]}
                currentAudioId={null}
                onChangeAudio={noop}
                subtitleTracks={subtitleTracks}
                currentSubtitleId={subtitled && subtitles ? SUBTITLES : null}
                onChangeSubtitle={(id) => trailerSubtitlesWanted.set(id !== null)}
                onChromeEdges={setChromeEdges}
                hidden={closing}
                loading={false}
                introSkip={null}
                creditsStart={null}
                nextEpisode={null}
                onAdvance={noop}
                askable={false}
                xrayable={false}
              />
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
