import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { config } from "@/lib/config";
import { radarr } from "@/lib/clients/radarr";
import { sonarr } from "@/lib/clients/sonarr";
import { jellyfin } from "@/lib/clients/jellyfin";
import { jackett } from "@/lib/clients/jackett";
import { jellyseerr } from "@/lib/clients/jellyseerr";

const originalFetch = global.fetch;

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: () => "application/json" },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  global.fetch = vi.fn().mockResolvedValue(okJson({}));
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe("radarr client", () => {
  it("getMovie fetches the correct URL with API key header", async () => {
    await radarr.getMovie(42);
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.radarr.url}/api/v3/movie/42`,
      expect.objectContaining({ headers: expect.objectContaining({ "X-Api-Key": config.radarr.apiKey }) })
    );
  });

  it("addMovie POSTs a JSON body", async () => {
    await radarr.addMovie({ tmdbId: 42, title: "Dune" });
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.radarr.url}/api/v3/movie`,
      expect.objectContaining({ method: "POST", body: JSON.stringify({ tmdbId: 42, title: "Dune" }) })
    );
  });

  it("deleteMovie issues a DELETE with deleteFiles=false", async () => {
    await radarr.deleteMovie(7);
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.radarr.url}/api/v3/movie/7?deleteFiles=false`,
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("lookupMovie encodes the search term", async () => {
    await radarr.lookupMovie("dune part two");
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.radarr.url}/api/v3/movie/lookup?term=dune%20part%20two`,
      expect.anything()
    );
  });

  it("grabRelease POSTs guid and indexerId", async () => {
    await radarr.grabRelease("abc-guid", 3);
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.radarr.url}/api/v3/release`,
      expect.objectContaining({ method: "POST", body: JSON.stringify({ guid: "abc-guid", indexerId: 3 }) })
    );
  });
});

describe("sonarr client", () => {
  it("getSeriesById fetches the correct URL", async () => {
    await sonarr.getSeriesById(10);
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.sonarr.url}/api/v3/series/10`,
      expect.objectContaining({ headers: expect.objectContaining({ "X-Api-Key": config.sonarr.apiKey }) })
    );
  });
});

