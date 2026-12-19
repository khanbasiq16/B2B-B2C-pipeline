import { normalizeProviderError } from "../errors";
import { logger } from "../../lib/logger";
import { env } from "../../lib/env";
import { defaultLocalBaseUrl, localInferenceGate } from "../localRuntime";
import type {
  AIModelInfo,
  AIProviderAdapter,
  AIRequest,
  AIResponse,
  ResolvedAIConfig,
  TestDiagnostics,
  TestResult,
} from "../types";

/**
 * Ollama runs models on hardware you control, so there is no API key and no
 * per-request billing. It exposes its own REST API (/api/chat, /api/tags)
 * rather than an OpenAI-shaped one, hence a dedicated adapter.
 *
 * The default base URL is only a suggestion: inside Docker, "localhost" is the
 * container itself, so the admin usually needs host.docker.internal or a LAN
 * address. That is why the base URL is always configurable.
 */

const log = logger.child({ module: "ai:ollama" });

function baseUrlFor(config: ResolvedAIConfig): string {
  const configured = typeof config.extra?.baseUrl === "string" ? config.extra.baseUrl.trim() : "";
  // Falls back to the service name inside Docker, never to localhost, which
  // inside a container resolves to the container itself.
  const url = configured || defaultLocalBaseUrl();
  if (!url) throw new Error("Ollama requires a base URL, e.g. http://ollama:11434");
  return url.replace(/\/+$/, "");
}

async function ollamaFetch(
  config: ResolvedAIConfig,
  path: string,
  init?: RequestInit
): Promise<unknown> {
  const controller = new AbortController();
  // Local inference is much slower than a hosted API, especially on CPU.
  const timer = setTimeout(() => controller.abort(), env.LOCAL_LLM_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrlFor(config)}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(text || res.statusText) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  } finally {
    clearTimeout(timer);
  }
}

export const ollamaAdapter: AIProviderAdapter = {
  name: "OLLAMA",

  async generate(config, request: AIRequest): Promise<AIResponse> {
    const started = Date.now();
    log.info({ tag: "[OLLAMA REQUEST]", model: config.model }, "sending request");
    try {
      const messages = [
        ...(request.system ? [{ role: "system", content: request.system }] : []),
        ...request.messages.map((m) => ({ role: m.role, content: m.content })),
      ];

      const body = await localInferenceGate.run(() =>
        ollamaFetch(config, "/api/chat", {
        method: "POST",
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: false,
          keep_alive: env.LOCAL_LLM_KEEP_ALIVE,
          ...(request.json ? { format: "json" } : {}),
          options: {
            num_ctx: env.LOCAL_LLM_NUM_CTX,
            ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
            ...(request.maxTokens !== undefined ? { num_predict: request.maxTokens } : {}),
            ...(env.LOCAL_LLM_NUM_THREAD > 0 ? { num_thread: env.LOCAL_LLM_NUM_THREAD } : {}),
          },
        }),
        })
      );

      const parsed = body as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };

      return {
        text: parsed.message?.content ?? "",
        provider: "OLLAMA",
        model: config.model,
        usage: {
          inputTokens: parsed.prompt_eval_count,
          outputTokens: parsed.eval_count,
        },
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw normalizeProviderError(err, "OLLAMA", config.model);
    }
  },

  async testConnection(config): Promise<TestResult> {
    const started = Date.now();
    const diagnostics: TestDiagnostics = {
      // A local runtime has no key to authenticate and nothing to bill.
      authentication: "pass",
      modelAccess: "unknown",
      billing: "pass",
      configuration: "unknown",
    };

    let installed: string[];
    try {
      const models = await ollamaAdapter.listModels("", config);
      installed = models.map((m) => m.providerModelId);
      diagnostics.configuration = "pass";
      diagnostics.modelAccess = installed.includes(config.model) ? "pass" : "fail";
    } catch (err) {
      const e = normalizeProviderError(err, "OLLAMA", config.model);
      diagnostics.configuration = "fail";
      diagnostics.authentication = "unknown";
      diagnostics.billing = "unknown";
      return {
        ok: false,
        provider: "OLLAMA",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: `Could not reach Ollama at ${
          typeof config.extra?.baseUrl === "string" ? config.extra.baseUrl : "the configured URL"
        }: ${e.providerMessage}`,
        httpStatus: e.status,
        diagnostics,
      };
    }

    if (!installed.includes(config.model)) {
      return {
        ok: false,
        provider: "OLLAMA",
        model: config.model,
        latencyMs: Date.now() - started,
        code: "AI_MODEL_NOT_FOUND",
        providerMessage:
          installed.length > 0
            ? `Model "${config.model}" is not installed. Available: ${installed.slice(0, 8).join(", ")}`
            : `Model "${config.model}" is not installed and this Ollama instance has no models. Pull one with: ollama pull ${config.model}`,
        diagnostics,
      };
    }

    try {
      await ollamaAdapter.generate(config, {
        model: config.model,
        maxTokens: 8,
        messages: [{ role: "user", content: "Reply with: ok" }],
      });
      return {
        ok: true,
        provider: "OLLAMA",
        model: config.model,
        latencyMs: Date.now() - started,
        diagnostics,
      };
    } catch (err) {
      const e = normalizeProviderError(err, "OLLAMA", config.model);
      return {
        ok: false,
        provider: "OLLAMA",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: e.providerMessage,
        httpStatus: e.status,
        diagnostics,
      };
    }
  },

  /** Models actually pulled onto the connected instance — never a static list. */
  async listModels(_apiKey: string, config?: ResolvedAIConfig): Promise<AIModelInfo[]> {
    const resolved: ResolvedAIConfig = config ?? {
      provider: "OLLAMA",
      apiKey: "",
      model: "",
      extra: null,
    };
    try {
      const body = (await ollamaFetch(resolved, "/api/tags")) as {
        models?: { name?: string; model?: string; details?: Record<string, unknown>; size?: number }[];
      };
      return (body.models ?? []).map((m) => {
        const id = m.model ?? m.name ?? "";
        return {
          providerModelId: id,
          displayName: id,
          // Local inference has no per-token price at all.
          isFree: true,
          promptCostPerMTok: 0,
          completionCostPerMTok: 0,
          raw: { ...m } as Record<string, unknown>,
        };
      });
    } catch (err) {
      throw normalizeProviderError(err, "OLLAMA", "");
    }
  },
};
