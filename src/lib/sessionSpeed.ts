/**
 * La vitesse de lecture choisie, le temps d'une séance (24/12/2026).
 *
 * Le menu n'écrivait que `playbackRate`. Or chaque chargement remet cette valeur à
 * `defaultPlaybackRate` (norme HTML) : changer de piste audio, reprendre après une coupure ou
 * reconstruire le lecteur ramenait le film à 1x sans que personne l'ait demandé — et l'épisode
 * suivant ou le relais au lecteur serveur, qui montent un autre élément, aussi.
 *
 * Les deux valeurs vont donc ensemble, et la vitesse choisie est rendue à l'élément suivant de la
 * même séance. Elle s'oublie avec la séance (`PlaybackProvider`, au même endroit que la minuterie de
 * veille) : un autre film ne s'ouvre jamais à 1,5x.
 */
let chosen = 1;

function apply(video: HTMLMediaElement, rate: number): void {
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
}

export function chooseSessionSpeed(video: HTMLMediaElement | null, rate: number): void {
  chosen = rate;
  if (video) apply(video, rate);
}

/** Rend la vitesse de la séance à un élément qui vient d'arriver ; à 1x, l'élément n'est pas touché. */
export function restoreSessionSpeed(video: HTMLMediaElement): void {
  if (chosen !== 1 && video.playbackRate !== chosen) apply(video, chosen);
}

export function clearSessionSpeed(): void {
  chosen = 1;
}
