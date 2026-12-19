import OpenAI from "openai";
import { normalizeProviderError } from "../errors";
import { logger } from "../../lib/logger";
import type { AIProviderAdapter, AIModelInfo, AIRequest, AIResponse, ResolvedAIConfig, TestDiagnostics, TestResult } from "../types";

const log = logger.child({ module: "ai:openai" });

/** Chat Completions adapter — the widest-compatibility OpenAI surface. */
function clientFor(config: ResolvedAIConfig): OpenAI {
  return new OpenAI({ apiKey: config.apiKey });
}

export const openaiAdapter: AIProviderAdapter = {
  name: "OPENAI",

  async generate(config, request: AIRequest): Promise<AIResponse> {
    const started = Date.now();
    // Proves which model actually leaves for the vendor. Never logs the key.
    log.info({ tag: "[OPENAI REQUEST]", model: config.model }, "sending request");
    try {
      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];
      if (request.system) messages.push({ role: "system", content: request.system });
      for (const m of request.messages) messages.push({ role: m.role, content: m.content });

      const response = await clientFor(config).chat.completions.create({
        model: config.model,
        messages,
        temperature: request.temperature,
        max_completion_tokens: request.maxTokens,
        // Native JSON mode. The caller's prompt says "JSON only", which OpenAI
        // requires whenever json_object is requested.
        ...(request.json ? { response_format: { type: "json_object" as const } } : {}),
      });

      return {
        text: response.choices[0]?.message?.content ?? "",
        provider: "OPENAI",
        model: response.model ?? config.model,
        usage: {
          inputTokens: response.usage?.prompt_tokens,
          outputTokens: response.usage?.completion_tokens,
        },
        requestId: response.id,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw normalizeProviderError(err, "OPENAI", config.model);
    }
  },

  /**
   * Two-phase test so "bad key" and "no credits" are never conflated:
   *   1. GET /models  — proves the key authenticates and shows model access.
   *                     Costs nothing, so it still succeeds with a zero balance.
   *   2. tiny completion — the only call that actually needs spendable quota.
   */
  async testConnection(config): Promise<TestResult> {
    const started = Date.now();
    const client = clientFor(config);
    const diagnostics: TestDiagnostics = {
      authentication: "unknown",
      modelAccess: "unknown",
      billing: "unknown",
      configuration: "pass", // OpenAI needs no extra config beyond a key
    };

    let modelListed: boolean | null = null;
    try {
      const page = await client.models.list();
      diagnostics.authentication = "pass";
      const ids = page.data.map((m) => m.id);
      modelListed = ids.includes(config.model);
      diagnostics.modelAccess = modelListed ? "pass" : "fail";
    } catch (err) {
      const e = normalizeProviderError(err, "OPENAI", config.model);
      diagnostics.authentication = e.code === "AI_PROVIDER_AUTH_ERROR" ? "fail" : "unknown";
      return {
        ok: false,
        provider: "OPENAI",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: e.providerMessage,
        httpStatus: e.status,
        diagnostics,
      };
    }

    // The key works; report a bad model without spending anything on it.
    if (modelListed === false) {
      return {
        ok: false,
        provider: "OPENAI",
        model: config.model,
        latencyMs: Date.now() - started,
        code: "AI_MODEL_NOT_FOUND",
        providerMessage: `Model "${config.model}" is not available to this account.`,
        diagnostics,
      };
    }

    try {
      await client.chat.completions.create({
        model: config.model,
        messages: [{ role: "user", content: "Reply with: ok" }],
        max_completion_tokens: 8,
      });
      diagnostics.billing = "pass";
      return {
        ok: true,
        provider: "OPENAI",
        model: config.model,
        latencyMs: Date.now() - started,
        diagnostics,
      };
    } catch (err) {
      const e = normalizeProviderError(err, "OPENAI", config.model);
      if (e.code === "AI_PROVIDER_CREDIT_ERROR" || e.code === "AI_PROVIDER_SPEND_LIMIT") {
        diagnostics.billing = "fail";
      }
      if (e.code === "AI_MODEL_NOT_FOUND") diagnostics.modelAccess = "fail";
      return {
        ok: false,
        provider: "OPENAI",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: e.providerMessage,
        httpStatus: e.status,
        diagnostics,
      };
    }
  },

  async listModels(apiKey: string): Promise<AIModelInfo[]> {
    try {
      const page = await new OpenAI({ apiKey }).models.list();
      // The account's model list includes embeddings, TTS, moderation, etc.
      // Keep the chat-capable families so the dropdown stays usable.
      return page.data
        .filter(
          (m) =>
            /^(gpt|o\d|chatgpt)/i.test(m.id) &&
            !/(embedding|audio|tts|whisper|image|moderation|realtime|transcribe)/i.test(m.id)
        )
        .map((m) => ({
          providerModelId: m.id,
          displayName: m.id,
          raw: m as unknown as Record<string, unknown>,
        }))
        .sort((a, b) => a.providerModelId.localeCompare(b.providerModelId));
    } catch (err) {
      throw normalizeProviderError(err, "OPENAI", "");
    }
  },
};
