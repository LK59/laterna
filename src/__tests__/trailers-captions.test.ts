import { describe, expect, it } from "vitest";
import { parseCaptions, pickCaptions } from "@/lib/trailers/captions";
import { readReply } from "@/lib/trailers/subtitles";

describe("quels sous-titres de YouTube", () => {
  const info = { language: "en", subtitles: { live_chat: 1, "en-US-eEY6OEpapPo": 1, fr: 1 }, automatic_captions: { "en-orig": 1, fr: 1 } };
  it("ceux écrits à la main, dans la langue voulue d'abord, puis dans celle de la vidéo", () => {
    expect(pickCaptions(info, "fr")).toEqual({ tag: "fr", language: "fr", automatic: false });
    expect(pickCaptions(info, "de")).toEqual({ tag: "en-US-eEY6OEpapPo", language: "en", automatic: false });
  });
  it("sinon ce qu'il a entendu — jamais ses traductions, jamais par-dessus des sous-titres dans l'image", () => {
    expect(pickCaptions({ ...info, subtitles: {} }, "fr")).toEqual({ tag: "en-orig", language: "en", automatic: true });
    expect(pickCaptions({ language: "en", automatic_captions: { fr: 1 } }, "fr")).toBeNull();
    expect(pickCaptions({ ...info, title: "Inception - Bande-annonce VOST" }, "fr")).toBeNull();
  });
  it("écrits à la main, ils perdent ce qui n'est pas dit : bruits, musique, nom de qui parle", () => {
    const raw = JSON.stringify({ events: ["BATMAN: Fear is a tool.", "♪ (TENSE MUSIC PLAYS) ♪", "SELINA KYLE: Who are\nyou? [SIGHS]", ">> Note: it is 9:30."].map((utf8, i) => ({ tStartMs: i * 1000, dDurationMs: 900, segs: [{ utf8 }] })) });
    expect(parseCaptions(raw, false).map(({ text }) => text)).toEqual(["Fear is a tool.", "Who are you?", "Note: it is 9:30."]);
  });
  it("les mots entendus se rassemblent par quatre au plus, coupés aux silences", () => {
    const raw = JSON.stringify({ events: [
      { tStartMs: 0, dDurationMs: 9000, segs: [["let", 0], [" me", 200], [" ask", 400], [" you", 600], [" something", 800]].map(([utf8, tOffsetMs]) => ({ utf8, tOffsetMs })) },
      { tStartMs: 900, segs: [{ utf8: "\n" }] },
      { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: "no" }] },
    ] });
    expect(parseCaptions(raw, true)).toEqual([
      { start: 0, end: 0.8, text: "let me ask you" }, { start: 0.8, end: 1.8, text: "something" }, { start: 5, end: 6, text: "no" },
    ]);
  });
});

describe("la réponse de l'IA", () => {
  const fragments = ["[MUSIQUE]", "I have a", "purpose.", "JOE: Okay."].map((text, i) => ({ start: i * 2, end: i * 2 + 1.5, text }));
  it("reprend l'heure des morceaux qu'elle cite, et ignore ce qui n'est pas une ligne", () => {
    expect(readReply("Voici :\n1-2|J'ai un but.\n3-3|D'accord.", fragments).cues).toEqual([
      { start: 2, end: 5.5, text: "J'ai un but." }, { start: 6, end: 7.5, text: "D'accord." },
    ]);
  });
  it("dit la part du texte qu'elle reprend : rien d'une réponse qui n'en cite aucun", () => {
    expect(readReply("1-2|a", fragments).share).toBeCloseTo(2 / 3);
    for (const reply of ["", "Je ne peux pas.", "1-9|a"]) expect(readReply(reply, fragments), reply).toEqual({ cues: [], share: 0 });
  });
  it("une ligne mal numérotée ne coûte pas les autres", () => {
    const talk = [0, 2, 4, 6].map((start) => ({ start, end: start + 1.5, text: "mot" }));
    const texts = (reply: string) => readReply(reply, talk).cues.map(({ start, text }) => [start, text]);
    // Deux personnes dans le même morceau, cité deux fois : une réplique, deux lignes.
    expect(texts("0-0|Ça va ?\n1-1|D'accord.\n1-1|Merci.\n2-3|On y va.")).toEqual([[0, "Ça va ?"], [2, "D'accord.\nMerci."], [4, "On y va."]]);
    // Elle empiète sur celle d'avant : raccourcie.
    expect(texts("0-1|Ça va ?\n1-2|Merci.")).toEqual([[0, "Ça va ?"], [4, "Merci."]]);
    // Elle revient en arrière, ou n'existe pas : écartée.
    expect(texts("1-2|Merci.\n0-0|Ça va ?\n3-9|Fin.\n3-3|On y va.")).toEqual([[2, "Merci."], [6, "On y va."]]);
  });
  it("à cheval sur un silence, se coupe à la fin de phrase : la suite se montrerait des secondes trop tôt", () => {
    const apart = [{ start: 6.6, end: 8.4, text: "When that light hits the sky," }, { start: 9, end: 10.3, text: "it's not just a call." }, { start: 12.8, end: 13.7, text: "It's a warning." }];
    expect(readReply("0-2|When that light hits the sky, / it's not just a call. It's a warning.", apart).cues).toEqual([
      { start: 6.6, end: 10.3, text: "When that light hits the sky,\nit's not just a call." }, { start: 12.8, end: 13.8, text: "It's a warning." },
    ]);
    // Traduite, la coupe reste au même endroit ; une seule phrase dite en deux fois reste entière.
    expect(readReply("0-2|Cette lumière dans le ciel n'est pas qu'un appel. / C'est un avertissement.", apart).cues).toMatchObject([{ start: 6.6 }, { start: 12.8, text: "C'est un avertissement." }]);
    expect(readReply("0-2|Cette lumière n'est pas un appel mais un avertissement.", apart).cues).toHaveLength(1);
  });
  it("trop longue pour l'écran, se montre en deux temps, coupée après une phrase", () => {
    const long = [{ start: 10, end: 16, text: "x y" }];
    const cues = readReply("0-0|You're my older brother and I love you. But don't ever take sides with anyone against the family again. Ever.", long).cues;
    expect(cues.map(({ text }) => text.replace("\n", " "))).toEqual(["You're my older brother and I love you.", "But don't ever take sides with anyone against the family again. Ever."]);
    expect(cues[0].end).toBe(cues[1].start);
    expect(cues[1].end).toBeCloseTo(16, 5);
  });
  it("tient en deux lignes", () => {
    const [{ text }] = readReply("1-3|Une phrase bien trop longue pour tenir sur une seule ligne au bas de l'écran.", fragments).cues;
    expect(text.split("\n")).toHaveLength(2);
  });
});
