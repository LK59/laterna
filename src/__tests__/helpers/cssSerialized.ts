/**
 * Une valeur CSS telle que `element.style` la rend après l'avoir reçue (17/12/2026, jsdom 31).
 *
 * Jusqu'à jsdom 30, une transformation relue était la chaîne écrite, au caractère près. Depuis, jsdom la
 * sérialise comme un navigateur : `translate3d(calc(-100% + -60px), 0, 0)` se relit
 * `translate3d(calc(-100% - 60px), 0px, 0px)`. Un test qui compare un style relu à ce qu'une fonction
 * fabrique passe donc la valeur attendue par le même chemin : l'égalité reste exacte, et porte sur la
 * valeur plutôt que sur son écriture. Une valeur refusée lève — sans cela, deux refus (« ») se vaudraient.
 *
 * Vaut aussi pour un `not.toBe` : comparé à la chaîne brute, il serait toujours vrai.
 */
export function cssSerialized(property: "transform", value: string): string {
  const { style } = document.createElement("div");
  style[property] = value;
  if (style[property] === "") throw new Error(`valeur CSS refusée pour ${property} : ${value}`);
  return style[property];
}
