import Anthropic from "@anthropic-ai/sdk";
import { normalizeProviderError } from "../errors";
import { logger } from "../../lib/logger";
import type { AIProviderAdapter, AIModelInfo, AIRequest, AIResponse, ResolvedAIConfig, TestDiagnostics, TestResult } from "../types";

/**
 * Anthropic Messages API adapter.
 *
 * The workspace header is sent ONLY when this provider's own config carries a
 * workspaceId. It is never invented, never defaulted, and never inherited from
 * environment variables or from another provider's settings — sending a wrong
 * workspace turns every call into a 404 "Workspace ... not found".
 *
 * Anthropic requires it exclusively for identity-linked keys; a classic
 * workspace-scoped key authenticates without it.
 */
const log = logger.child({ module: "ai:anthropic" });

function clientFor(config: ResolvedAIConfig): Anthropic {
  const workspaceId =
    typeof config.extra?.workspaceId === "string" ? config.extra.workspaceId.trim() : "";
  return new Anthropic({
    apiKey: config.apiKey,
    ...(workspaceId ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {}),
  });
}

export const anthropicAdapter: AIProviderAdapter = {
  name: "ANTHROPIC",

  async generate(config, request: AIRequest): Promise<AIResponse> {
    const started = Date.now();
    // Proves which model actually leaves for the vendor. Never logs the key.
    log.info({ tag: "[ANTHROPIC REQUEST]", model: config.model }, "sending request");
    try {
      // Anthropic has no JSON response_format; the caller's prompt already
      // demands JSON-only output and parsing is tolerant (see aiService).
      const response = await clientFor(config).messages.create({
        model: config.model,
        max_tokens: request.maxTokens ?? 1024,
        temperature: request.temperature,
        ...(request.system ? { system: request.system } : {}),
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
      });

      const block = response.content.find((b) => b.type === "text");
      const text = block && "text" in block ? block.text : "";

      return {
        text,
        provider: "ANTHROPIC",
        model: response.model ?? config.model,
        usage: {
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
        },
        requestId: (response as { _request_id?: string })._request_id,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw normalizeProviderError(err, "ANTHROPIC", config.model);
    }
  },

  /**
   * Two-phase test. GET /v1/models authenticates and lists model access without
   * spending anything; only then is a tiny completion attempted. Anthropic
   * surfaces workspace problems on both, which is what separates
   * "workspace missing/invalid" from "bad key" or "no credits".
   */
  async testConnection(config): Promise<TestResult> {
    const started = Date.now();
    const client = clientFor(config);
    const diagnostics: TestDiagnostics = {
      authentication: "unknown",
      modelAccess: "unknown",
      billing: "unknown",
      configuration: "unknown",
    };

    const fail = (e: ReturnType<typeof normalizeProviderError>): TestResult => {
      if (e.code === "AI_PROVIDER_WORKSPACE_ERROR" || e.code === "AI_PROVIDER_CONFIG_REQUIRED") {
        diagnostics.configuration = "fail";
      }
      if (e.code === "AI_PROVIDER_AUTH_ERROR") diagnostics.authentication = "fail";
      if (e.code === "AI_MODEL_NOT_FOUND") diagnostics.modelAccess = "fail";
      if (e.code === "AI_PROVIDER_CREDIT_ERROR" || e.code === "AI_PROVIDER_SPEND_LIMIT") {
        diagnostics.billing = "fail";
      }
      return {
        ok: false,
        provider: "ANTHROPIC",
        model: config.model,
        latencyMs: Date.now() - started,
        code: e.code,
        providerMessage: e.providerMessage,
        httpStatus: e.status,
        diagnostics,
      };
    };

    let modelListed: boolean | null = null;
    try {
      const page = await client.get<{ limit: number }, { data: { id: string }[] }>("/v1/models", {
        query: { limit: 100 },
      });
      diagnostics.authentication = "pass";
      diagnostics.configuration = "pass";
      const ids = (page.data ?? []).map((m) => m.id);
      modelListed = ids.includes(config.model);
      diagnostics.modelAccess = modelListed ? "pass" : "fail";
    } catch (err) {
      return fail(normalizeProviderError(err, "ANTHROPIC", config.model));
    }

    if (modelListed === false) {
      return {
        ok: false,
        provider: "ANTHROPIC",
        model: config.model,
        latencyMs: Date.now() - started,
        code: "AI_MODEL_NOT_FOUND",
        providerMessage: `Model "${config.model}" is not available to this account.`,
        diagnostics,
      };
    }

    try {
      await client.messages.create({
        model: config.model,
        max_tokens: 8,
        messages: [{ role: "user", content: "Reply with: ok" }],
      });
      diagnostics.billing = "pass";
      return {
        ok: true,
        provider: "ANTHROPIC",
        model: config.model,
        latencyMs: Date.now() - started,
        diagnostics,
      };
    } catch (err) {
      return fail(normalizeProviderError(err, "ANTHROPIC", config.model));
    }
  },

  async listModels(apiKey: string): Promise<AIModelInfo[]> {
    try {
      // The pinned SDK (0.32.x) predates the typed `client.models` resource, so
      // this uses the SDK's own generic request method rather than raw fetch —
      // same auth, retries and error classes as every other call here.
      const page = await new Anthropic({ apiKey }).get<
        { limit: number },
        { data: { id: string }[] }
      >("/v1/models", { query: { limit: 100 } });
      return (page.data ?? []).map((m) => {
        const raw = m as unknown as Record<string, unknown>;
        return {
          providerModelId: m.id,
          displayName: typeof raw.display_name === "string" ? raw.display_name : m.id,
          raw,
        };
      });
    } catch (err) {
      throw normalizeProviderError(err, "ANTHROPIC", "");
    }
  },
};
