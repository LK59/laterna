"use client";

import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import type { TrailerSubtitles } from "@/lib/trailers/ready";

/** Sous-titrer les bandes-annonces, retenu sur l'appareil : oui tant qu'on ne les a pas coupés. */
const WANTED_KEY = "cine:trailer-subtitles";
const listeners = new Set<() => void>();
let wanted: boolean | undefined;

export const trailerSubtitlesWanted = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot(): boolean {
    if (wanted === undefined) {
      try {
        wanted = localStorage.getItem(WANTED_KEY) !== "off";
      } catch {
        wanted = true;
      }
    }
    return wanted;
  },
  set(on: boolean): void {
    wanted = on;
    try {
      localStorage.setItem(WANTED_KEY, on ? "on" : "off");
    } catch {
      /* Vaut pour cette séance. */
    }
    for (const listener of listeners) listener();
  },
};
export const useTrailerSubtitlesWanted = () => useSyncExternalStore(trailerSubtitlesWanted.subscribe, trailerSubtitlesWanted.snapshot, () => true);

/** La bannière les demande avant de les montrer : la même réponse sert aux deux, une minute. */
const recent = new Map<string, Promise<TrailerSubtitles | null>>();
const KEEP_MS = 60_000;

export function loadTrailerSubtitles(itemId: string): Promise<TrailerSubtitles | null> {
  const known = recent.get(itemId);
  if (known) return known;
  const asked = fetch(`/api/cinema/trailer/${itemId}/subtitles`)
    .then(async (res) => {
      const body = res.ok ? ((await res.json()) as TrailerSubtitles) : null;
      return body?.cues.length ? body : null;
    })
    .catch(() => null)
    .finally(() => setTimeout(() => recent.delete(itemId), KEEP_MS));
  recent.set(itemId, asked);
  return asked;
}

/** Les sous-titres d'une bande-annonce ; `null` tant qu'ils n'y sont pas, s'il n'y en a pas, ou sans `itemId`. */
export function useTrailerSubtitles(itemId: string | null): TrailerSubtitles | null {
  const [loaded, setLoaded] = useState<{ itemId: string; subtitles: TrailerSubtitles | null } | null>(null);
  useEffect(() => {
    if (!itemId) return;
    let left = false;
    void loadTrailerSubtitles(itemId).then((subtitles) => {
      if (!left) setLoaded({ itemId, subtitles });
    });
    return () => {
      left = true;
    };
  }, [itemId]);
  return loaded && loaded.itemId === itemId ? loaded.subtitles : null;
}

/** Une piste ne se retire pas d'une vidéo : la même sert à chaque fois. */
const trackOf = new WeakMap<HTMLVideoElement, TextTrack>();

/**
 * La réplique à montrer en ce moment. Une piste cachée du navigateur tient l'heure (`timeupdate` ne passe que
 * quatre fois par seconde), et le texte se dessine comme celui des films.
 */
export function useTrailerLine(videoRef: RefObject<HTMLVideoElement | null>, subtitles: TrailerSubtitles | null): string | null {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !subtitles || typeof VTTCue === "undefined") return;
    const track = trackOf.get(video) ?? video.addTextTrack("metadata");
    trackOf.set(video, track);
    track.mode = "hidden";
    const cues = subtitles.cues.map(({ start, end, text }) => new VTTCue(start, end, text));
    const show = () => setLine(Array.from(track.activeCues ?? []).map((cue) => (cue as VTTCue).text).join("\n") || null);
    track.addEventListener("cuechange", show);
    for (const cue of cues) track.addCue(cue);
    return () => {
      track.removeEventListener("cuechange", show);
      for (const cue of cues) track.removeCue(cue);
      setLine(null);
    };
  }, [videoRef, subtitles]);
  return line;
}
