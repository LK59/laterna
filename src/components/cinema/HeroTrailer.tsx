"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { SubtitleLayer } from "@/components/player/SubtitleLayer";
import { useT } from "@/components/TranslationProvider";
import { restoreRememberedVolume } from "@/lib/rememberedVolume";
import { subtitleStyleStore } from "@/lib/subtitleStyle";
import { requestTrailer, type ReadyTrailer } from "@/lib/trailers/ready";
import { loadTrailerSubtitles, useTrailerLine, useTrailerSubtitles } from "@/lib/trailers/useTrailerSubtitles";
import { usePageVisible } from "@/lib/usePageVisible";

/** Le titre de la bannière dont la bande-annonce doit se jouer ; `key` est la clé de la bannière (`f12`, `s3`). */
export interface HeroTrailerTarget {
  key: string;
  itemId: string;
  /** Au plus tôt, après ce délai : le visuel a le temps d'être vu, et une affiche traversée ne lance rien. */
  delayMs: number;
  /** Les demander avec elle, pour qu'ils soient là quand les rangées descendent. */
  subtitles: boolean;
}

/** Une affiche qu'on traverse ne demande rien au serveur. */
const PREPARE_MS = 300;
/** Le visuel du titre suivant est à l'écran (150 ms d'attente, puis son fondu) : le plan peut partir. */
const LEAVE_MS = 420;

/**
 * Où poser le plan : toute la largeur, jamais agrandi, son bord haut sur celui de l'écran.
 *
 * `picture` est la hauteur de l'image sans ses bandes noires — gravées dans un fichier 16:9 ou absentes
 * d'un fichier 2.39, le résultat est le même à l'écran. Un plan 16:9 remonte un peu (`lift`) : son sujet
 * est au milieu, là où les rangées commencent. Le fondu du bas finit avec l'image, ou à la hauteur de
 * celui du visuel (`BACKDROP_MASK`), plus dense que lui : le visuel porte son sujet en haut, un plan non.
 *
 * `wide` (les rangées descendues, `useWideBanner`) : l'image entière, nette jusque près de son bord. Plus
 * haute que l'écran, elle s'y centre.
 */
function placement(aspect: number, bars: number, wide: boolean) {
  const file = `max(100cqw / ${aspect.toFixed(4)}, 1px)`;
  const picture = `(${file} * ${(1 - 2 * bars).toFixed(4)})`;
  const lift = wide ? `max(0px, ${picture} * 0.5 - 50cqh)` : `max(0px, min(${picture} * 0.1, ${picture} * 0.5 - 40cqh))`;
  const end = `min(${wide ? 100 : 72}cqh, ${picture} - ${lift})`;
  return {
    mask: { "--trailer-clear": `calc(${end} * ${wide ? 0.8 : 0.5})`, "--trailer-end": `calc(${end})` } as CSSProperties,
    video: { width: "100cqw", height: file, transform: `translateY(calc(-1 * (${file} * ${bars.toFixed(4)} + ${lift})))` },
  };
}

/**
 * La bande-annonce dans la bannière de l'accueil (DECISIONS.md §218) — à la place exacte du visuel, sous les
 * mêmes voiles.
 *
 * **Elle ne se montre qu'en mouvement**, d'une coupe franche : un fondu laissait voir l'affiche à travers
 * le film. Et elle recouvre tout le fond, flou compris, pour que rien du visuel ne reste derrière.
 * Partie (un autre titre, une fiche), elle se fige le temps que le visuel suivant soit là : sans quoi
 * l'ancien reparaissait un instant entre les deux.
 */
