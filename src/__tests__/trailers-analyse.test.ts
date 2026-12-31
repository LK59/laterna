import { describe, expect, it } from "vitest";
import { classifyOpening, letterbox, openingEnd, type OpeningKind } from "@/lib/trailers/analyse";

const PIXELS = 120 * 64;
/** Une image où `paint` dit la couleur de chaque pixel. */
const image = (paint: (i: number) => [number, number, number]) => {
  const rgb = new Uint8Array(PIXELS * 3);
  for (let i = 0; i < PIXELS; i++) rgb.set(paint(i), i * 3);
  return rgb;
};

describe("les images du début d'une bande-annonce", () => {
  it("reconnaît le noir, le carton vert et le film", () => {
    expect(classifyOpening(image(() => [3, 3, 3]))).toBe("black");
    expect(classifyOpening(image((i) => (i % 20 === 0 ? [240, 240, 240] : [4, 86, 14])))).toBe("card");
    expect(classifyOpening(image(() => [4, 86, 14]))).toBe("green");
    expect(classifyOpening(image((i) => [i % 200, 90, 120]))).toBe("scene");
  });

  it("ne prend pas une forêt pour un carton : son vert n'est pas un aplat", () => {
    expect(classifyOpening(image((i) => [10, 40 + ((i * 37) % 200), 10]))).toBe("scene");
  });

  const run = (...parts: [OpeningKind, number][]) => parts.flatMap(([kind, n]) => Array<OpeningKind>(n).fill(kind));
  it("saute le carton et le noir qui l'entoure", () => {
    expect(openingEnd(run(["black", 4], ["green", 2], ["card", 30], ["black", 12], ["scene", 20]))).toBeCloseTo(48 / 8 + 0.08, 2);
  });
  it("saute un court noir, garde un long : c'est un choix de montage", () => {
    expect(openingEnd(run(["black", 8], ["scene", 20]))).toBeCloseTo(1.08, 2);
    expect(openingEnd(run(["black", 40], ["scene", 20]))).toBe(0);
  });
  it("part du début quand rien ne se reconnaît", () => {
    expect(openingEnd(run(["scene", 20]))).toBe(0);
    expect(openingEnd(run(["green", 4], ["scene", 20]))).toBe(0);
    expect(openingEnd(run(["card", 60]))).toBe(0);
    expect(openingEnd([])).toBe(0);
  });
});

describe("les bandes noires gravées dans le fichier", () => {
  const frame = (bar: number, light = 120) => {
    const grey = new Uint8Array(80 * 180);
    for (let y = bar; y < 180 - bar; y++) grey.fill(light, y * 80, (y + 1) * 80);
    return grey;
  };
  it("mesure celles d'un film en 2.39 publié en 16:9", () => {
    expect(letterbox(Array.from({ length: 12 }, () => frame(23)))).toBeCloseTo(23 / 180, 2);
  });
  it("tient malgré un logo plein cadre et des images noires", () => {
    const frames = [...Array.from({ length: 10 }, () => frame(23)), frame(0), frame(0), frame(90), frame(90)];
    expect(letterbox(frames)).toBeCloseTo(23 / 180, 2);
  });
  it("n'en invente pas : plein cadre, plans trop sombres, trop peu d'images", () => {
    expect(letterbox(Array.from({ length: 12 }, () => frame(0)))).toBe(0);
    expect(letterbox(Array.from({ length: 12 }, () => frame(60)))).toBe(0);
    expect(letterbox([frame(23), frame(23)])).toBe(0);
  });
});
