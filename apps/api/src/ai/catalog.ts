import type { AIProviderName } from "./types";

/**
 * Static facts about each provider — what it is called, how it authenticates,
 * and where its API lives. Deliberately contains NO pricing and NO model list:
 * both change constantly and are discovered from the provider at runtime.
 */
export interface ProviderDefinition {
  id: AIProviderName;
  label: string;
  /** Which adapter implementation handles it. */
  kind: "openai" | "openai-compatible" | "anthropic" | "google" | "ollama";
  /** Default API base. Editable for self-hosted/compatible endpoints. */
  defaultBaseUrl: string | null;
  /** False for local runtimes like Ollama that need no key. */
  requiresApiKey: boolean;
  /** True when the admin must supply the base URL themselves. */
  requiresBaseUrl: boolean;
  /** Provider exposes a models endpoint we can list. */
  supportsModelDiscovery: boolean;
  /** Where the admin gets a key — shown in the connect dialog. */
  apiKeyUrl: string | null;
  description: string;
}

export const PROVIDER_CATALOG: Record<AIProviderName, ProviderDefinition> = {
  OPENAI: {
    id: "OPENAI", label: "OpenAI", kind: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://platform.openai.com/api-keys",
    description: "GPT models from OpenAI.",
  },
  ANTHROPIC: {
    id: "ANTHROPIC", label: "Anthropic", kind: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://console.anthropic.com/settings/keys",
    description: "Claude models from Anthropic.",
  },
  GOOGLE: {
    id: "GOOGLE", label: "Google Gemini", kind: "google",
    defaultBaseUrl: null,
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://aistudio.google.com/apikey",
    description: "Gemini models via Google AI Studio.",
  },
  DEEPSEEK: {
    id: "DEEPSEEK", label: "DeepSeek", kind: "openai-compatible",
    defaultBaseUrl: "https://api.deepseek.com",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://platform.deepseek.com/api_keys",
    description: "DeepSeek chat and reasoning models.",
  },
  GROQ: {
    id: "GROQ", label: "Groq", kind: "openai-compatible",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://console.groq.com/keys",
    description: "Open models served on Groq's low-latency hardware.",
  },
  OPENROUTER: {
    id: "OPENROUTER", label: "OpenRouter", kind: "openai-compatible",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://openrouter.ai/keys",
    description: "One key, many providers. Returns live pricing metadata.",
  },
  TOGETHER: {
    id: "TOGETHER", label: "Together AI", kind: "openai-compatible",
    defaultBaseUrl: "https://api.together.xyz/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://api.together.ai/settings/api-keys",
    description: "Hosted open-source models.",
  },
  MISTRAL: {
    id: "MISTRAL", label: "Mistral", kind: "openai-compatible",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://console.mistral.ai/api-keys",
    description: "Mistral's hosted models.",
  },
  XAI: {
    id: "XAI", label: "xAI", kind: "openai-compatible",
    defaultBaseUrl: "https://api.x.ai/v1",
    requiresApiKey: true, requiresBaseUrl: false, supportsModelDiscovery: true,
    apiKeyUrl: "https://console.x.ai",
    description: "Grok models from xAI.",
  },
  OLLAMA: {
    id: "OLLAMA", label: "Ollama", kind: "ollama",
    // Only a starting suggestion: inside Docker, localhost is the container.
    defaultBaseUrl: "http://localhost:11434",
    requiresApiKey: false, requiresBaseUrl: true, supportsModelDiscovery: true,
    apiKeyUrl: null,
    description: "Models running locally or on a host you control. No per-request billing.",
  },
  OPENAI_COMPATIBLE: {
    id: "OPENAI_COMPATIBLE", label: "Custom OpenAI-Compatible", kind: "openai-compatible",
    defaultBaseUrl: null,
    requiresApiKey: false, requiresBaseUrl: true, supportsModelDiscovery: true,
    apiKeyUrl: null,
    description: "Any endpoint that speaks the OpenAI chat-completions API.",
  },
};

export const ALL_PROVIDERS = Object.keys(PROVIDER_CATALOG) as AIProviderName[];
