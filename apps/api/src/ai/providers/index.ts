import { PROVIDER_CATALOG } from "../catalog";
import type { AIProviderAdapter, AIProviderName } from "../types";
import { anthropicAdapter } from "./anthropic";
import { googleAdapter } from "./google";
import { ollamaAdapter } from "./ollama";
import { openaiAdapter } from "./openai";
import { createOpenAICompatibleAdapter } from "./openaiCompatible";

/**
 * The provider registry: the single place a provider name becomes an
 * implementation. Adding a twelfth vendor means adding one catalog entry and
 * (usually) nothing else — every OpenAI-shaped API reuses one adapter, so
 * business logic never changes.
 */
const REGISTRY = new Map<AIProviderName, AIProviderAdapter>();

for (const definition of Object.values(PROVIDER_CATALOG)) {
  switch (definition.kind) {
    case "openai":
      REGISTRY.set(definition.id, openaiAdapter);
      break;
    case "anthropic":
      REGISTRY.set(definition.id, anthropicAdapter);
      break;
    case "google":
      REGISTRY.set(definition.id, googleAdapter);
      break;
    case "ollama":
      REGISTRY.set(definition.id, ollamaAdapter);
      break;
    case "openai-compatible":
      REGISTRY.set(definition.id, createOpenAICompatibleAdapter(definition.id));
      break;
  }
}

export function getAIProvider(provider: AIProviderName): AIProviderAdapter {
  const adapter = REGISTRY.get(provider);
  if (!adapter) throw new Error(`Unsupported AI provider: ${provider}`);
  return adapter;
}

export function isProviderSupported(provider: string): provider is AIProviderName {
  return REGISTRY.has(provider as AIProviderName);
}