describe("jellyfin client", () => {
  // L'en-tête moderne, et lui seul. `X-Emby-Token` n'est plus lu par défaut à partir de Jellyfin
  // 12.0 — garder les deux ferait marcher la migration sur le serveur d'aujourd'hui même mal
  // écrite, et on ne l'apprendrait qu'à la mise à jour.
  it("getSystemInfo s'authentifie avec l'en-tête MediaBrowser", async () => {
    await jellyfin.getSystemInfo();
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.jellyfin.url}/System/Info`,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `MediaBrowser Token="${config.jellyfin.apiKey}"`,
        }),
      })
    );
    const sent = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    expect(Object.keys(sent.headers as object)).not.toContain("X-Emby-Token");
  });

  it("getAllMovies scopes the request to the given userId", async () => {
    await jellyfin.getAllMovies("abcabcabcabcabcabcabcabcabcabc12");
    const calledUrl = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(calledUrl).toContain("/Users/abcabcabcabcabcabcabcabcabcabc12/Items");
    expect(calledUrl).toContain("IncludeItemTypes=Movie");
  });

  it("refreshLibrary POSTs to the Library/Refresh endpoint", async () => {
    await jellyfin.refreshLibrary();
    expect(global.fetch).toHaveBeenCalledWith(
      `${config.jellyfin.url}/Library/Refresh`,
      expect.objectContaining({ method: "POST" })
    );
  });
});

// 24/12/2026 : l'indexeur met parfois plus de 8 s à livrer le torrent, que Radarr et Sonarr attendent pour répondre.
describe("grabRelease — un indexeur lent", () => {
  it.each([
    ["radarr", () => radarr.grabRelease("g", 1)],
    ["sonarr", () => sonarr.grabRelease("g", 1)],
  ])("%s attend 30 s sans annoncer d'échec", async (_name, grab) => {
    vi.useFakeTimers();
    try {
      global.fetch = vi.fn((_u: string, init?: RequestInit) => new Promise((ok, no) => {
        setTimeout(() => ok(okJson({ guid: "g" })), 30_000);
        init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
      })) as unknown as typeof fetch;
      const pending = grab().then(() => "pris", () => "échec");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await pending).toBe("pris");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("jackett.testIndexer (24/12/2026)", () => {
  const xml = (body: string, status = 200) => {
    global.fetch = vi.fn().mockResolvedValue({ ok: status < 300, status, statusText: "", text: async () => body } as unknown as Response);
  };

  it("fait une vraie recherche, et une réponse sans résultat reste bonne", async () => {
    xml('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>x &lt;error</title></channel></rss>');
    expect(await jackett.testIndexer("idx")).toBe(true);
    expect(String(vi.mocked(global.fetch).mock.calls[0][0])).toMatch(/\/idx\/results\/torznab\/api\?.*&t=search&q=$/);
  });

  it("dit l'échec, même rendu en 200", async () => {
    xml('<?xml version="1.0" encoding="UTF-8"?>\n<error code="900" description="Login failed" />');
    expect(await jackett.testIndexer("idx")).toBe(false);
    xml("panne", 500);
    expect(await jackett.testIndexer("idx")).toBe(false);
  });
});

describe("jellyseerr client (24/12/2026)", () => {
  it("createRequest : une réponse sans demande créée est un refus « déjà demandé »", async () => {
    global.fetch = vi.fn().mockResolvedValue(okJson(null));
    await expect(jellyseerr.createRequest("tv", 7, 5, undefined, [1])).rejects.toMatchObject({ status: 422, code: "request_refused" });
    // Le 202 de Jellyseerr quand toutes les saisons envoyées sont déjà demandées ou disponibles.
    global.fetch = vi.fn().mockResolvedValue({ ...okJson({ message: "No seasons available to request" }), status: 202 });
    await expect(jellyseerr.createRequest("tv", 7, 5, undefined, [1])).rejects.toMatchObject({ status: 409 });
    global.fetch = vi.fn().mockResolvedValue({ ...okJson({ id: 12, status: 2 }), status: 201 });
    expect(await jellyseerr.createRequest("tv", 7, 5, undefined, [2])).toEqual({ id: 12, status: 2 });
  });

  it("createRequest : sans cookie, la clé agit à la place du compte, avec ses droits et son quota", async () => {
    global.fetch = vi.fn().mockResolvedValue(okJson({ id: 12 }));
    await jellyseerr.createRequest("tv", 7, 5, undefined, [1]);
    await jellyseerr.createRequest("movie", 8, undefined, "c");
    await jellyseerr.createRequest("movie", 9);
    const sent = vi.mocked(global.fetch).mock.calls.map((c) => ({ headers: c[1]!.headers as Record<string, string>, body: JSON.parse(String(c[1]!.body)) }));
    expect(sent[0].headers["X-API-User"]).toBe("5");
    // `userId` dans le corps signait la demande sans changer les droits appliqués : approuvée d'office (29/12/2026).
    expect(sent[0].body).toEqual({ mediaType: "tv", mediaId: 7, seasons: [1] });
    expect(sent[1].headers.Cookie).toContain("c");
    expect(sent[1].headers).not.toHaveProperty("X-API-User");
    expect(sent[2].headers).not.toHaveProperty("X-API-User");
  });

  it("getRequests : 25 par défaut, davantage sur demande", async () => {
    await jellyseerr.getRequests("all");
    await jellyseerr.getRequests("pending", 100);
    const urls = vi.mocked(global.fetch).mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toContain("filter=all&take=25&");
    expect(urls[1]).toContain("filter=pending&take=100&");
  });
});
