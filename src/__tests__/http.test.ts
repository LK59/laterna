import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fetchJson, HttpError, UpstreamUnreachableError } from "@/lib/http";
import { isTransportFailure } from "@/lib/jellyfinBreaker";

const originalFetch = global.fetch;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.useRealTimers();
});

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "OK",
    headers: { get: (name: string) => (name === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function textResponse(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "OK",
    headers: { get: () => "text/plain" },
    json: async () => { throw new Error("not json"); },
    text: async () => body,
  } as unknown as Response;
}

describe("fetchJson", () => {
  it("parses a JSON response", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ hello: "world" }));
    const result = await fetchJson<{ hello: string }>("http://example.test/api");
    expect(result.hello).toBe("world");
  });

  it("returns raw text for non-JSON content types", async () => {
    global.fetch = vi.fn().mockResolvedValue(textResponse("plain body"));
    const result = await fetchJson<string>("http://example.test/api");
    expect(result).toBe("plain body");
  });

  it("throws HttpError with status on a non-ok response", async () => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ error: "nope" }, 404));
    const error = await fetchJson("http://example.test/missing").catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(404);
  });

  it("passes through method, headers and body to fetch", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    global.fetch = fetchMock;
    await fetchJson("http://example.test/api", {
      method: "POST",
      headers: { "X-Api-Key": "abc" },
      body: JSON.stringify({ a: 1 }),
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://example.test/api",
      expect.objectContaining({
        method: "POST",
        headers: { "X-Api-Key": "abc" },
        body: JSON.stringify({ a: 1 }),
        cache: "no-store",
      })
    );
  });

  it("aborts the request when it exceeds the timeout", async () => {
    global.fetch = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }) as unknown as typeof fetch;

    const promise = fetchJson("http://example.test/slow", {}, 1000);
    const assertion = expect(promise).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });
});

describe("fetchJson — 429 et Retry-After (24/12/2026)", () => {
  const limited = (retryAfter: string) =>
    ({ ok: false, status: 429, statusText: "Too Many Requests", headers: { get: (n: string) => (n === "retry-after" ? retryAfter : null) }, text: async () => "", json: async () => ({}) }) as unknown as Response;

  it("n'attend jamais plus que le délai de l'appel, puis réessaie", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(limited("60")).mockResolvedValue(jsonResponse({ ok: 1 }));
    global.fetch = fetchMock;
    const pending = fetchJson("http://example.test/api", {}, 800);
    await vi.advanceTimersByTimeAsync(800);
    expect(await pending).toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("respecte un Retry-After plus court que ce délai", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(limited("1")).mockResolvedValue(jsonResponse({ ok: 1 }));
    global.fetch = fetchMock;
    const pending = fetchJson("http://example.test/api");
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: 1 });
  });

  it("rend la main dès que l'appelant renonce", async () => {
    const fetchMock = vi.fn().mockResolvedValue(limited("5"));
    global.fetch = fetchMock;
    const caller = new AbortController();
    const pending = fetchJson("http://example.test/api", {}, 8000, caller.signal).catch((e) => e);
    await vi.advanceTimersByTimeAsync(100);
    caller.abort();
    expect(((await pending) as Error).name).toBe("AbortError");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/** Un vrai serveur : ce que `fetch` lève sur un corps coupé ou figé ne s'invente pas dans une simulation. */
describe("fetchJson — corps interrompu ou figé (24/12/2026)", () => {
  let server: http.Server;
  let base: string;
  beforeEach(async () => {
    vi.useRealTimers();
    server = http.createServer((req, res) => {
      if (req.url === "/illisible") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"Items":[');
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "1000" });
      res.write('{"Items":[');
      if (req.url === "/coupe") setTimeout(() => res.destroy(), 20);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
  });

  it("un corps coupé en route est une panne nommée, que le coupe-circuit reconnaît", async () => {
    const err = await fetchJson(`${base}/coupe`).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamUnreachableError);
    expect(isTransportFailure(err)).toBe(true);
  });

  it("un corps figé au-delà du délai aussi", async () => {
    const err = await fetchJson(`${base}/fige`, {}, 100).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamUnreachableError);
    expect((err as UpstreamUnreachableError).detail).toBe("délai dépassé");
  });

  it("l'annulation de l'appelant pendant le corps n'en est pas une", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 50);
    const err = await fetchJson(`${base}/fige`, {}, 5000, caller.signal).catch((e) => e);
    expect(err).not.toBeInstanceOf(UpstreamUnreachableError);
  });

  it("un corps reçu en entier mais illisible non plus", async () => {
    const err = await fetchJson(`${base}/illisible`).catch((e) => e);
    expect(err).toBeInstanceOf(SyntaxError);
  });
});
