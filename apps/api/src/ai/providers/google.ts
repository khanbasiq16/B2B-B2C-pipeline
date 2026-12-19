import { GoogleGenAI } from "@google/genai";
import { normalizeProviderError } from "../errors";
import { logger } from "../../lib/logger";
import type { AIProviderAdapter, AIModelInfo, AIRequest, AIResponse, ResolvedAIConfig, TestDiagnostics, TestResult } from "../types";

const log = logger.child({ module: "ai:google" });

/** Google Gemini adapter (@google/genai). */
function clientFor(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}

/** Gemini uses `model`/`user` roles and a `parts` array rather than plain strings. */
function toContents(request: AIRequest) {
  return request.messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
}

export const googleAdapter: AIProviderAdapter = {
  name: "GOOGLE",

  async generate(config, request: AIRequest): Promise<AIResponse> {
    const started = Date.now();
    // Proves which model actually leaves for the vendor. Never logs the key.
    log.info({ tag: "[GOOGLE REQUEST]", model: config.model }, "sending request");
    try {
      const response = await clientFor(config.apiKey).models.generateContent({
        model: config.model,
        contents: toContents(request),
        config: {
          ...(request.system ? { systemInstruction: request.system } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
          // Gemini's native JSON mode; keeps parsing deterministic.
          ...(request.json ? { responseMimeType: "application/json" } : {}),
        },
      });

      return {
        text: response.text ?? "",
        provider: "GOOGLE",
        model: config.model,
        usage: {
          inputTokens: response.usageMetadata?.promptTokenCount,
          outputTokens: response.usageMetadata?.candidatesTokenCount,
        },
        requestId: response.responseId,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw normalizeProviderError(err, "GOOGLE", config.model);
    }
  },

  /** Two-phase test: list models (free, proves the key) then a tiny generation. */
  async testConnection(config): Promise<TestResult> {
    const started = Date.now();
    const diagnostics: TestDiagnostics = {
      authentication: "unknown",
      modelAccess: "unknown",
      billing: "unknown",
      configuration: "pass", // Gemini needs no extra config beyond a key
    };

    const fail = (e: ReturnType<typeof normalizeProviderError>): TestResult => {
      if (e.code === "AI_PROVIDER_AUTH_ERROR") diagnostics.authentication = "fail";
      if (e.code === "AI_MODEL_NOT_FOUND") diagnostics.modelAccess = "fail";
      if (e.code === "AI_PROVIDER_CREDIT_ERROR" || e.code === "AI_PROVIDER_SPEND_LIMIT") {
        diagnostics.billing = "fail";
      }
      return {
        ok: false,
        provider: "GOOGLE",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: e.providerMessage,
        httpStatus: e.status,
        diagnostics,
      };
    };

    try {
      const models = await googleAdapter.listModels(config.apiKey);
      const ids = models.map((m) => m.providerModelId);
      diagnostics.authentication = "pass";
      diagnostics.modelAccess = ids.includes(config.model) ? "pass" : "fail";
      if (!ids.includes(config.model)) {
        return {
          ok: false,
          provider: "GOOGLE",
          model: config.model,
          latencyMs: Date.now() - started,
          code: "AI_MODEL_NOT_FOUND",
          providerMessage: `Model "${config.model}" is not available to this account.`,
          diagnostics,
        };
      }
    } catch (err) {
      return fail(normalizeProviderError(err, "GOOGLE", config.model));
    }

    try {
      await clientFor(config.apiKey).models.generateContent({
        model: config.model,
        contents: [{ role: "user", parts: [{ text: "Reply with: ok" }] }],
        config: { maxOutputTokens: 8 },
      });
      diagnostics.billing = "pass";
      return {
        ok: true,
        provider: "GOOGLE",
        model: config.model,
        latencyMs: Date.now() - started,
        diagnostics,
      };
    } catch (err) {
      return fail(normalizeProviderError(err, "GOOGLE", config.model));
    }
  },

  async listModels(apiKey: string): Promise<AIModelInfo[]> {
    try {
      const page = await clientFor(apiKey).models.list();
      const ids: AIModelInfo[] = [];
      for await (const model of page) {
        const name = model.name ?? "";
        // API returns fully-qualified names like "models/gemini-2.5-pro".
        const id = name.startsWith("models/") ? name.slice("models/".length) : name;
        const supportsGenerate = model.supportedActions?.includes("generateContent") ?? true;
        if (id && supportsGenerate && !/embedding|aqa|imagen|veo/i.test(id)) {
          ids.push({
            providerModelId: id,
            displayName: model.displayName ?? id,
            contextWindow: model.inputTokenLimit ?? null,
            maxOutputTokens: model.outputTokenLimit ?? null,
            raw: { ...model } as Record<string, unknown>,
          });
        }
      }
      return ids.sort((a, b) => a.providerModelId.localeCompare(b.providerModelId));
    } catch (err) {
      throw normalizeProviderError(err, "GOOGLE", "");
    }
  },
};
