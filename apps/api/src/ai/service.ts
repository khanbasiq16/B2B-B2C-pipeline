import { db } from "../db/client";
import { aiUsageEvents } from "../db/schema";
import { logger } from "../lib/logger";
import { getAIProvider } from "./providers";
import { resolveRouting, type RoutedModel } from "./routing";
import {
  AIProviderError,
  type AIFeatureKey,
  type AIResponse,
  type AIRequest,
} from "./types";

const log = logger.child({ module: "ai:service" });

/**
 * The one entry point every AI feature calls. Business logic never names a
 * vendor: it says which feature it is, and the service resolves routing,
 * executes, falls back when a provider genuinely cannot serve the request,
 * and records what actually happened.
 */

/** Who is asking, so routing and the usage log know the context. */
export interface AICallContext {
  feature: AIFeatureKey;
  leadId?: string | null;
  campaignId?: string | null;
  campaignRunId?: string | null;
}

/** The prompt itself. `model` is chosen by routing, never by the caller. */
export type AIGenerateRequest = Omit<AIRequest, "model">;

export interface GenerateResult extends AIResponse {
  /** True when the primary model failed and a later step answered. */
  fallbackUsed: boolean;
  /** Human-readable identity of whatever produced this, for the UI. */
  servedBy: string;
}

/**
 * Only genuine provider-availability problems justify trying another model.
 * A malformed prompt or a business-rule rejection would fail identically
 * everywhere, so retrying it just burns quota on every provider in the chain.
 */
const FALLBACK_WORTHY = new Set([
  "AI_PROVIDER_CREDIT_ERROR",
  "AI_PROVIDER_SPEND_LIMIT",
  "AI_PROVIDER_RATE_LIMIT",
  "AI_PROVIDER_TIMEOUT",
  "AI_PROVIDER_NETWORK_ERROR",
  "AI_PROVIDER_UNAVAILABLE",
  "AI_MODEL_NOT_FOUND",
  "AI_PROVIDER_WORKSPACE_ERROR",
  "AI_PROVIDER_CONFIG_REQUIRED",
  "AI_PROVIDER_AUTH_ERROR",
]);

/** Maps a routing feature onto the enum the usage log stores. */
function usageFeature(feature: AIFeatureKey) {
  return feature as "LEAD_QUALIFICATION" | "EMAIL_GENERATION" | "LEAD_ANALYSIS" | "LEAD_SCORING" | "GENERAL_AI";
}

async function recordUsage(input: {
  step: RoutedModel;
  feature: AIFeatureKey;
  success: boolean;
  attempt: number;
  fallbackUsed: boolean;
  latencyMs: number;
  errorCode?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  leadId?: string | null;
  campaignId?: string | null;
  campaignRunId?: string | null;
}) {
  try {
    await db.insert(aiUsageEvents).values({
      provider: input.step.config.provider,
      model: input.step.config.model,
      modelId: input.step.modelId,
      feature: usageFeature(input.feature),
      success: input.success,
      errorCode: input.errorCode ?? null,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      latencyMs: input.latencyMs,
      attempt: input.attempt,
      fallbackUsed: input.fallbackUsed,
      leadId: input.leadId ?? null,
      campaignId: input.campaignId ?? null,
      campaignRunId: input.campaignRunId ?? null,
    });
  } catch (err) {
    // Telemetry must never break the pipeline.
    log.warn({ err }, "could not record AI usage event");
  }
}

export const aiService = {
  /**
   * Runs the feature's routing plan. Each step is attempted once; a step that
   * fails for a provider-availability reason hands over to the next model,
   * and anything else (bad prompt, invalid response) fails immediately.
   */
  async generate(request: AIGenerateRequest, context: AICallContext): Promise<GenerateResult> {
    const { feature, leadId, campaignId } = context;
    const campaignRunId = context.campaignRunId ?? null;
    const plan = await resolveRouting(feature);
    const steps = [plan.primary, ...plan.fallbacks];

    let lastError: AIProviderError | null = null;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const fallbackUsed = i > 0;
      const started = Date.now();

      try {
        const response = await getAIProvider(step.config.provider).generate(step.config, {
          ...request,
          model: step.config.model,
        });

        await recordUsage({
          step, feature, success: true, attempt: i + 1, fallbackUsed,
          latencyMs: response.latencyMs,
          inputTokens: response.usage?.inputTokens,
          outputTokens: response.usage?.outputTokens,
          leadId, campaignId,
          campaignRunId,
        });

        if (fallbackUsed) {
          log.warn(
            { feature, servedBy: step.displayName, after: lastError?.code },
            "primary model unavailable; a fallback served this request"
          );
        }

        return {
          ...response,
          fallbackUsed,
          servedBy: `${step.config.provider} · ${step.config.model}`,
        };
      } catch (err) {
        const error =
          err instanceof AIProviderError
            ? err
            : new AIProviderError({
                code: "AI_PROVIDER_UNAVAILABLE",
                provider: step.config.provider,
                model: step.config.model,
                providerMessage: (err as Error).message,
              });
        lastError = error;

        await recordUsage({
          step, feature, success: false, attempt: i + 1, fallbackUsed,
          latencyMs: Date.now() - started, errorCode: error.code, leadId, campaignId,
          campaignRunId,
        });

        log.error(
          { feature, provider: step.config.provider, model: step.config.model, code: error.code },
          "AI request failed"
        );

        // Stop immediately on anything a different provider would also reject.
        if (!FALLBACK_WORTHY.has(error.code)) throw error;
      }
    }

    throw (
      lastError ??
      new AIProviderError({
        code: "AI_NOT_CONFIGURED",
        provider: "OPENAI",
        model: "",
        providerMessage: "No model was available to serve this request.",
      })
    );
  },

  /**
   * Same as generate(), but asks the provider for JSON and tolerates models
   * that wrap it in prose or code fences.
   */
  async generateJson<T>(
    request: AIGenerateRequest,
    context: AICallContext & {
      /** Optional guard so a malformed model response never reaches the DB. */
      validate?: (parsed: unknown) => T | null;
    }
  ): Promise<{ value: T | null; meta: GenerateResult }> {
    const meta = await this.generate({ ...request, json: true }, context);
    const parsed = extractJson<unknown>(meta.text);
    if (parsed === null) return { value: null, meta };
    const value = context.validate ? context.validate(parsed) : (parsed as T);
    return { value, meta };
  },
};

/** Pulls the first JSON object out of a response, fences and preamble included. */
export function extractJson<T>(text: string): T | null {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
