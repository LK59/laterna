// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onRealHover, requireDwell, trackPointer } from "@/lib/pointerHover";

let x = 0;
const move = () => window.dispatchEvent(new MouseEvent("mousemove", { clientX: (x += 40), clientY: 10 }));
const card = (hovered: () => boolean) => {
  const el = document.body.appendChild(document.createElement("div"));
  vi.spyOn(el, "matches").mockImplementation(hovered);
  return el;
};
/** La souris arrive sur la carte, en ayant vraiment bougé. */
const enter = (el: Element, designate: () => void) => {
  move();
  onRealHover(designate)({ clientX: x + 1, clientY: 10, currentTarget: el });
};

beforeEach(() => { vi.useFakeTimers(); trackPointer(); });
afterEach(() => { requireDwell(false); vi.useRealTimers(); document.body.innerHTML = ""; });

it("sans bande-annonce, l'affiche survolée est choisie tout de suite", () => {
  const chosen = vi.fn();
  enter(card(() => true), chosen);
  expect(chosen).toHaveBeenCalledTimes(1);
});

it("pendant une bande-annonce, une affiche traversée n'est pas choisie, celle où l'on s'arrête l'est", () => {
  requireDwell(true);
  const first = vi.fn(), second = vi.fn();
  let on = 1;
  enter(card(() => on === 1), first);
  vi.advanceTimersByTime(200);
  on = 2;
  enter(card(() => on === 2), second);
  vi.advanceTimersByTime(250);
  expect(second).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
});

it("quitter la carte vers la bannière annule le choix, même sans autre carte", () => {
  requireDwell(true);
  const chosen = vi.fn();
  let on = true;
  enter(card(() => on), chosen);
  vi.advanceTimersByTime(150);
  on = false;
  vi.advanceTimersByTime(2000);
  expect(chosen).not.toHaveBeenCalled();
});

it("une main qui tremble sur l'affiche finit par la choisir", () => {
  requireDwell(true);
  const chosen = vi.fn();
  enter(card(() => true), chosen);
  for (let i = 0; i < 8; i++) { vi.advanceTimersByTime(100); move(); }
  vi.advanceTimersByTime(100);
  expect(chosen).toHaveBeenCalledTimes(1);
});
