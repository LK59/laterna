import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

/**
 * Le relais de flux sert des octets de la bibliothèque sous notre origine : ouverts seuls dans un onglet,
 * ils ne doivent rien exécuter (remédiation de l'audit du 10/12/2026, F21, défense en profondeur). La
 * route ne peut pas poser sa propre politique — la règle générale de next.config.js l'écrase —, c'est
 * donc la configuration qui porte le bac à sable, après la règle générale (même motif que les captures
 * des signalements, `reports.test.ts`).
 */
type Rule = { source: string; headers: { key: string; value: string }[] };

describe("relais de flux en bac à sable", () => {
  it("une règle propre au relais, après la règle générale, qui commence par sandbox", async () => {
    const nextConfig = createRequire(`${process.cwd()}/`)("./next.config.js") as { headers: () => Promise<Rule[]> };
    const rules = await nextConfig.headers();
    const general = rules.findIndex((r) => r.source === "/(.*)");
    const i = rules.findIndex((r) => r.source === "/api/jellyfin/stream/:path*");
    expect(general).toBeGreaterThanOrEqual(0);
    expect(i).toBeGreaterThan(general);
    const csp = rules[i].headers.find((h) => h.key === "Content-Security-Policy")?.value ?? "";
    expect(csp).toMatch(/^sandbox;/);
    expect(csp).toContain("default-src 'none'");
    // Rien d'autre n'est remplacé : nosniff et le refus d'encadrement restent ceux de la règle générale.
    expect(rules[i].headers.map((h) => h.key)).toEqual(["Content-Security-Policy"]);
    expect(rules[general].headers.find((h) => h.key === "X-Content-Type-Options")?.value).toBe("nosniff");
  });
});
