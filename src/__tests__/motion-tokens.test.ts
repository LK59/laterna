import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MOTION_CSS_VARS } from "@/lib/motion";

/**
 * Les courbes de mouvement nommées (08/12/2026, `src/lib/motion.ts`) : une seule valeur par courbe.
 * Elles étaient écrites en clair 88 fois ; une courbe réécrite à la main au lieu de son nom est le
 * début de la dérive que ce nommage a arrêtée. Le laboratoire d'animations (`animlab`) essaie des
 * courbes exprès et n'est pas concerné.
 */

const SRC = path.join(process.cwd(), "src");
const norm = (v: string) => v.replace(/\s+/g, "");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "animlab" || entry.name === "node_modules") continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const css = fs.readFileSync(path.join(SRC, "app/globals.css"), "utf8");

describe("courbes de mouvement nommées", () => {
  it("chaque variable CSS --motion-* dit la même courbe que sa jumelle de motion.ts", () => {
    for (const [name, value] of Object.entries(MOTION_CSS_VARS)) {
      const m = css.match(new RegExp(`${name}:\\s*([^;]+);`));
      expect(m, `${name} absente de globals.css`).not.toBeNull();
      expect(norm(m![1])).toBe(norm(value));
    }
  });

  it("aucune courbe nommée n'est réécrite en clair ailleurs", () => {
    const named = new Set(Object.values(MOTION_CSS_VARS).map(norm));
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (file.endsWith(path.join("lib", "motion.ts"))) continue;
      const text = fs.readFileSync(file, "utf8");
      text.split("\n").forEach((line, i) => {
        // La déclaration des variables elles-mêmes, dans globals.css.
        if (/^\s*--motion-[a-z-]+:/.test(line)) return;
        for (const m of line.matchAll(/cubic-bezier\([^)]*\)/g)) {
          if (named.has(norm(m[0]))) offenders.push(`${path.relative(SRC, file)}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("aucune variable ne s'appelle --ease-* : ce sont celles de Tailwind pour ses classes ease-*", () => {
    for (const name of Object.keys(MOTION_CSS_VARS)) expect(name.startsWith("--ease-")).toBe(false);
  });
});
