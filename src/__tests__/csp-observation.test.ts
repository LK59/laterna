import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { BOOKS_POLICY, GENERAL_POLICY, observedPolicy } from "../../server-boot/contentPolicy.mjs";

// La politique stricte des scripts, observée sans rien bloquer (DECISIONS.md §204). Le banc `tools/csp-pages` la
// joue dans de vrais navigateurs ; ici, ce que le proxy pose et à qui.

vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => true,
  refreshSessionToken: async () => "renouvele",
}));
vi.mock("@/lib/db", () => ({ sessionDb: { touch: vi.fn() } }));
const mockVerify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => mockVerify(...a) }));

function req(pathname: string, headers: Record<string, string> = {}): NextRequest {
  const url = new URL(`https://cine.example${pathname}`);
  return { nextUrl: url, url: url.toString(), method: "GET", headers: new Headers(headers), cookies: { get: () => ({ value: "t" }) } } as unknown as NextRequest;
}
const { proxy } = await import("@/proxy");
const HEADER = "content-security-policy-report-only";
const nonceOf = (policy: string | null) => policy?.match(/'nonce-([^']+)'/)?.[1];

beforeEach(() => mockVerify.mockResolvedValue({ u: "compte", role: "admin", jti: "j" }));

describe("la politique observée", () => {
  it("autorise les scripts en ligne par le jeton seul, et ne change rien d'autre", () => {
    const strict = observedPolicy("/", "abc");
    const scripts = strict.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(scripts).toContain("'nonce-abc'");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts).toContain("'wasm-unsafe-eval'");
    expect(strict.replace(scripts, "")).toBe(GENERAL_POLICY.replace(/script-src [^;]*/, ""));
  });

  it("les pages des livres gardent la leur", () => {
    expect(observedPolicy("/livres", "abc")).toContain("frame-src blob:");
    expect(observedPolicy("/livres/hors-ligne", "abc").replace(/script-src [^;]*/, "")).toBe(BOOKS_POLICY.replace(/script-src [^;]*/, ""));
  });
});

describe("le proxy", () => {
  it("pose un jeton neuf par page, sur la réponse et sur la requête transmise au rendu", async () => {
    const [a, b] = [await proxy(req("/")), await proxy(req("/"))];
    const nonce = nonceOf(a.headers.get(HEADER));
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(nonceOf(b.headers.get(HEADER))).not.toBe(nonce);
    expect(a.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(nonceOf(a.headers.get(`x-middleware-request-${HEADER}`))).toBe(nonce);
    // Observée : rien n'est bloqué par le proxy.
    expect(a.headers.get("content-security-policy")).toBeNull();
  });

  it("garde la session prolongée et les autres en-têtes de la requête", async () => {
    const res = await proxy(req("/gestion", { "accept-language": "de", "x-cine-peer": "10.0.0.1" }));
    expect(res.headers.get("set-cookie")).toContain("cine_session=renouvele");
    expect(res.headers.get("x-middleware-request-accept-language")).toBe("de");
    expect(res.headers.get("x-middleware-request-x-cine-peer")).toBe("10.0.0.1");
    const passed = res.headers.get("x-middleware-override-headers")!.split(",");
    expect(passed).toEqual(expect.arrayContaining(["accept-language", "x-cine-peer", "x-nonce"]));
  });

  it("un client ne choisit pas le jeton", async () => {
    const res = await proxy(req("/", { "content-security-policy": "script-src 'nonce-choisi'", "x-nonce": "choisi" }));
    expect(res.headers.get("x-middleware-override-headers")!.split(",")).not.toContain("content-security-policy");
    expect(res.headers.get("x-middleware-request-x-nonce")).not.toBe("choisi");
  });

  it.each(["/login", "/status", "/hors-ligne", "/livres", "/partage/abc"])("couvre aussi %s", async (path) => {
    if (path === "/login") mockVerify.mockResolvedValue(null);
    expect(nonceOf((await proxy(req(path))).headers.get(HEADER))).toBeTruthy();
  });

  it("laisse l'API et les redirections telles quelles", async () => {
    expect((await proxy(req("/api/cinema/movies"))).headers.get(HEADER)).toBeNull();
    mockVerify.mockResolvedValue(null);
    const away = await proxy(req("/gestion"));
    expect(away.headers.get("location")).toContain("/login");
    expect(away.headers.get(HEADER)).toBeNull();
  });
});

describe("la page « Pas de connexion »", () => {
  it("porte l'empreinte de son script", async () => {
    const config = createRequire(`${process.cwd()}/`)("./next.config.js") as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    const rule = (await config.headers()).find((r) => r.source === "/offline.html")!;
    const code = readFileSync("public/offline.html", "utf8").match(/<script>([\s\S]*?)<\/script>/)![1];
    expect(rule.headers[0].key).toBe("Content-Security-Policy-Report-Only");
    expect(rule.headers[0].value).toContain(`'sha256-${createHash("sha256").update(code).digest("base64")}'`);
  });
});

it("tout script en ligne écrit dans l'application porte le jeton", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "__tests__" ? [] : walk(join(dir, e.name))) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []));
  const tags = walk("src").flatMap((file) => [...readFileSync(file, "utf8").matchAll(/<[sS]cript\s[^>]*>/g)].map(([tag]) => `${file} ${tag}`));
  expect(tags.length).toBeGreaterThanOrEqual(4);
  expect(tags.filter((tag) => !tag.includes("nonce={nonce}"))).toEqual([]);
});
