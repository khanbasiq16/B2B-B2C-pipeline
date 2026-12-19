import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { aiProviderConfigs } from "../db/schema";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { decryptSecret } from "./crypto";
import { AIProviderError, type ResolvedAIConfig } from "./types";

const log = logger.child({ module: "ai:config" });

/**
 * The API and the worker are separate processes, so an in-process cache in one
 * cannot be invalidated by a write in the other. A short TTL bridges that: the
 * API clears its own cache immediately on write, and the worker picks the new
 * provider up within TTL_MS. That satisfies "switch providers without a
 * restart" without adding a pub/sub channel.
 */
const TTL_MS = 10_000;

let cached: { value: ResolvedAIConfig | null; at: number } | null = null;

/** Called by the routes after any write that could change the active provider. */
export function invalidateActiveAIConfig(): void {
  cached = null;
}

async function loadFromDb(): Promise<ResolvedAIConfig | null> {
  const [row] = await db
    .select()
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.isActive, true))
    .limit(1);
  if (!row) return null;

  return {
    provider: row.provider,
    // Local runtimes and keyless custom endpoints have no stored key.
    apiKey: row.apiKeyEncrypted ? decryptSecret(row.apiKeyEncrypted) : "",
    model: row.model,
    extra: row.extraConfig ?? null,
  };
}

/**
 * Falls back to the original ANTHROPIC_* env vars so an install that predates
 * the admin UI keeps working. Once any provider is activated in the database,
 * the database always wins.
 */
function loadFromEnv(): ResolvedAIConfig | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  return {
    provider: "ANTHROPIC",
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.ANTHROPIC_MODEL,
    extra: env.ANTHROPIC_WORKSPACE_ID ? { workspaceId: env.ANTHROPIC_WORKSPACE_ID } : null,
    fromEnvFallback: true,
  };
}

/**
 * Resolves ONE stored provider row into a runtime config. This is the single
 * place a DB row becomes {provider, apiKey, model} — the connection test and
 * every AI feature go through it, so a "test" can never run a different model
 * than the one that was saved.
 *
 * Never mixes sources: the key, model and provider settings all come from the
 * same row. Environment variables are only consulted by getActiveAIConfig()
 * when no DB row exists at all.
 */
export async function getRuntimeAIConfig(configId: string): Promise<ResolvedAIConfig> {
  const [row] = await db
    .select()
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.id, configId))
    .limit(1);

  if (!row) {
    throw new AIProviderError({
      code: "AI_NOT_CONFIGURED",
      provider: "ANTHROPIC",
      model: "",
      providerMessage: `No AI provider configuration found for id ${configId}`,
    });
  }

  return {
    provider: row.provider,
    // Local runtimes and keyless custom endpoints have no stored key.
    apiKey: row.apiKeyEncrypted ? decryptSecret(row.apiKeyEncrypted) : "",
    model: row.model,
    extra: row.extraConfig ?? null,
  };
}

/** Active provider/model/key for this moment. Throws if nothing is configured. */
export async function getActiveAIConfig(): Promise<ResolvedAIConfig> {
  const now = Date.now();
  if (cached && now - cached.at < TTL_MS) {
    if (cached.value) return cached.value;
  } else {
    let value: ResolvedAIConfig | null = null;
    try {
      value = await loadFromDb();
    } catch (err) {
      // A missing/rotated encryption key must not silently fall back to env —
      // surface it, because the admin's saved config is unreadable.
      log.error({ err }, "failed to read active AI config from database");
      throw new AIProviderError({
        code: "AI_NOT_CONFIGURED",
        provider: "ANTHROPIC",
        model: "",
        providerMessage: (err as Error).message,
      });
    }
    if (!value) value = loadFromEnv();
    cached = { value, at: now };
    if (value) return value;
  }

  throw new AIProviderError({
    code: "AI_NOT_CONFIGURED",
    provider: "ANTHROPIC",
    model: "",
    providerMessage:
      "No AI provider is configured. Open Settings → AI Models and activate a provider.",
  });
}
