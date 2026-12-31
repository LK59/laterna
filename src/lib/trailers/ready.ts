import type { TrailerFacts } from "@/lib/trailers/analyse";
import type { TrailerCue } from "@/lib/trailers/files";

export type ReadyTrailer = { state: "ready"; src: string } & TrailerFacts;
/** `gone` : la vidéo n'existe plus chez YouTube, dont le lecteur ne ferait pas mieux. */
export type TrailerReady = ReadyTrailer | { state: "unavailable"; gone: boolean };

/** Les sous-titres d'une bande-annonce, dans la langue de sous-titres du compte ; vide : il n'y en a pas. */
export interface TrailerSubtitles {
  language: string | null;
  cues: TrailerCue[];
}

const UNAVAILABLE: TrailerReady = { state: "unavailable", gone: false };

/** Demande la bande-annonce d'un titre à `/api/cinema/trailer/<titre>/ready`. Un échec est une réponse. */
export async function requestTrailer(itemId: string, signal: AbortSignal): Promise<TrailerReady> {
  try {
    const res = await fetch(`/api/cinema/trailer/${itemId}/ready`, { signal });
    return res.ok ? ((await res.json()) as TrailerReady) : UNAVAILABLE;
  } catch {
    return UNAVAILABLE;
  }
}
