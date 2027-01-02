import { ProviderError, kindOfStatus, replyOf, safeMessage, type TranslationCall, type TranslationProvider, type TranslationReply } from "./types";

/**
 * OpenRouter : une clé pour les modèles de tous les autres, par son API « chat completions » en `fetch` direct.
 * Documentation : https://openrouter.ai/docs/use-cases/usage-accounting (`usage.cost`, le montant facturé),
 * https://openrouter.ai/docs/use-cases/reasoning-tokens, https://openrouter.ai/docs/features/provider-routing.
 *
 * `reasoning.effort: "low"` : le plus bas que tous les modèles proposés acceptent (`none` est refusé par ceux
 * qui réfléchissent toujours). `provider.data_collection: "deny"` : seulement les hébergeurs qui ne gardent
 * pas le texte, comme `store: false` chez OpenAI. Avec un schéma, `require_parameters` écarte les hébergeurs
 * qui l'ignoreraient sans le dire.
 *
 * Une panne pendant la réponse arrive en **HTTP 200**, l'erreur dans le corps : les deux endroits sont lus.
 */
const URL = "https://openrouter.ai/api/v1/chat/completions";

interface ApiError {
  code?: number | string;
  message?: string;
  metadata?: { reasons?: unknown };
}
interface CompletionBody {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string | null; error?: ApiError }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
    /** Une clé du fournisseur lui-même, branchée chez OpenRouter : `cost` n'est alors que sa commission. */
    is_byok?: boolean;
    cost_details?: { upstream_inference_cost?: number | null };
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
  error?: ApiError;
}

export function openrouterProvider(apiKey: string, model: string, fetchImpl: typeof fetch = fetch): TranslationProvider {
  return {
    name: "openrouter",
    model,
    async complete(call: TranslationCall): Promise<TranslationReply> {
      const system = [call.system, ...call.stable].map((text, i, all) => ({
        type: "text",
        text,
        // Le point de cache explicite ne concerne que les modèles d'Anthropic ; les autres ont le leur.
        ...(call.cache && i === all.length - 1 && model.startsWith("anthropic/") ? { cache_control: { type: "ephemeral" } } : {}),
      }));
      let res: Response;
      try {
        res = await fetchImpl(URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: call.user },
            ],
            max_tokens: call.maxOutputTokens,
            reasoning: { effort: call.effort ?? "low", exclude: true },
            provider: { data_collection: "deny", ...(call.schema ? { require_parameters: true } : {}) },
            ...(call.schema ? { response_format: { type: "json_schema", json_schema: { name: call.schemaName, strict: true, schema: call.schema } } } : {}),
          }),
          signal: call.signal ? AbortSignal.any([call.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
        });
      } catch {
        throw new ProviderError("network", "réseau");
      }
      const body = (await res.json().catch(() => null)) as CompletionBody | null;
      const choice = body?.choices?.[0];
      const cached = body?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      const written = body?.usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
      const usage = {
        inputTokens: Math.max(0, (body?.usage?.prompt_tokens ?? 0) - cached - written),
        cacheWriteTokens: written,
        cacheReadTokens: cached,
        outputTokens: body?.usage?.completion_tokens ?? 0,
        ...(typeof body?.usage?.cost === "number" ? { cost: body.usage.cost + (body.usage.is_byok ? (body.usage.cost_details?.upstream_inference_cost ?? 0) : 0) } : {}),
      };
      const error = body?.error ?? choice?.error;
      if (!res.ok || error) {
        const status = res.ok ? Number(error?.code) || 502 : res.status;
        const billed = body?.usage ? usage : null;
        // Un texte que la modération arrête est un 403, comme une clé sans droits : ses raisons le distinguent.
        if (status === 403 && error?.metadata?.reasons) throw new ProviderError("refusal", "refus", billed);
        if (status === 402) throw new ProviderError("credit", "crédit épuisé", billed);
        throw new ProviderError(kindOfStatus(status), `erreur ${status}${error?.message ? ` (${safeMessage(error.message)})` : ""}`, billed);
      }
      if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) throw new ProviderError("refusal", "refus", usage);
      if (choice?.finish_reason === "length") throw new ProviderError("truncated", "réponse coupée", usage);
      return replyOf(call, choice?.message?.content ?? "", usage);
    },
  };
}
