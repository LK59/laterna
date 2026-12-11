// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { isSanitizedType, mediaTypeEssence, refuseScriptLoad, sanitizeDataDetail, sanitizeResource } from "@/lib/books/sanitize";

/**
 * La première barrière du lecteur ne dépend plus de l'habit du type déclaré dans le manifeste (audit de
 * sécurité du 10/12/2026, F80) : `text/html; charset=utf-8`, `TEXT/HTML`, `image/svg+xml;charset=utf-8`
 * passaient sans être nettoyés, et foliate-js les livrait en octets (`Blob`), que la garde laissait filer.
 */

const ORIGIN = "https://laterna.example";
const PAGE = `<html><body><p>Chapitre é</p><script>alert(1)</script><img src="https://evil.example/t.png" onerror="alert(2)"/></body></html>`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><image href="https://evil.example/t.png"/></svg>`;
const CSS = `body { background: url(https://evil.example/x.png) }`;
const clean = (out: string) => expect(out).not.toMatch(/alert|evil\.example|onerror|onload/);

async function run(type: string, data: unknown): Promise<{ type: string; data: unknown }> {
  const detail = { type, data };
  sanitizeDataDetail(detail, ORIGIN);
  const value = await detail.data;
  return { type: detail.type, data: value };
}

describe("les types du manifeste, lus sans casse ni paramètres (F80)", () => {
  it("réduit un type à son essence", () => {
    expect(mediaTypeEssence(" Text/HTML ; charset=UTF-8")).toBe("text/html");
    expect(mediaTypeEssence("image/svg+xml;charset=utf-8")).toBe("image/svg+xml");
  });

  it("nettoie le balisage et le style quel que soit l'habit de leur type", () => {
    for (const type of ["text/html; charset=utf-8", "TEXT/HTML", "application/XHTML+xml; charset=utf-8"]) clean(sanitizeResource(PAGE, type, ORIGIN));
    for (const type of ["image/svg+xml;charset=utf-8", "IMAGE/SVG+XML"]) clean(sanitizeResource(SVG, type, ORIGIN));
    for (const type of ["text/css; charset=utf-8", "TEXT/CSS"]) clean(sanitizeResource(CSS, type, ORIGIN));
    // Les autres XML, que le navigateur afficherait aussi comme document.
    for (const type of ["application/xml", "text/xml", "application/vnd.adobe-page-template+xml"]) {
      clean(sanitizeResource(`<root xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script><h:img src="https://evil.example/x" onerror="alert(2)"/></root>`, type, ORIGIN));
    }
    expect(isSanitizedType("TEXT/HTML; charset=utf-8")).toBe(true);
    expect(isSanitizedType("image/jpeg")).toBe(false);
  });

  it("réécrit des octets (`Blob`) de balisage, avec le jeu de caractères déclaré, en texte UTF-8", async () => {
    const out = await run("text/html; charset=utf-8", new Blob([PAGE]));
    expect(typeof out.data).toBe("string");
    clean(out.data as string);
    expect(out.data).toContain("Chapitre é");
    expect(out.type).toBe("text/html; charset=utf-8");
    const latin1 = await run("TEXT/HTML; charset=iso-8859-1", new Blob([new Uint8Array([...Buffer.from("<p>Chapitre ", "latin1"), 0xe9, ...Buffer.from("</p>", "latin1")])]));
    expect(latin1.data).toContain("Chapitre é");
    expect(latin1.type).toBe("text/html; charset=utf-8");
    const svg = await run("image/svg+xml;charset=utf-8", new Blob([SVG]));
    clean(svg.data as string);
  });

  it("laisse intacts les types exacts d'avant : même texte, même type", async () => {
    const out = await run("application/xhtml+xml", `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>x</p><script>alert(1)</script></body></html>`);
    expect(out.type).toBe("application/xhtml+xml");
    clean(out.data as string);
    expect(out.data).toBe(sanitizeResource(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>x</p><script>alert(1)</script></body></html>`, "application/xhtml+xml", ORIGIN));
  });

  it("laisse intacts les octets inertes — images, polices, texte brut", async () => {
    for (const type of ["image/jpeg", "image/png", "font/otf", "application/x-font-TTF", "application/vnd.ms-opentype", "application/octet-stream", "text/plain"]) {
      const blob = new Blob(["x"]);
      const out = await run(type, blob);
      expect(out.type).toBe(type);
      expect(out.data).toBe(blob);
    }
  });

  it("un type inconnu ou absent n'est jamais flairé comme une page : ses octets passent en `application/octet-stream`", async () => {
    for (const type of ["", "application/x-shockwave-flash", "application/epub+zip", "chose"]) {
      const blob = new Blob([PAGE]);
      const out = await run(type, blob);
      expect(out.type).toBe("application/octet-stream");
      expect(out.data).toBe(blob);
    }
  });

  // foliate-js lit le manifeste par `getAttribute("media-type")` : un attribut absent donne `null`, pas
  // `""` — et `null` faisait lever les deux gardes, la ressource repartant brute (revue adverse R4).
  it("un type `null` ou `undefined` (attribut absent du manifeste) ne lève pas et passe aussi en `application/octet-stream`", async () => {
    for (const type of [null, undefined]) {
      const blob = new Blob([PAGE]);
      const detail = { type: type as string | null | undefined, data: blob as unknown };
      expect(() => sanitizeDataDetail(detail, ORIGIN)).not.toThrow();
      expect(detail.type).toBe("application/octet-stream");
      expect(await detail.data).toBe(blob);
      const load = { type: type as string | null | undefined, isScript: false, allow: true as boolean | Promise<boolean> };
      expect(() => refuseScriptLoad(load)).not.toThrow();
      expect(load.allow).toBe(true);
      const script = { type: type as string | null | undefined, isScript: true, allow: true as boolean | Promise<boolean> };
      refuseScriptLoad(script);
      expect(script.allow).toBe(false);
    }
  });

  it("une valeur ni texte ni octets ne passe pas telle quelle", async () => {
    expect((await run("text/html", { toString: () => PAGE })).data).toBe("");
  });

  it("refuse un script quel que soit l'habit de son type", () => {
    for (const type of ["TEXT/JAVASCRIPT", "application/x-javascript; charset=utf-8", "text/ecmascript"]) {
      const detail = { type, isScript: false, allow: true as boolean | Promise<boolean> };
      refuseScriptLoad(detail);
      expect(detail.allow).toBe(false);
    }
    const image = { type: "image/png", isScript: false, allow: true as boolean | Promise<boolean> };
    refuseScriptLoad(image);
    expect(image.allow).toBe(true);
  });
});