export function HeroTrailer({ target, muted, wide, videoRef, onSilenced, onShown, onEnded }: {
  target: HeroTrailerTarget | null;
  muted: boolean;
  /** Les rangées sont descendues : le plan prend la place qu'elles laissent. */
  wide: boolean;
  /** La vidéo à l'écran : `useWideBanner` en lit la hauteur. */
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Le navigateur a refusé le son : le plan joue muet. */
  onSilenced: () => void;
  /** Le titre dont le plan est à l'écran ; `null` quand il n'y en a plus. */
  onShown: (key: string | null) => void;
  onEnded: (key: string) => void;
}) {
  const [current, setCurrent] = useState(target);
  const [leaving, setLeaving] = useState<HeroTrailerTarget | null>(null);
  const [shownKey, setShownKey] = useState<string | null>(null);
  if (target?.key !== current?.key) {
    setCurrent(target);
    // Le même titre revenu avant la fin de sa sortie reprend, au lieu d'exister deux fois.
    setLeaving(current && shownKey === current.key ? current : leaving?.key === target?.key ? null : leaving);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => {
      setLeaving(null);
      // Son plan n'existe plus : revenu d'une fiche, le titre passait pour en train de jouer avant l'heure.
      setShownKey((shown) => (shown === leaving.key ? null : shown));
    }, LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const active = current?.key ?? null;
  const playing = active !== null && shownKey === active;
  useEffect(() => {
    if (!playing) return;
    onShown(active);
    return () => onShown(null);
  }, [playing, active, onShown]);

  return [leaving, current].map(
    (title) =>
      title && (
        <TrailerClip
          key={title.key}
          title={title}
          leaving={title === leaving}
          muted={muted}
          wide={wide}
          videoRef={videoRef}
          onSilenced={onSilenced}
          onStart={() => setShownKey(title.key)}
          onStop={() => {
            setShownKey(null);
            onEnded(title.key);
          }}
        />
      ),
  );
}

function TrailerClip({ title, leaving, muted, wide, videoRef, onSilenced, onStart, onStop }: {
  title: HeroTrailerTarget;
  leaving: boolean;
  muted: boolean;
  wide: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  onSilenced: () => void;
  onStart: () => void;
  onStop: () => void;
}) {
  const { itemId, delayMs, subtitles } = title;
  const video = useRef<HTMLVideoElement>(null);
  const ambient = useRef<HTMLCanvasElement>(null);
  const [trailer, setTrailer] = useState<ReadyTrailer | null>(null);
  const [due, setDue] = useState(false);
  const [shown, setShown] = useState(false);
  const [aspect, setAspect] = useState(16 / 9);
  const pageVisible = usePageVisible();

  useEffect(() => {
    const abandoned = new AbortController();
    const prepare = setTimeout(() => {
      void requestTrailer(itemId, abandoned.signal).then((ready) => {
        if (abandoned.signal.aborted || ready.state !== "ready") return;
        setTrailer(ready);
        if (subtitles) void loadTrailerSubtitles(itemId);
      });
    }, PREPARE_MS);
    // Rien ne se joue derrière un écran d'accueil ou une annonce, qui couvrent la page sans changer d'adresse.
    const begin = () => {
      if (document.querySelector('[aria-modal="true"]')) show = setTimeout(begin, 500);
      else setDue(true);
    };
    let show = setTimeout(begin, delayMs);
    return () => {
      clearTimeout(prepare);
      clearTimeout(show);
      abandoned.abort();
    };
  }, [itemId, delayMs, subtitles]);

  // Lue tant qu'elle est à l'écran, en pause quand la page est cachée ou qu'elle s'en va.
  const run = trailer !== null && due && !leaving && pageVisible;
  useEffect(() => {
    const v = video.current;
    if (!v || !run) return;
    if (!shown) restoreRememberedVolume(v);
    v.muted = muted;
    void v.play().catch((error: unknown) => {
      // Le son refusé sans geste : le plan se joue muet plutôt que pas du tout.
      if (v.muted || (error as DOMException)?.name !== "NotAllowedError") return;
      v.muted = true;
      onSilenced();
      void v.play().catch(() => {});
    });
    return () => v.pause();
    // `muted` et `shown` ont leur propre effet : les relire ici relancerait la lecture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);
  useEffect(() => {
    if (video.current) video.current.muted = muted;
  }, [muted]);

  useEffect(() => {
    const v = video.current;
    if (!shown || leaving) return;
    videoRef.current = v;
    return () => {
      if (videoRef.current === v) videoRef.current = null;
    };
  }, [shown, leaving, videoRef]);

  // Le fond flou, tiré du plan lui-même : une vignette redessinée quatre fois par seconde, étirée et
  // floutée par la page. Un second `<video>` aurait doublé le décodage.
  useEffect(() => {
    if (!shown || leaving) return;
    const draw = () => {
      const context = ambient.current?.getContext("2d");
      if (context && video.current && video.current.readyState >= 2) context.drawImage(video.current, 0, 0, 32, 18);
    };
    draw();
    const timer = setInterval(draw, 250);
    return () => clearInterval(timer);
  }, [shown, leaving]);

  if (!trailer) return null;
  const place = placement(aspect, trailer.bars, wide);
  return (
    <div
      data-hero-trailer={shown ? (leaving ? "leaving" : "shown") : "loading"}
      className={`absolute inset-0 bg-ink ${shown ? "" : "opacity-0"} ${leaving ? "animate-hero-trailer-out" : ""}`}
      style={{ containerType: "size" }}
    >
      <canvas ref={ambient} width={32} height={18} aria-hidden className="absolute inset-0 h-full w-full scale-110 blur-2xl" />
      <div className="absolute inset-0 bg-ink/55" />
      <div data-trailer-picture className="absolute inset-0 overflow-hidden" style={place.mask}>
        <video
          ref={video}
          src={`${trailer.src}#t=${trailer.start}`}
          preload="auto"
          muted
          playsInline
          disablePictureInPicture
          aria-hidden
          tabIndex={-1}
          data-bars={trailer.bars}
          className="absolute left-0 top-0 max-w-none"
          style={place.video}
          onLoadedMetadata={(e) => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth > 0 && videoHeight > 0) setAspect(videoWidth / videoHeight);
          }}
          onPlaying={() => {
            if (shown || leaving) return;
            setShown(true);
            onStart();
          }}
          onEnded={onStop}
          onError={() => {
            if (shown) onStop();
            setTrailer(null);
          }}
        />
      </div>
    </div>
  );
}

const BUTTON =
  "nav-glass pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full text-white transition-transform hover:scale-[1.06] active:scale-[0.95] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

/** Le son, en bas à droite de la bannière : le reste est dans le popup de la fiche. */
export function HeroTrailerControls({ muted, onMute }: { muted: boolean; onMute: () => void }) {
  const t = useT();
  return (
    <div className="pointer-events-none absolute bottom-10 right-8 z-10 flex animate-fade-in items-center gap-2 sm:right-12">
      <button type="button" data-trailer-sound className={BUTTON} aria-label={t("player.mute")} aria-pressed={muted} onClick={onMute}>
        {muted ? <VolumeX size={18} aria-hidden /> : <Volume2 size={18} aria-hidden />}
      </button>
    </div>
  );
}

/** À droite du titre, contre le bouton du son : lui et sa marge font 5,5 rem. */
const BESIDE_TITLE = { left: "45%", right: "6.5rem" };

/**
 * Les sous-titres du plan, une fois les rangées descendues : avant, il n'y a pas la place. Dessinés comme ceux
 * des films, calés à droite contre le bouton du son, à sa hauteur : centrés entre lui et le titre, ils flottaient. Une
 * ligne trop longue se coupe.
 */
export function HeroTrailerSubtitles({ itemId, videoRef }: { itemId: string; videoRef: RefObject<HTMLVideoElement | null> }) {
  const line = useTrailerLine(videoRef, useTrailerSubtitles(itemId));
  const style = useSyncExternalStore(subtitleStyleStore.subscribe, subtitleStyleStore.snapshot, subtitleStyleStore.serverSnapshot);
  return (
    <div data-trailer-subtitles="" className="pointer-events-none absolute inset-x-0 -bottom-[2dvh] h-dvh">
      <SubtitleLayer primary={line} style={style} chromeEdges={null} aside={BESIDE_TITLE} />
    </div>
  );
}
