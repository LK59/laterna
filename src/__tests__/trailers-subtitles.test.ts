import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/subtitleGen/providers";
import type { Captions } from "@/lib/trailers/captions";

/** De la demande d'un compte à la réplique gardée, YouTube et l'IA remplacés (DECISIONS.md §218). */
const lab = vi.hoisted(() => ({
  on: true, ready: true, over: false, take: true, role: "user", never: false,
  preference: "fre" as string | null,
  captions: null as unknown,
  replies: [] as (string | Error)[],
  calls: [] as { system: string; user: string }[],
  stored: new Map<string, unknown[]>(),
}));
vi.mock("@/lib/config", async (original) => {
  const real = await original<typeof import("@/lib/config")>();
  return { ...real, config: new Proxy(real.config, { get: (c, k) => (k === "trailers" ? { enabled: true, subtitles: lab.on } : Reflect.get(c, k)) }) };
});
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => ({ role: lab.role, u: "x", jfId: `compte-${lab.preference}-${lab.never}`, jfToken: "t" }) }));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: { getUserConfiguration: async () => ({ Configuration: { SubtitleLanguagePreference: lab.preference, SubtitleMode: lab.never ? "None" : "Default" } }) },
}));
vi.mock("@/lib/trailers/resolve", () => ({ trailerKeyFor: async (_: unknown, itemId: string) => itemId }));
vi.mock("@/lib/trailers/captions", () => ({ fetchCaptions: async () => { if (lab.captions instanceof Error) throw lab.captions; return lab.captions; } }));
vi.mock("@/lib/trailers/files", () => ({
  TRAILER_KEY: /^[\w-]{11}$/,
  readCues: async (key: string, language: string) => lab.stored.get(`${key}.${language}`) ?? null,
  writeCues: async (key: string, language: string, cues: unknown[]) => void lab.stored.set(`${key}.${language}`, cues),
}));
vi.mock("@/lib/aiFeatures", () => ({
  featureProviderReady: () => lab.ready,
  aiBudgetReached: () => lab.over,
  aiDailyTake: () => lab.take,
  featureComplete: async (call: { system: string; user: string }, feature: string) => {
    expect(feature).toBe("trailers");
    lab.calls.push(call);
    const reply = lab.replies.shift();
    if (reply instanceof Error) throw reply;
    return { text: reply ?? "" };
  },
}));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn(), taskError: vi.fn() }));

const { GET } = await import("@/app/api/cinema/trailer/[itemId]/subtitles/route");
let n = 0;
let key = "";
const ask = async (cookie = "cine-lang=en") => {
  const res = await GET(new NextRequest("http://localhost/x", { headers: { cookie } }), { params: Promise.resolve({ itemId: key }) });
  expect(res.status).toBe(200);
  return res.json();
};
const NONE = { language: null, cues: [] };
const captions: Captions = { language: "en", automatic: false, fragments: [{ start: 1, end: 3, text: "BATMAN: Fear is a tool." }] };

beforeEach(() => {
  key = `cle${String(++n).padStart(8, "0")}`;
  Object.assign(lab, { on: true, ready: true, over: false, take: true, role: "user", never: false, preference: "fre", captions, replies: ["0-0|La peur est un outil."], calls: [] });
  lab.stored.clear();
});

describe("les sous-titres d'une bande-annonce", () => {
  it("gardent la meilleure des deux réponses quand aucune ne reprend presque tout", async () => {
    lab.captions = { ...captions, fragments: [1, 3, 5].map((start) => ({ start, end: start + 1.5, text: "mot" })) };
    lab.replies = ["0-1|Un et deux.", "0-0|Un."];
    expect((await ask()).cues).toEqual([{ start: 1, end: 4.5, text: "Un et deux." }]);
    expect(lab.calls).toHaveLength(2);
  });
  it("se traduisent dans la langue de sous-titres du compte, une fois pour tout le monde", async () => {
    const expected = { language: "fr", cues: [{ start: 1, end: 3, text: "La peur est un outil." }] };
    expect(await Promise.all([ask(), ask()])).toEqual([expected, expected]);
    expect(await ask()).toEqual(expected);
    expect(lab.calls).toHaveLength(1);
    expect(lab.calls[0].system).toMatch(/French/);
    expect(lab.calls[0].user).toBe("0|BATMAN: Fear is a tool.");
  });
  it("se nettoient aussi dans leur propre langue, celle de l'application sans préférence", async () => {
    lab.preference = null;
    lab.replies = ["0-0|Fear is a tool."];
    expect(await ask()).toMatchObject({ language: "en", cues: [{ text: "Fear is a tool." }] });
    expect(lab.calls[0].system).toMatch(/keeping the original wording/);
  });
  it("rien : option coupée, lien de partage, compte qui n'en veut jamais, sans clé, plafond atteint", async () => {
    for (const over of [{ on: false }, { role: "share" }, { never: true }]) {
      Object.assign(lab, { on: true, role: "user", never: false }, over);
      expect(await ask()).toEqual(NONE);
    }
    Object.assign(lab, { never: false });
    for (const over of [{ ready: false }, { over: true }, { take: false }]) {
      Object.assign(lab, { ready: true, over: false, take: true }, over);
      expect(await ask()).toEqual({ language: "fr", cues: [] });
    }
    expect(lab.calls).toEqual([]);
    expect(lab.stored.size).toBe(0);
  });
  it("sans texte chez YouTube, l'IA n'est pas appelée, et on ne redemande pas", async () => {
    lab.captions = { ...captions, fragments: [{ start: 0, end: 2, text: "♪ (TENSE MUSIC) ♪" }] };
    expect((await ask()).cues).toEqual([]);
    expect(lab.calls).toEqual([]);
    expect(lab.stored.get(`${key}.fr`)).toEqual([]);
  });
  it("une réponse illisible se redemande une fois ; un échec se tait dix minutes sans rien garder", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    lab.replies = ["Désolé.", "0-0|La peur est un outil."];
    expect((await ask()).cues).toHaveLength(1);
    // Illisible deux fois : une minute de silence, pas dix.
    key = `cle${String(++n).padStart(8, "0")}`;
    lab.calls = [];
    lab.replies = ["Désolé.", "Désolé.", "0-0|La peur est un outil."];
    expect((await ask()).cues).toEqual([]);
    expect((await ask()).cues).toEqual([]);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await ask()).cues).toHaveLength(1);
    expect(lab.calls).toHaveLength(3);
    lab.calls = [];
    key = `cle${String(++n).padStart(8, "0")}`;
    lab.replies = [new ProviderError("network", "coupé"), "0-0|Trop tard."];
    expect((await ask()).cues).toEqual([]);
    expect((await ask()).cues).toEqual([]);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await ask()).cues).toEqual([]);
    expect(lab.calls).toHaveLength(1);
    expect(lab.stored.size).toBe(2);
    vi.useRealTimers();
  });
});
