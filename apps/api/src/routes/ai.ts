import { Router } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { aiModels, aiProviderConfigs, aiRoutingConfigs, aiUsageEvents } from "../db/schema";
import { decryptSecret, encryptSecret, isEncryptionConfigured, lastFourOf, maskKey } from "../ai/crypto";
import { invalidateActiveAIConfig } from "../ai/config";
import { invalidateRouting, resolveRouting } from "../ai/routing";
import { fetchLiveModels, modelLooksValidFor, pricingTierOf } from "../ai/models";
import { ALL_PROVIDERS, PROVIDER_CATALOG } from "../ai/catalog";
import { getAIProvider, isProviderSupported } from "../ai/providers";
import { checkRuntime, defaultLocalBaseUrl, listLocalModels, pickFastLocalModel } from "../ai/localRuntime";
import {
  AI_ERROR_EXPLANATIONS,
  AI_ERROR_MESSAGES,
  AI_ERROR_TO_STATUS,
  AI_FEATURES,
  AI_FEATURE_LABELS,
  AI_PROVIDER_LABELS,
  BLOCKING_STATUSES,
  type AIFeatureKey,
  type AIModelAvailability,
  type AIProviderName,
  type ResolvedAIConfig,
} from "../ai/types";
import { logger } from "../lib/logger";

const log = logger.child({ module: "routes:ai" });
export const aiRouter = Router();

type ConfigRow = typeof aiProviderConfigs.$inferSelect;
type ModelRow = typeof aiModels.$inferSelect;

