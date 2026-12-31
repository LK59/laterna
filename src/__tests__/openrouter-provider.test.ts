import { describe, expect, it, vi } from "vitest";
import { openrouterProvider } from "@/lib/subtitleGen/providers/openrouter";

const reply = (body: object, status = 200) => vi.fn(async () => Response.json(body, { status }));
const CALL = { system: "Consignes", stable: ["Fiche"], cache: true, user: "0|Hi.", schemaName: "lignes", maxOutputTokens: 500 };
const DONE = {
  choices: [{ message: { content: "0|Salut." }, finish_reason: "stop" }],
  usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.002, prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 } },
};
const complete = (fetchImpl: ReturnType<typeof reply>, call: object = {}, model = "openai/gpt-6-luna") => openrouterProvider("clé", model, fetchImpl).complete({ ...CALL, ...call });

describe("OpenRouter (§140)", () => {
  it("compte ce qu'il dit avoir facturé, et refuse les hébergeurs qui gardent le texte", async () => {
    const send = reply(DONE);
    const answer = await complete(send);
    expect(answer.text).toBe("0|Salut.");
    expect(answer.usage).toEqual({ inputTokens: 60, cacheWriteTokens: 10, cacheReadTokens: 30, outputTokens: 20, cost: 0.002 });
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({ provider: { data_collection: "deny" }, reasoning: { effort: "low", exclude: true }, max_tokens: 500 });
    expect(JSON.stringify(sent)).not.toContain("cache_control");
    // Le texte de la vidéo reste dans le message, jamais dans les consignes.
    expect(JSON.stringify(sent.messages[0])).not.toContain("Hi.");
  });
  it("ne pose un point de cache que pour Claude, et exige un hébergeur qui suit le schéma", async () => {
    const send = reply({ ...DONE, choices: [{ message: { content: "{}" }, finish_reason: "stop" }] });
    await complete(send, { schema: { type: "object" } }, "anthropic/claude-haiku-5.5");
    const sent = JSON.parse(String((send.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.messages[0].content.map((part: object) => "cache_control" in part)).toEqual([false, true]);
    expect(sent.provider.require_parameters).toBe(true);
    expect(sent.response_format.json_schema).toMatchObject({ name: "lignes", strict: true });
  });
  it("avec une clé du fournisseur branchée chez lui, ajoute ce que ce fournisseur facture", async () => {
    const answer = await complete(reply({ ...DONE, usage: { ...DONE.usage, cost: 0.0001, is_byok: true, cost_details: { upstream_inference_cost: 0.002 } } }));
    expect(answer.usage).toMatchObject({ cost: expect.closeTo(0.0021, 10) });
  });
  it.each([
    ["credit", 402, { error: { code: 402, message: "no credits" } }],
    ["auth", 401, { error: { code: 401 } }],
    ["refusal", 403, { error: { code: 403, metadata: { reasons: ["violence"] } } }],
    ["rate", 429, { error: { code: 429 } }],
    // Une panne en cours de réponse : HTTP 200, l'erreur dans le corps.
    ["server", 200, { error: { code: 502, message: "down" } }],
    ["server", 200, { choices: [{ error: { code: 503 }, finish_reason: "error" }] }],
    ["truncated", 200, { choices: [{ message: { content: "0|" }, finish_reason: "length" }] }],
    ["refusal", 200, { choices: [{ message: { content: "" }, finish_reason: "content_filter" }] }],
  ])("dit l'échec tel qu'il est : %s (%i)", async (kind, status, body) => {
    await expect(complete(reply(body, status))).rejects.toMatchObject({ kind });
  });
});
