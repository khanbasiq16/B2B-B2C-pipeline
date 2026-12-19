import OpenAI from "openai";
import { normalizeProviderError } from "../errors";
import { logger } from "../../lib/logger";
import { PROVIDER_CATALOG } from "../catalog";
import type {
  AIModelInfo,
  AIProviderAdapter,
  AIProviderName,
  AIRequest,
  AIResponse,
  ResolvedAIConfig,
  TestDiagnostics,
  TestResult,
} from "../types";

/**
 * One implementation for every vendor that speaks the OpenAI chat-completions
 * API — DeepSeek, Groq, OpenRouter, Together, Mistral, xAI and any custom
 * endpoint. Only the base URL, auth headers and model-metadata shape differ,
 * and those are parameters rather than forks of the request logic.
 */

function baseUrlFor(config: ResolvedAIConfig): string {
  const configured = typeof config.extra?.baseUrl === "string" ? config.extra.baseUrl.trim() : "";
  const fallback = PROVIDER_CATALOG[config.provider].defaultBaseUrl ?? "";
  const url = configured || fallback;
  if (!url) {
    throw new Error(`${config.provider} requires a base URL — set it on the provider configuration.`);
  }
  return url.replace(/\/+$/, "");
}

/**
 * OpenRouter asks integrators to identify themselves; these values are public
 * attribution, never secrets. Other providers need no extra headers.
 */
function extraHeadersFor(config: ResolvedAIConfig): Record<string, string> {
  const headers: Record<string, string> = {};
  if (config.provider === "OPENROUTER") {
    headers["HTTP-Referer"] = "https://github.com/b2b-leadgen-pipeline";
    headers["X-Title"] = "B2B Lead Gen Pipeline";
  }
  const custom = config.extra?.headers;
  if (custom && typeof custom === "object") {
    for (const [key, value] of Object.entries(custom as Record<string, unknown>)) {
      if (typeof value === "string") headers[key] = value;
    }
  }
  return headers;
}

function clientFor(config: ResolvedAIConfig): OpenAI {
  return new OpenAI({
    // Some compatible endpoints (and Ollama) accept any non-empty key.
    apiKey: config.apiKey || "not-required",
    baseURL: baseUrlFor(config),
    defaultHeaders: extraHeadersFor(config),
  });
}

/** Reads pricing only when the provider actually reports it. Never guesses. */
function pricingFrom(raw: Record<string, unknown>): Partial<AIModelInfo> {
  const pricing = raw.pricing as Record<string, unknown> | undefined;
  if (!pricing) return {};

  // OpenRouter quotes cost per token as a decimal string, e.g. 0.0000004.
  const prompt = Number(pricing.prompt);
  const completion = Number(pricing.completion);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return {};

  const promptPerM = prompt * 1_000_000;
  const completionPerM = completion * 1_000_000;
  return {
    promptCostPerMTok: promptPerM,
    completionCostPerMTok: completionPerM,
    // Free is asserted only when the provider itself reports zero on both.
    isFree: promptPerM === 0 && completionPerM === 0,
  };
}

function capabilitiesFrom(raw: Record<string, unknown>): Partial<AIModelInfo> {
  const out: Partial<AIModelInfo> = {};

  const ctx =
    raw.context_length ??
    raw.context_window ??
    (raw as { max_context_length?: number }).max_context_length;
  if (typeof ctx === "number") out.contextWindow = ctx;

  const arch = raw.architecture as Record<string, unknown> | undefined;
  const modalities = arch?.input_modalities;
  if (Array.isArray(modalities)) out.supportsVision = modalities.includes("image");

  const params = raw.supported_parameters;
  if (Array.isArray(params)) {
    out.supportsTools = params.includes("tools");
    out.supportsJson = params.includes("response_format");
  }
  return out;
}

