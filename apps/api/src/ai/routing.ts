import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { aiModels, aiProviderConfigs, aiRoutingConfigs } from "../db/schema";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { decryptSecret } from "./crypto";
import { AIProviderError, type AIFeatureKey, type ResolvedAIConfig } from "./types";

const log = logger.child({ module: "ai:routing" });

/**
 * One resolved step in a routing plan: a model plus everything needed to call
 * its provider. `config` is self-contained — key, model and base URL all come
 * from the same provider row, never mixed with environment variables.
 */
export interface RoutedModel {
  modelId: string | null;
  displayName: string;
  config: ResolvedAIConfig;
}

export interface RoutingPlan {
  feature: AIFeatureKey;
  primary: RoutedModel;
  /** Tried in order, only for provider-availability failures. */
  fallbacks: RoutedModel[];
}

/**
 * The API and worker are separate processes, so a write in one cannot clear a
 * cache in the other. A short TTL bridges that: changes take effect within
 * TTL_MS everywhere, with no restart.
 */
const TTL_MS = 10_000;
let cache: { plans: Map<AIFeatureKey, RoutingPlan | null>; at: number } | null = null;

export function invalidateRouting(): void {
  cache = null;
}

function toResolved(
  providerRow: typeof aiProviderConfigs.$inferSelect,
  modelId: string
): ResolvedAIConfig {
  const extra: Record<string, unknown> = { ...(providerRow.extraConfig ?? {}) };
  if (providerRow.baseUrl) extra.baseUrl = providerRow.baseUrl;

  return {
    provider: providerRow.provider,
    // Local runtimes and keyless custom endpoints legitimately have no key.
    apiKey: providerRow.apiKeyEncrypted ? decryptSecret(providerRow.apiKeyEncrypted) : "",
    model: modelId,
    extra: Object.keys(extra).length > 0 ? extra : null,
  };
}

async function loadModel(modelRowId: string): Promise<RoutedModel | null> {
  const [row] = await db
    .select({ model: aiModels, provider: aiProviderConfigs })
    .from(aiModels)
    .innerJoin(aiProviderConfigs, eq(aiModels.providerConfigId, aiProviderConfigs.id))
    .where(and(eq(aiModels.id, modelRowId), eq(aiProviderConfigs.enabled, true)))
    .limit(1);

  if (!row) return null;
  return {
    modelId: row.model.id,
    displayName: row.model.displayName,
    config: toResolved(row.provider, row.model.providerModelId),
  };
}

/**
 * The global default: whichever provider row is marked active, paired with the
 * model saved on it. This is what every feature uses until it gets its own
 * routing override.
 */
async function loadDefault(): Promise<RoutedModel | null> {
  const [row] = await db
    .select()
    .from(aiProviderConfigs)
    .where(and(eq(aiProviderConfigs.isActive, true), eq(aiProviderConfigs.enabled, true)))
    .limit(1);
  if (!row) return null;

  return {
    modelId: null,
    displayName: `${row.provider} · ${row.model}`,
    config: toResolved(row, row.model),
  };
}

/**
 * Legacy escape hatch: the original ANTHROPIC_* env vars, used only when the
 * database has no configuration at all. Never merged with DB values.
 */
function loadFromEnv(): RoutedModel | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return {
    modelId: null,
    displayName: `ANTHROPIC · ${env.ANTHROPIC_MODEL} (from .env)`,
    config: {
      provider: "ANTHROPIC",
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.ANTHROPIC_MODEL,
      extra: env.ANTHROPIC_WORKSPACE_ID ? { workspaceId: env.ANTHROPIC_WORKSPACE_ID } : null,
      fromEnvFallback: true,
    },
  };
}

/**
 * Builds the plan for one feature:
 *   feature override -> global default -> env fallback
 * plus any configured fallback chain. Models whose provider is disabled or
 * deleted are silently skipped rather than failing the whole plan.
 */
export async function resolveRouting(feature: AIFeatureKey): Promise<RoutingPlan> {
  const now = Date.now();
  if (!cache || now - cache.at >= TTL_MS) {
    cache = { plans: new Map(), at: now };
  }
  const cached = cache.plans.get(feature);
  if (cached !== undefined && cached !== null) return cached;

  const [routing] = await db
    .select()
    .from(aiRoutingConfigs)
    .where(eq(aiRoutingConfigs.feature, feature))
    .limit(1);

  let primary: RoutedModel | null = null;
  const fallbacks: RoutedModel[] = [];

  if (routing?.enabled && routing.modelId) {
    primary = await loadModel(routing.modelId);
  }
  if (!primary) primary = await loadDefault();
  if (!primary) primary = loadFromEnv();

  if (!primary) {
    throw new AIProviderError({
      code: "AI_NOT_CONFIGURED",
      provider: "OPENAI",
      model: "",
      providerMessage:
        "No AI provider is configured. Open Settings → AI Providers, connect a provider and set a default model.",
    });
  }

  for (const id of routing?.fallbackModelIds ?? []) {
    const model = await loadModel(id);
    // Never let a chain loop back onto the model that just failed.
    if (model && model.modelId !== primary.modelId) fallbacks.push(model);
  }

  const plan: RoutingPlan = { feature, primary, fallbacks };
  cache.plans.set(feature, plan);
  log.debug(
    { feature, primary: primary.displayName, fallbacks: fallbacks.length },
    "resolved routing plan"
  );
  return plan;
}
