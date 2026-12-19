import { PROVIDER_CATALOG } from "./catalog";
import { getAIProvider } from "./providers";
import type { AIModelInfo, AIProviderName, PricingTier, ResolvedAIConfig } from "./types";

/**
 * Models come from the provider, not from this file.
 *
 * There is deliberately no hardcoded model list here: every provider in the
 * catalog exposes a discovery endpoint, and the admin can always type a custom
 * model ID. That keeps newly released models usable without a code change, and
 * stops the app asserting that a model exists when the account cannot see it.
 */
export async function fetchLiveModels(
  provider: AIProviderName,
  apiKey: string,
  config?: ResolvedAIConfig
): Promise<AIModelInfo[]> {
  const resolved: ResolvedAIConfig =
    config ?? { provider, apiKey, model: "", extra: null };
  return getAIProvider(provider).listModels(apiKey, resolved);
}

/**
 * Sanity check that a model ID plausibly belongs to the provider it was saved
 * against, so an OpenAI ID pasted into Anthropic fails loudly at save time
 * rather than as a confusing runtime "model not found".
 *
 * Aggregators and custom endpoints host models from every vendor, so they
 * accept anything — the provider itself is the authority there.
 */
const MODEL_PREFIXES: Partial<Record<AIProviderName, RegExp>> = {
  OPENAI: /^(gpt|o\d|chatgpt|ft:)/i,
  ANTHROPIC: /^claude/i,
  GOOGLE: /^(gemini|models\/gemini)/i,
  DEEPSEEK: /^deepseek/i,
  MISTRAL: /^(mistral|magistral|ministral|codestral|devstral|pixtral|open-mistral|open-mixtral)/i,
  XAI: /^grok/i,
};

export function modelLooksValidFor(provider: AIProviderName, model: string): boolean {
  const pattern = MODEL_PREFIXES[provider];
  if (!pattern) return model.trim().length > 0;
  return pattern.test(model.trim());
}

/**
 * Classifies cost from provider-reported numbers ONLY. When the provider says
 * nothing about price, the answer is UNKNOWN — never an optimistic guess.
 */
export function pricingTierOf(
  provider: AIProviderName,
  model: Pick<AIModelInfo, "promptCostPerMTok" | "completionCostPerMTok" | "isFree">
): PricingTier {
  // Locally hosted inference has no per-request price by definition.
  if (PROVIDER_CATALOG[provider].kind === "ollama") return "LOCAL";

  if (model.isFree === true) return "FREE";

  const prompt = model.promptCostPerMTok;
  const completion = model.completionCostPerMTok;
  if (typeof prompt !== "number" || typeof completion !== "number") return "UNKNOWN";

  if (prompt === 0 && completion === 0) return "FREE";
  // Under $1 per million tokens on both sides reads as low cost.
  if (prompt < 1 && completion < 1) return "LOW_COST";
  return "PAID";
}

export const PRICING_TIER_LABELS: Record<PricingTier, string> = {
  FREE: "Free",
  LOW_COST: "Low cost",
  PAID: "Paid",
  LOCAL: "Local",
  UNKNOWN: "Pricing unknown",
};
