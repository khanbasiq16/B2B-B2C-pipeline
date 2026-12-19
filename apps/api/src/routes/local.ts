import { Router } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { aiProviderConfigs } from "../db/schema";
import {
  checkRuntime,
  defaultLocalBaseUrl,
  deleteLocalModel,
  isHeavyLocalModel,
  listLocalModels,
  pickFastLocalModel,
  pullLocalModel,
} from "../ai/localRuntime";
import { env } from "../lib/env";
import { logger } from "../lib/logger";

const log = logger.child({ module: "routes:local" });
export const localRouter = Router();

/**
 * Admin control plane for the local LLM runtime.
 *
 * Every route here is mounted behind requireAuth: pulling and deleting models
 * are privileged operations, and Ollama itself is never exposed to the browser
 * — the browser talks to this API, and this API talks to the runtime over the
 * internal Docker network.
 */

/** The saved OLLAMA provider row, if the admin has connected one. */
async function localConfig() {
  const [row] = await db
    .select()
    .from(aiProviderConfigs)
    .where(eq(aiProviderConfigs.provider, "OLLAMA"));
  return row ?? null;
}

async function baseUrl(): Promise<string> {
  const row = await localConfig();
  return row?.baseUrl || defaultLocalBaseUrl();
}

function friendlierPullError(model: string, error?: string): string {
  const message = error ?? "The model could not be downloaded.";
  if (/manifest.*does not exist|file does not exist/i.test(message)) {
    if (/^qwen3[.\-_]?8/i.test(model)) {
      return `"${model}" is not an Ollama model tag. Use "qwen3:8b" for Qwen 3 8B, or "llama3.2:1b" for the faster local option.`;
    }
    return `"${model}" was not found in the Ollama library. Check the exact tag format, for example "qwen3:8b" or "llama3.2:1b".`;
  }
  return message;
}

/** GET /api/local/status — runtime health plus installed models. */
localRouter.get("/status", async (_req, res) => {
  const row = await localConfig();
  const url = row?.baseUrl || defaultLocalBaseUrl();
  const health = await checkRuntime(url);

  let models: Awaited<ReturnType<typeof listLocalModels>> = [];
  if (health.reachable) {
    try {
      models = await listLocalModels(url);
    } catch (err) {
      log.warn({ err }, "runtime reachable but model listing failed");
    }
  }

  res.json({
    configured: Boolean(row),
    providerConfigId: row?.id ?? null,
    selectedModel: row?.model ?? null,
    recommendedModel: pickFastLocalModel(models)?.name ?? null,
    selectedModelIsHeavy:
      row?.model && models.length > 0
        ? isHeavyLocalModel(models.find((model) => model.name === row.model) ?? { name: row.model, parameterSize: null, sizeBytes: null })
        : false,
    enabled: row?.enabled ?? false,
    isDefault: row?.isActive ?? false,
    runtime: {
      name: "Ollama",
      baseUrl: health.baseUrl,
      reachable: health.reachable,
      version: health.version,
      error: health.error,
      latencyMs: health.latencyMs,
    },
    models,
    limits: {
      timeoutMs: env.LOCAL_LLM_TIMEOUT_MS,
      maxConcurrency: env.LOCAL_LLM_MAX_CONCURRENCY,
    },
  });
});

/** GET /api/local/models — installed models, straight from the runtime. */
localRouter.get("/models", async (_req, res) => {
  try {
    res.json({ models: await listLocalModels(await baseUrl()) });
  } catch (err) {
    res.status(502).json({
      error: "Could not reach the local runtime",
      code: "LOCAL_LLM_OFFLINE",
      technicalDetails: (err as Error).message,
    });
  }
});

/**
 * POST /api/local/models/pull — streams download progress as newline-delimited
 * JSON so the dashboard can show a real percentage instead of a spinner.
 * A pull is always explicit: nothing is downloaded automatically.
 */
localRouter.post("/models/pull", async (req, res) => {
  const model = String(req.body?.model ?? "").trim();
  if (!model) return res.status(400).json({ error: "A model name is required" });

  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");

  const send = (payload: unknown) => {
    res.write(`${JSON.stringify(payload)}\n`);
    // Progress is useless if it arrives only at the end.
    (res as unknown as { flush?: () => void }).flush?.();
  };

  log.info({ model }, "model pull requested");
  const result = await pullLocalModel(model, await baseUrl(), (progress) =>
    send({ type: "progress", ...progress })
  );

  send(
    result.ok
      ? { type: "done", ok: true, model }
      : { type: "done", ok: false, code: "LOCAL_MODEL_PULL_FAILED", error: friendlierPullError(model, result.error) }
  );
  res.end();
});

/**
 * DELETE /api/local/models/:model — refuses to remove the model that is
 * currently selected, so the pipeline cannot be broken by a single click.
 */
localRouter.delete("/models/:model(*)", async (req, res) => {
  const model = decodeURIComponent(req.params.model);
  const row = await localConfig();

  if (row?.model === model && req.query.force !== "true") {
    return res.status(409).json({
      error: `"${model}" is the selected local model. Choose a different model first, or confirm removal explicitly.`,
      requiresConfirmation: true,
    });
  }

  const result = await deleteLocalModel(model, row?.baseUrl);
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ok: true });
});
