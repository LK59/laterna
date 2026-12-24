import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// Rien n'a jamais assez vieilli ici : ces tests parlent de l'écran de connexion, pas du
// renouvellement de session.
vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "cine_session",
  SESSION_MAX_AGE: 604800,
  shouldRefresh: () => false,
  refreshSessionToken: async () => "renouvelé",
}));
vi.mock("@/lib/db", () => ({ sessionDb: { touch: vi.fn() } }));
vi.mock("@/lib/share/store", () => ({ sharesDb: { get: (id: string) => (id === "s1" ? { code: "abcdefghjk" } : null) } }));
const mockVerify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => mockVerify(...a) }));

function req(pathname: string, search = ""): NextRequest {
  const url = new URL(`https://cine.example${pathname}${search}`);
  return {
    nextUrl: url,
    url: url.toString(),
    method: "GET",
    cookies: { get: () => ({ value: "t" }) },
  } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("proxy — /login avec une session valide", () => {
  // Le symptôme : revenir de la page d'état des services affichait un formulaire de connexion à
  // quelqu'un qui n'avait jamais cessé d'être connecté.
  it("renvoie une session Jellyfin vers la racine", async () => {
    mockVerify.mockResolvedValue({ u: "victor", role: "user", jti: "a", jfId: "abc" });
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/login"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://cine.example/");
  });

  // Une session locale n'a pas d'identité Jellyfin : le lecteur qu'on lui ouvrirait aurait un
  // bouton « Lire » qui répond 401. C'est le raisonnement que l'écran de connexion tient déjà
  // pour sa propre redirection après identification.
  it("renvoie une session locale vers la gestion", async () => {
    mockVerify.mockResolvedValue({ u: "victor", role: "admin", jti: "a" });
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/login"));
    expect(res.headers.get("location")).toBe("https://cine.example/gestion");
  });

  // 24/12/2026 : Jellyfin refuse le jeton, le lecteur propose « Se reconnecter », et la session d'ici
  // passait encore pour bonne une heure durant — le bouton ramenait à l'accueil, en boucle.
  it("montre le formulaire à qui vient du lecteur se reconnecter, session Jellyfin ou locale", async () => {
    const { proxy } = await import("@/proxy");
    for (const session of [{ u: "victor", role: "user", jti: "a", jfId: "abc" }, { u: "victor", role: "admin", jti: "a" }]) {
      mockVerify.mockResolvedValue(session);
      const res = await proxy(req("/login", "?reason=playback&next=%2F%23film%3D920"));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    }
    // Les autres raisons ne changent rien.
    expect((await proxy(req("/login", "?reason=expired"))).status).toBe(307);
  });

  // L'invité d'un lien n'a pas de compte du foyer : le formulaire de connexion était pour lui une impasse.
  it("mène l'invité d'un lien au mot de passe de son lien", async () => {
    mockVerify.mockResolvedValue({ u: "partage-1", role: "share", sh: "s1", jti: "a", jfId: "abc" });
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/login", "?reason=playback&next=%2Fpartage%2Fabcdefghjk"));
    expect(res.headers.get("location")).toBe("https://cine.example/partage/abcdefghjk?reason=playback");
    // Sans cette raison, rien ne change : l'accueil, que sa porte ramène à la fiche.
    expect((await proxy(req("/login"))).headers.get("location")).toBe("https://cine.example/");
  });

  // La fin de l'assistant (24/12/2026) : « Se connecter avec Jellyfin » ouvrait la gestion.
  it("`?jellyfin` montre le formulaire au compte local, pas à une session Jellyfin", async () => {
    const { proxy } = await import("@/proxy");
    mockVerify.mockResolvedValue({ u: "gerant", role: "admin", jti: "a" });
    expect((await proxy(req("/login", "?jellyfin"))).status).toBe(200);
    mockVerify.mockResolvedValue({ u: "victor", role: "user", jti: "a", jfId: "abc" });
    expect((await proxy(req("/login", "?jellyfin"))).headers.get("location")).toBe("https://cine.example/");
  });

  it("laisse l'écran de connexion s'afficher sans session", async () => {
    mockVerify.mockResolvedValue(null);
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/login", "?next=%2Fgestion"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  // La page de connexion est la porte d'entrée : une garde qui lève à sa place la remplacerait
  // par une erreur, le jour précisément où l'on a besoin d'elle.
  it("affiche le formulaire plutôt qu'une erreur si la vérification échoue", async () => {
    mockVerify.mockRejectedValue(new Error("base indisponible"));
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/login"));
    expect(res.status).toBe(200);
  });

  // La route d'identification porte le même préfixe et ne doit surtout pas être redirigée : c'est
  // elle qui pose le cookie.
  it("ne touche pas à POST /api/auth/login", async () => {
    mockVerify.mockResolvedValue({ u: "victor", role: "admin", jti: "a", jfId: "abc" });
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/api/auth/login"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });
});

/** ROBUSTESSE-3 — dire pourquoi on revient à la connexion (DECISIONS.md §101). */
describe("proxy — une page demandée sans session valide", () => {
  it("dit `reason=expired` quand un cookie a été présenté puis refusé", async () => {
    mockVerify.mockResolvedValue(null);
    const { proxy } = await import("@/proxy");
    const res = await proxy(req("/"));
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("reason")).toBe("expired");
    expect(location.searchParams.get("next")).toBe("/");
  });

  it("ne dit rien à une première visite, sans cookie", async () => {
    mockVerify.mockResolvedValue(null);
    const { proxy } = await import("@/proxy");
    const r = req("/");
    (r as unknown as { cookies: { get: () => undefined } }).cookies = { get: () => undefined };
    const res = await proxy(r);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("reason")).toBeNull();
    expect(location.searchParams.get("next")).toBe("/");
  });
});