function guardEncryption(res: import("express").Response): boolean {
  if (isEncryptionConfigured()) return true;
  res.status(500).json({
    error:
      "AI_CONFIG_ENCRYPTION_KEY is not set on the server. Generate one with " +
      "`node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"` and restart the API and worker.",
  });
  return false;
}

/** Builds the runtime config for a provider row. Never mixes in env values. */
function toRuntime(row: ConfigRow, model: string): ResolvedAIConfig {
  const extra: Record<string, unknown> = { ...(row.extraConfig ?? {}) };
  if (row.baseUrl) extra.baseUrl = row.baseUrl;
  return {
    provider: row.provider,
    apiKey: row.apiKeyEncrypted ? decryptSecret(row.apiKeyEncrypted) : "",
    model,
    extra: Object.keys(extra).length > 0 ? extra : null,
  };
}

/** Browser-safe shape: masked key only, never ciphertext or plaintext. */
function toPublicProvider(row: ConfigRow, modelCount: number) {
  const definition = PROVIDER_CATALOG[row.provider];
  return {
    id: row.id,
    provider: row.provider,
    label: row.displayName || definition.label,
    kind: definition.kind,
    apiKeyMasked: row.apiKeyLast4 ? maskKey(row.apiKeyLast4) : null,
    apiKeyConfigured: Boolean(row.apiKeyEncrypted),
    requiresApiKey: definition.requiresApiKey,
    baseUrl: row.baseUrl ?? definition.defaultBaseUrl,
    model: row.model,
    workspaceId:
      typeof row.extraConfig?.workspaceId === "string" ? row.extraConfig.workspaceId : null,
    isActive: row.isActive,
    enabled: row.enabled,
    status: row.status,
    lastTestedAt: row.lastTestedAt,
    lastLatencyMs: row.lastLatencyMs,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    diagnostics: row.lastDiagnostics ?? null,
    canActivate: !BLOCKING_STATUSES.includes(row.status),
    modelCount,
    configured: true as const,
  };
}

function toPublicModel(row: ModelRow) {
  return {
    id: row.id,
    providerConfigId: row.providerConfigId,
    provider: row.provider,
    providerLabel: AI_PROVIDER_LABELS[row.provider],
    providerModelId: row.providerModelId,
    displayName: row.displayName,
    enabled: row.enabled,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    supportsTools: row.supportsTools,
    supportsVision: row.supportsVision,
    supportsJson: row.supportsJson,
    promptCostPerMTok: row.promptCostPerMTok,
    completionCostPerMTok: row.completionCostPerMTok,
    pricingTier: pricingTierOf(row.provider, {
      promptCostPerMTok: row.promptCostPerMTok,
      completionCostPerMTok: row.completionCostPerMTok,
      isFree: null,
    }),
    availability: row.availability,
    lastTestedAt: row.lastTestedAt,
    lastLatencyMs: row.lastLatencyMs,
    lastError: row.lastError,
  };
}

/* ------------------------------------------------------------------ */
/* Catalog                                                             */
/* ------------------------------------------------------------------ */

/** GET /api/ai/catalog — what can be connected, and what each needs. */
aiRouter.get("/catalog", (_req, res) => {
  res.json({
    providers: ALL_PROVIDERS.map((id) => PROVIDER_CATALOG[id]),
    features: AI_FEATURES.map((key) => ({ key, label: AI_FEATURE_LABELS[key] })),
  });
});

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

/**
 * Ollama has no key to enter and nothing to sign up for — if the runtime
 * container is already reachable, it is connected automatically the first
 * time this list is loaded, the same way a local database wouldn't make an
 * admin re-enter its connection string. Runs only until the row exists (one
 * cheap SELECT after that), and never pulls a model on its own.
 */
async function ensureLocalProviderRegistered(): Promise<void> {
  const [existing] = await db
    .select({ id: aiProviderConfigs.id })
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.provider, "OLLAMA"));
  if (existing) return;

  const baseUrl = defaultLocalBaseUrl();
  const health = await checkRuntime(baseUrl);
  if (!health.reachable) return;

  let installed: Awaited<ReturnType<typeof listLocalModels>> = [];
  try {
    installed = await listLocalModels(baseUrl);
  } catch {
    /* runtime answered the health probe but not this call; try again next load */
    return;
  }

  const [created] = await db
    .insert(aiProviderConfigs)
    .values({
      provider: "OLLAMA",
      model: pickFastLocalModel(installed)?.name ?? installed[0]?.name ?? "",
      baseUrl,
      isActive: false,
      enabled: true,
      status: "NOT_TESTED",
    })
    .onConflictDoNothing()
    .returning();
  if (!created) return;

  const result = await getAIProvider("OLLAMA").testConnection(toRuntime(created, created.model));
  const code = result.code ?? null;
  await db
    .update(aiProviderConfigs)
    .set({
      status: result.ok ? "CONNECTED" : AI_ERROR_TO_STATUS[code ?? "AI_PROVIDER_UNAVAILABLE"],
      lastTestedAt: new Date(),
      lastLatencyMs: result.latencyMs,
      lastError: result.ok ? null : AI_ERROR_EXPLANATIONS[code ?? "AI_PROVIDER_UNAVAILABLE"],
      lastErrorCode: code,
      lastDiagnostics: result.diagnostics as unknown as Record<string, string>,
      updatedAt: new Date(),
    })
    .where(eq(aiProviderConfigs.id, created.id));

  log.info({ provider: "OLLAMA", model: created.model, connected: result.ok }, "local Ollama runtime auto-registered");
}

aiRouter.get("/providers", async (_req, res) => {
  await ensureLocalProviderRegistered();
  const [rows, models] = await Promise.all([
    db.select().from(aiProviderConfigs),
    db.select({ id: aiModels.id, providerConfigId: aiModels.providerConfigId }).from(aiModels),
  ]);

  const counts = new Map<string, number>();
  for (const m of models) counts.set(m.providerConfigId, (counts.get(m.providerConfigId) ?? 0) + 1);

  res.json({
    providers: rows.map((r) => toPublicProvider(r, counts.get(r.id) ?? 0)),
    encryptionConfigured: isEncryptionConfigured(),
  });
});

/** POST /api/ai/providers — connect or update one provider. */
aiRouter.post("/providers", async (req, res) => {
  if (!guardEncryption(res)) return;

  const provider = String(req.body?.provider ?? "");
  if (!isProviderSupported(provider)) {
    return res.status(400).json({ error: `Unknown provider: ${provider}` });
  }
  const definition = PROVIDER_CATALOG[provider];
  const apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  const model = String(req.body?.model ?? "").trim();
  const baseUrl = typeof req.body?.baseUrl === "string" ? req.body.baseUrl.trim() : "";
  const displayName = typeof req.body?.displayName === "string" ? req.body.displayName.trim() : "";
  const workspaceId = typeof req.body?.workspaceId === "string" ? req.body.workspaceId.trim() : undefined;

  if (!model) return res.status(400).json({ error: "A model is required" });
  if (!modelLooksValidFor(provider, model)) {
    return res.status(400).json({
      error: `"${model}" does not look like a ${definition.label} model ID.`,
      code: "AI_MODEL_NOT_FOUND",
    });
  }

  const [existing] = await db
    .select()
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.provider, provider));

  if (!existing && definition.requiresApiKey && !apiKey) {
    return res.status(400).json({ error: `${definition.label} requires an API key` });
  }
  if (definition.requiresBaseUrl && !baseUrl && !existing?.baseUrl) {
    return res.status(400).json({ error: `${definition.label} requires a base URL` });
  }

  // Provider settings are strictly per-provider — never inherited from env or
  // from another provider's row.
  let extraConfig: Record<string, unknown> | null = existing?.extraConfig ?? null;
  if (provider === "ANTHROPIC" && workspaceId !== undefined) {
    extraConfig = workspaceId ? { workspaceId } : null;
  } else if (provider !== "ANTHROPIC") {
    extraConfig = null;
  }

  const shared = {
    model,
    extraConfig,
    displayName: displayName || null,
    baseUrl: baseUrl || existing?.baseUrl || definition.defaultBaseUrl,
    ...(apiKey ? { apiKeyEncrypted: encryptSecret(apiKey), apiKeyLast4: lastFourOf(apiKey) } : {}),
    updatedAt: new Date(),
  };

  if (existing) {
    const changed =
      Boolean(apiKey) ||
      model !== existing.model ||
      (baseUrl || null) !== (existing.baseUrl || null) ||
      JSON.stringify(extraConfig ?? null) !== JSON.stringify(existing.extraConfig ?? null);

    const [updated] = await db
      .update(aiProviderConfigs)
      .set({
        ...shared,
        // Any change invalidates the previous health check, so the card can
        // never show an error produced by a configuration that no longer exists.
        ...(changed
          ? {
              status: "NOT_TESTED" as const,
              lastError: null,
              lastErrorCode: null,
              lastDiagnostics: null,
              lastTestedAt: null,
              lastLatencyMs: null,
            }
          : {}),
      })
      .where(eq(aiProviderConfigs.id, existing.id))
      .returning();

    invalidateActiveAIConfig();
    invalidateRouting();
    log.info({ provider, model }, "AI provider updated");
    return res.json({ provider: toPublicProvider(updated, 0) });
  }

  const [created] = await db
    .insert(aiProviderConfigs)
    .values({ provider, ...shared, isActive: false, enabled: true, status: "NOT_TESTED" })
    .returning();

  log.info({ provider, model }, "AI provider connected");
  res.status(201).json({ provider: toPublicProvider(created, 0) });
});

aiRouter.delete("/providers/:id", async (req, res) => {
  const [row] = await db.select().from(aiProviderConfigs).where(eq(aiProviderConfigs.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });
  await db.delete(aiProviderConfigs).where(eq(aiProviderConfigs.id, row.id));
  invalidateActiveAIConfig();
  invalidateRouting();
  res.status(204).send();
});

/** PATCH /api/ai/providers/:id — enable/disable without losing configuration. */
aiRouter.patch("/providers/:id", async (req, res) => {
  const [row] = await db.select().from(aiProviderConfigs).where(eq(aiProviderConfigs.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const enabled = Boolean(req.body?.enabled);
  const [updated] = await db
    .update(aiProviderConfigs)
    .set({ enabled, ...(enabled ? {} : { isActive: false }), updatedAt: new Date() })
    .where(eq(aiProviderConfigs.id, row.id))
    .returning();

  invalidateActiveAIConfig();
  invalidateRouting();
  res.json({ provider: toPublicProvider(updated, 0) });
});

/**
 * POST /api/ai/providers/:id/test
 * Loads the row, decrypts its key, and runs the adapter's real validation.
 * Free auth probe first, so "key rejected" is never confused with "no credits".
 */
aiRouter.post("/providers/:id/test", async (req, res) => {
  if (!guardEncryption(res)) return;
  const [row] = await db.select().from(aiProviderConfigs).where(eq(aiProviderConfigs.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const runtime = toRuntime(row, row.model);
  log.info(
    { tag: "[AI TEST]", provider: row.provider, configId: row.id, dbModel: row.model, runtimeModel: runtime.model },
    "starting provider test"
  );

  const result = await getAIProvider(row.provider).testConnection(runtime);
  const code = result.code ?? null;
  const status = result.ok ? "CONNECTED" : AI_ERROR_TO_STATUS[code ?? "AI_PROVIDER_UNAVAILABLE"];
  const message = result.ok ? null : AI_ERROR_MESSAGES[code ?? "AI_PROVIDER_UNAVAILABLE"];
  const explanation = result.ok ? null : AI_ERROR_EXPLANATIONS[code ?? "AI_PROVIDER_UNAVAILABLE"];

  log.info(
    { tag: "[AI TEST]", provider: row.provider, httpStatus: result.httpStatus ?? null, normalizedError: code, diagnostics: result.diagnostics },
    result.ok ? "provider test succeeded" : "provider test failed"
  );

  await db
    .update(aiProviderConfigs)
    .set({
      status,
      lastTestedAt: new Date(),
      lastLatencyMs: result.latencyMs,
      lastError: result.ok ? null : explanation,
      lastErrorCode: code,
      lastDiagnostics: result.diagnostics as unknown as Record<string, string>,
      updatedAt: new Date(),
    })
    .where(eq(aiProviderConfigs.id, row.id));

  await db.insert(aiUsageEvents).values({
    provider: row.provider,
    model: row.model,
    feature: "CONNECTION_TEST",
    success: result.ok,
    errorCode: code,
    latencyMs: result.latencyMs,
  });

  res.json({
    ok: result.ok,
    provider: row.provider,
    label: PROVIDER_CATALOG[row.provider].label,
    model: row.model,
    responseTime: result.latencyMs,
    httpStatus: result.httpStatus ?? null,
    code,
    message,
    explanation,
    technicalDetails: result.providerMessage ?? null,
    diagnostics: result.diagnostics,
    status,
    canActivate: !BLOCKING_STATUSES.includes(status),
  });
});

/** POST /api/ai/providers/:id/activate — becomes the global default model. */
aiRouter.post("/providers/:id/activate", async (req, res) => {
  const [row] = await db.select().from(aiProviderConfigs).where(eq(aiProviderConfigs.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  if (BLOCKING_STATUSES.includes(row.status)) {
    return res.status(409).json({
      error: `${PROVIDER_CATALOG[row.provider].label} cannot be activated while its status is ${row.status}.`,
      explanation: row.lastError,
      requiresFix: true,
    });
  }
  if (row.status === "INSUFFICIENT_CREDITS" && req.body?.acknowledgeBilling !== true) {
    return res.status(409).json({
      error: "This provider reports no usable credits — requests will fail until billing is resolved.",
      requiresBillingAck: true,
    });
  }

  await db.transaction(async (tx) => {
    await tx.update(aiProviderConfigs).set({ isActive: false, updatedAt: new Date() });
    await tx
      .update(aiProviderConfigs)
      .set({ isActive: true, enabled: true, updatedAt: new Date() })
      .where(eq(aiProviderConfigs.id, row.id));
  });

  invalidateActiveAIConfig();
  invalidateRouting();
  log.info({ provider: row.provider, model: row.model }, "default AI provider changed");
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Models                                                              */
/* ------------------------------------------------------------------ */

aiRouter.get("/models", async (req, res) => {
  const providerConfigId = typeof req.query.providerConfigId === "string" ? req.query.providerConfigId : null;
  const rows = await db
    .select()
    .from(aiModels)
    .where(providerConfigId ? eq(aiModels.providerConfigId, providerConfigId) : undefined);
  res.json({ models: rows.map(toPublicModel) });
});

/**
 * POST /api/ai/providers/:id/models/refresh
 * Discovery is always live: the provider is the authority on what exists and
 * what it costs. Nothing here is hardcoded, and pricing is stored only when
 * the provider actually reported it.
 */
aiRouter.post("/providers/:id/models/refresh", async (req, res) => {
  if (!guardEncryption(res)) return;
  const [row] = await db.select().from(aiProviderConfigs).where(eq(aiProviderConfigs.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  try {
    const runtime = toRuntime(row, row.model);
    const discovered = await fetchLiveModels(row.provider, runtime.apiKey, runtime);

    for (const model of discovered) {
      await db
        .insert(aiModels)
        .values({
          providerConfigId: row.id,
          provider: row.provider,
          providerModelId: model.providerModelId,
          displayName: model.displayName,
          contextWindow: model.contextWindow ?? null,
          maxOutputTokens: model.maxOutputTokens ?? null,
          supportsTools: model.supportsTools ?? null,
          supportsVision: model.supportsVision ?? null,
          supportsJson: model.supportsJson ?? null,
          promptCostPerMTok: model.promptCostPerMTok ?? null,
          completionCostPerMTok: model.completionCostPerMTok ?? null,
          metadata: model.raw ?? null,
        })
        .onConflictDoUpdate({
          target: [aiModels.providerConfigId, aiModels.providerModelId],
          // Refresh metadata but never clobber the admin's enabled choice.
          set: {
            displayName: model.displayName,
            contextWindow: model.contextWindow ?? null,
            maxOutputTokens: model.maxOutputTokens ?? null,
            supportsTools: model.supportsTools ?? null,
            supportsVision: model.supportsVision ?? null,
            supportsJson: model.supportsJson ?? null,
            promptCostPerMTok: model.promptCostPerMTok ?? null,
            completionCostPerMTok: model.completionCostPerMTok ?? null,
            metadata: model.raw ?? null,
            updatedAt: new Date(),
          },
        });
    }

    const rows = await db.select().from(aiModels).where(eq(aiModels.providerConfigId, row.id));
    log.info({ provider: row.provider, discovered: discovered.length }, "models refreshed");
    res.json({ models: rows.map(toPublicModel), discovered: discovered.length });
  } catch (err) {
    const e = err as { code?: string; providerMessage?: string; message?: string };
    res.status(400).json({
      error: AI_ERROR_MESSAGES[(e.code as keyof typeof AI_ERROR_MESSAGES) ?? "AI_PROVIDER_UNAVAILABLE"],
      explanation: AI_ERROR_EXPLANATIONS[(e.code as keyof typeof AI_ERROR_EXPLANATIONS) ?? "AI_PROVIDER_UNAVAILABLE"],
      code: e.code ?? null,
      technicalDetails: e.providerMessage ?? e.message ?? null,
    });
  }
});

aiRouter.patch("/models/:id", async (req, res) => {
  const [row] = await db.select().from(aiModels).where(eq(aiModels.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const [updated] = await db
    .update(aiModels)
    .set({ enabled: Boolean(req.body?.enabled), updatedAt: new Date() })
    .where(eq(aiModels.id, row.id))
    .returning();

  invalidateRouting();
  res.json({ model: toPublicModel(updated) });
});

/** Maps a normalized error onto the per-model availability enum. */
function availabilityFor(code: string | null | undefined, ok: boolean): AIModelAvailability {
  if (ok) return "AVAILABLE";
  switch (code) {
    case "AI_PROVIDER_AUTH_ERROR": return "INVALID_KEY";
    case "AI_MODEL_NOT_FOUND": return "MODEL_UNAVAILABLE";
    case "AI_PROVIDER_CREDIT_ERROR":
    case "AI_PROVIDER_SPEND_LIMIT": return "BILLING_REQUIRED";
    case "AI_PROVIDER_RATE_LIMIT": return "RATE_LIMITED";
    case "AI_PROVIDER_NETWORK_ERROR": return "OFFLINE";
    default: return "ERROR";
  }
}

async function testOneModel(modelRow: ModelRow) {
  const [providerRow] = await db
    .select()
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.id, modelRow.providerConfigId));
  if (!providerRow) return null;

  const runtime = toRuntime(providerRow, modelRow.providerModelId);
  const result = await getAIProvider(providerRow.provider).testConnection(runtime);
  const availability = availabilityFor(result.code, result.ok);

  await db
    .update(aiModels)
    .set({
      availability,
      lastTestedAt: new Date(),
      lastLatencyMs: result.latencyMs,
      lastError: result.ok ? null : AI_ERROR_EXPLANATIONS[result.code ?? "AI_PROVIDER_UNAVAILABLE"],
      updatedAt: new Date(),
    })
    .where(eq(aiModels.id, modelRow.id));

  return {
    modelId: modelRow.id,
    displayName: modelRow.displayName,
    provider: modelRow.provider,
    ok: result.ok,
    availability,
    latencyMs: result.latencyMs,
    code: result.code ?? null,
    message: result.ok ? null : AI_ERROR_MESSAGES[result.code ?? "AI_PROVIDER_UNAVAILABLE"],
    diagnostics: result.diagnostics,
  };
}

aiRouter.post("/models/:id/test", async (req, res) => {
  if (!guardEncryption(res)) return;
  const [row] = await db.select().from(aiModels).where(eq(aiModels.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });

  const result = await testOneModel(row);
  if (!result) return res.status(400).json({ error: "provider configuration is missing" });
  res.json({ result });
});

/**
 * POST /api/ai/models/test-all — bounded concurrency, and one failing model
 * never aborts the run.
 */
aiRouter.post("/models/test-all", async (_req, res) => {
  if (!guardEncryption(res)) return;
  const rows = await db.select().from(aiModels).where(eq(aiModels.enabled, true));

  const CONCURRENCY = 3;
  const results: unknown[] = [];
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    const batch = rows.slice(i, i + CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((row) => testOneModel(row)));
    for (const [index, outcome] of settled.entries()) {
      if (outcome.status === "fulfilled" && outcome.value) {
        results.push(outcome.value);
      } else {
        results.push({
          modelId: batch[index].id,
          displayName: batch[index].displayName,
          provider: batch[index].provider,
          ok: false,
          availability: "ERROR" as const,
          message: "Test could not be completed",
        });
      }
    }
  }

  res.json({ results, tested: results.length });
});

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

aiRouter.get("/routing", async (_req, res) => {
  const rows = await db.select().from(aiRoutingConfigs);
  const byFeature = new Map(rows.map((r) => [r.feature, r]));

  const routes = await Promise.all(
    AI_FEATURES.map(async (feature) => {
      const row = byFeature.get(feature);
      let resolved: string | null = null;
      try {
        resolved = (await resolveRouting(feature)).primary.displayName;
      } catch {
        resolved = null;
      }
      return {
        feature,
        label: AI_FEATURE_LABELS[feature],
        modelId: row?.modelId ?? null,
        fallbackModelIds: row?.fallbackModelIds ?? [],
        enabled: row?.enabled ?? true,
        /** What this feature would actually use right now. */
        resolvedModel: resolved,
      };
    })
  );

  res.json({ routes });
});

/** PUT /api/ai/routing/:feature — assign a model and an optional fallback chain. */
aiRouter.put("/routing/:feature", async (req, res) => {
  const feature = req.params.feature as AIFeatureKey;
  if (!AI_FEATURES.includes(feature)) {
    return res.status(400).json({ error: `Unknown feature: ${feature}` });
  }

  const modelId = typeof req.body?.modelId === "string" && req.body.modelId ? req.body.modelId : null;
  const fallbackModelIds: string[] = Array.isArray(req.body?.fallbackModelIds)
    ? req.body.fallbackModelIds.filter((id: unknown): id is string => typeof id === "string")
    : [];
  const enabled = req.body?.enabled !== false;

  // Every referenced model must exist, and a model cannot fall back to itself.
  const referenced = [modelId, ...fallbackModelIds].filter((id): id is string => Boolean(id));
  if (referenced.length > 0) {
    const found = await db.select({ id: aiModels.id }).from(aiModels).where(inArray(aiModels.id, referenced));
    if (found.length !== new Set(referenced).size) {
      return res.status(400).json({ error: "one or more selected models no longer exist" });
    }
  }
  const chain = fallbackModelIds.filter((id) => id !== modelId);

  const [existing] = await db
    .select()
    .from(aiRoutingConfigs)
    .where(eq(aiRoutingConfigs.feature, feature));

  if (existing) {
    await db
      .update(aiRoutingConfigs)
      .set({ modelId, fallbackModelIds: chain, enabled, updatedAt: new Date() })
      .where(eq(aiRoutingConfigs.id, existing.id));
  } else {
    await db.insert(aiRoutingConfigs).values({ feature, modelId, fallbackModelIds: chain, enabled });
  }

  invalidateRouting();
  log.info({ feature, modelId, fallbacks: chain.length }, "AI routing updated");
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Usage log                                                           */
/* ------------------------------------------------------------------ */

aiRouter.get("/usage", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const rows = await db
    .select()
    .from(aiUsageEvents)
    .orderBy(aiUsageEvents.createdAt)
    .limit(limit);
  res.json({ events: rows.reverse() });
});