export function createOpenAICompatibleAdapter(provider: AIProviderName): AIProviderAdapter {
  const label = PROVIDER_CATALOG[provider].label;
  const log = logger.child({ module: `ai:${provider.toLowerCase()}` });

  return {
    name: provider,

    async generate(config, request: AIRequest): Promise<AIResponse> {
      const started = Date.now();
      log.info({ tag: `[${provider} REQUEST]`, model: config.model }, "sending request");
      try {
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
        if (request.system) messages.push({ role: "system", content: request.system });
        for (const m of request.messages) messages.push({ role: m.role, content: m.content });

        const response = await clientFor(config).chat.completions.create({
          model: config.model,
          messages,
          temperature: request.temperature,
          max_completion_tokens: request.maxTokens,
          ...(request.json ? { response_format: { type: "json_object" as const } } : {}),
        });

        return {
          text: response.choices[0]?.message?.content ?? "",
          provider,
          model: response.model ?? config.model,
          usage: {
            inputTokens: response.usage?.prompt_tokens,
            outputTokens: response.usage?.completion_tokens,
          },
          requestId: response.id,
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        throw normalizeProviderError(err, provider, config.model);
      }
    },

    /** Free auth probe (list models) before anything billable. */
    async testConnection(config): Promise<TestResult> {
      const started = Date.now();
      const diagnostics: TestDiagnostics = {
        authentication: "unknown",
        modelAccess: "unknown",
        billing: "unknown",
        configuration: "pass",
      };

      const fail = (e: ReturnType<typeof normalizeProviderError>): TestResult => {
        if (e.code === "AI_PROVIDER_AUTH_ERROR") diagnostics.authentication = "fail";
        if (e.code === "AI_MODEL_NOT_FOUND") diagnostics.modelAccess = "fail";
        if (e.code === "AI_PROVIDER_CREDIT_ERROR" || e.code === "AI_PROVIDER_SPEND_LIMIT") {
          diagnostics.billing = "fail";
        }
        if (e.code === "AI_PROVIDER_NETWORK_ERROR") diagnostics.configuration = "fail";
        return {
          ok: false,
          provider,
          model: config.model,
          latencyMs: Date.now() - started,
          code: e.code,
          providerMessage: e.providerMessage,
          httpStatus: e.status,
          diagnostics,
        };
      };

      let listed: string[] | null = null;
      try {
        const models = await createOpenAICompatibleAdapter(provider).listModels(config.apiKey, config);
        listed = models.map((m) => m.providerModelId);
        diagnostics.authentication = "pass";
        diagnostics.modelAccess = listed.includes(config.model) ? "pass" : "fail";
      } catch (err) {
        // Discovery is not universally available on custom endpoints. Only a
        // hard auth/network failure is conclusive here; anything else falls
        // through to the live call rather than reporting a false failure.
        const e = normalizeProviderError(err, provider, config.model);
        if (e.code === "AI_PROVIDER_AUTH_ERROR" || e.code === "AI_PROVIDER_NETWORK_ERROR") {
          return fail(e);
        }
      }

      if (listed && !listed.includes(config.model)) {
        return {
          ok: false,
          provider,
          model: config.model,
          latencyMs: Date.now() - started,
          code: "AI_MODEL_NOT_FOUND",
          providerMessage: `Model "${config.model}" is not available on ${label} with this key.`,
          diagnostics,
        };
      }

      try {
        await clientFor(config).chat.completions.create({
          model: config.model,
          messages: [{ role: "user", content: "Reply with: ok" }],
          max_completion_tokens: 8,
        });
        diagnostics.authentication = "pass";
        diagnostics.billing = "pass";
        if (diagnostics.modelAccess === "unknown") diagnostics.modelAccess = "pass";
        return {
          ok: true,
          provider,
          model: config.model,
          latencyMs: Date.now() - started,
          diagnostics,
        };
      } catch (err) {
        return fail(normalizeProviderError(err, provider, config.model));
      }
    },

    async listModels(apiKey: string, config?: ResolvedAIConfig): Promise<AIModelInfo[]> {
      const resolved: ResolvedAIConfig = config ?? {
        provider,
        apiKey,
        model: "",
        extra: null,
      };
      try {
        const page = await clientFor({ ...resolved, apiKey }).models.list();
        return page.data.map((m) => {
          const raw = m as unknown as Record<string, unknown>;
          return {
            providerModelId: m.id,
            displayName: typeof raw.name === "string" ? raw.name : m.id,
            ...capabilitiesFrom(raw),
            ...pricingFrom(raw),
            raw,
          };
        });
      } catch (err) {
        throw normalizeProviderError(err, provider, "");
      }
    },
  };
}
