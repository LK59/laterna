// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Le moteur de lecture aux deux bouts du livre (24/12/2026, DECISIONS.md §127) — le vrai `paginator.js` et le vrai
 * `fixed-layout.js`, sur une mise en page simulée (jsdom n'en a pas) : seules les tailles sont inventées.
 *
 * En défilement continu, tourner au-delà du premier ou du dernier chapitre laissait le lecteur verrouillé pour
 * de bon ; un dernier chapitre court passait pour terminé dès son premier écran ; et un album fini sur une
 * double page ne l'était jamais.
 */

const SCREEN = 800;
/** La hauteur du chapitre affiché. */
let chapter = 1800;
const shadows: ShadowRoot[] = [];

interface Renderer extends HTMLElement {
  open(book: unknown): void;
  goTo(target: { index: number; anchor?: () => number }): Promise<void>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  readonly atStart: boolean;
  readonly atEnd: boolean;
}

beforeAll(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element) {
    const root = attach.call(this, { mode: "open" });
    shadows.push(root);
    return root;
  });
  const size = (el: HTMLElement) => (el.id === "container" || !el.querySelector("iframe") ? SCREEN : chapter);
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return size(this); } });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 400 });
  // Ce que jsdom n'a pas dans le document d'un cadre.
  const real = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentDocument")!.get!;
  Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", {
    configurable: true,
    get(this: HTMLIFrameElement) {
      const doc = real.call(this) as Document | null;
      if (doc && !("fonts" in doc)) Object.assign(doc, { fonts: { ready: Promise.resolve() } });
      const range = (doc?.defaultView as unknown as { Range?: typeof Range } | null)?.Range;
      if (range && !range.prototype.getBoundingClientRect) {
        range.prototype.getBoundingClientRect = () => new DOMRect();
        range.prototype.getClientRects = () => [] as unknown as DOMRectList;
      }
      return doc;
    },
  });
  if (!Range.prototype.getBoundingClientRect) {
    vi.stubGlobal("DOMRect", class { left = 0; right = 0; top = 0; bottom = 0; width = 0; height = 0; });
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  // @ts-expect-error foliate-js est du JavaScript copié tel quel, sans types.
  await import("@/lib/books/foliate/paginator.js");
  // @ts-expect-error idem.
  await import("@/lib/books/foliate/fixed-layout.js");
}, 60_000);

beforeEach(() => {
  chapter = 1800;
  shadows.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  // foliate-js peint le fond à l'image suivante : le chapitre doit encore être là.
  await new Promise((r) => setTimeout(r, 60));
  document.body.replaceChildren();
});

function scrolled(count: number, broken = -1) {
  const loads: number[] = [];
  const el = document.createElement("foliate-paginator") as Renderer;
  el.setAttribute("flow", "scrolled");
  document.body.append(el);
  el.open({
    dir: "ltr",
    sections: Array.from({ length: count }, (_, i) => ({
      load: async () => {
        loads.push(i);
        if (i === broken) throw new Error("chapitre illisible");
        return "about:blank";
      },
    })),
  });
  const at: (number | undefined)[] = [];
  el.addEventListener("relocate", (e) => at.push((e as CustomEvent<{ index?: number }>).detail.index));
  const container = shadows[0].getElementById("container")!;
  return { el, loads, at, container };
}

describe("le défilement continu, aux deux bouts du livre", () => {
  it("tirer avant le début ou après la fin ne fait rien, et le lecteur reste maniable", async () => {
    const { el, loads } = scrolled(3);
    await el.goTo({ index: 0 });
    await expect(el.prev()).resolves.toBeUndefined();
    await el.goTo({ index: 2 });
    expect(loads).toEqual([0, 2]);
    // Au bout du dernier chapitre.
    chapter = SCREEN;
    await expect(el.next()).resolves.toBeUndefined();
    await el.goTo({ index: 1 });
    expect(loads).toEqual([0, 2, 1]);
  });

  it("un chapitre qui ne se charge pas laisse le lecteur sur celui qu'il montre", async () => {
    const { el, loads, at } = scrolled(3, 1);
    chapter = SCREEN;
    await el.goTo({ index: 0 });
    await el.next();
    expect(loads).toEqual([0, 1]);
    expect(at).not.toContain(undefined);
    await el.goTo({ index: 2 });
    await el.prev();
    expect(loads).toEqual([0, 1, 2, 1]);
    expect(at.at(-1)).toBe(2);
  });

  it("un chapitre ordinaire enchaîne toujours sur le suivant et le précédent", async () => {
    const { el, loads } = scrolled(3);
    chapter = SCREEN;
    await el.goTo({ index: 0 });
    await el.next();
    await el.next();
    await el.prev();
    expect(loads).toEqual([0, 1, 2, 1]);
  });

  it("un dernier chapitre de deux écrans n'est fini qu'arrivé en bas ; le premier n'est au début qu'en haut", async () => {
    const { el, container } = scrolled(1);
    await el.goTo({ index: 0 });
    expect([el.atStart, el.atEnd]).toEqual([true, false]);
    container.scrollTop = 900;
    expect([el.atStart, el.atEnd]).toEqual([false, false]);
    // À deux pixels près, comme le passage au chapitre suivant.
    container.scrollTop = chapter - SCREEN - 1;
    expect([el.atStart, el.atEnd]).toEqual([false, true]);
  });
});

describe("un album à mise en page fixe", () => {
  function album(count: number, dir: "ltr" | "rtl" = "ltr") {
    const el = document.createElement("foliate-fxl") as Renderer;
    document.body.append(el);
    el.open({ dir, sections: Array.from({ length: count }, () => ({ load: async () => "about:blank" })), rendition: { viewport: { width: 100, height: 100 } } });
    return el;
  }

  it("est fini sur sa dernière double page, pas avant", async () => {
    // Trois pages : la première seule, puis les deux autres côte à côte.
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 2000 });
    const el = album(3);
    await el.goTo({ index: 0 });
    expect(el.atEnd).toBe(false);
    await el.next();
    expect(el.atEnd).toBe(true);
  });

  it.each(["ltr", "rtl"] as const)("en portrait (%s), quand la seconde page de la dernière double est montrée", async (dir) => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 400 });
    const el = album(3, dir);
    await el.goTo({ index: 0 });
    await el.next();
    expect(el.atEnd).toBe(false);
    await el.next();
    expect(el.atEnd).toBe(true);
  });
});
