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
  localModelFiles,
  pickFastLocalModel,
} from "../ai/localRuntime";
import { cancelPull, dismissPull, getPull, listPulls, startPull } from "../ai/pullManager";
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

/**
 * Where model files are stored. Inside the Ollama container they live in OLLAMA_MODELS_DIR; with docker compose
 * that folder is a named volume, so on the host it is under Docker's volume directory (on Windows/macOS Docker
 * Desktop that is inside Docker's VM — reachable from Windows Explorer through \\wsl.localhost).
 */
function storageInfo() {
  const dir = env.OLLAMA_MODELS_DIR.replace(/\/+$/, "");
  const volume = env.OLLAMA_MODELS_VOLUME || null;
  const sub = dir.startsWith("/root/.ollama") ? dir.slice("/root/.ollama".length) : "/models";
  return {
    containerPath: dir,
    blobsPath: `${dir}/blobs`,
    manifestsPath: `${dir}/manifests`,
    volume,
    dockerVolumePath: volume ? `/var/lib/docker/volumes/${volume}/_data${sub}` : null,
    windowsPath: volume ? `\\\\wsl.localhost\\docker-desktop\\mnt\\docker-desktop-disk\\data\\docker\\volumes\\${volume}\\_data${sub.replace(/\//g, "\\")}` : null,
    hostPath: env.OLLAMA_MODELS_HOST_PATH || null,
  };
}

/** GET /api/local/status — runtime health plus installed models. */
localRouter.get("/status", async (_req, res) => {
  const row = await localConfig();
  const url = row?.baseUrl || defaultLocalBaseUrl();
  const health = await checkRuntime(url);

  let models: (Awaited<ReturnType<typeof listLocalModels>>[number] & { files?: Awaited<ReturnType<typeof localModelFiles>> })[] = [];
  if (health.reachable) {
    try {
      models = await listLocalModels(url);
      models = await Promise.all(models.map(async (m) => ({ ...m, files: await localModelFiles(m.name, env.OLLAMA_MODELS_DIR, url) })));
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
    storage: storageInfo(),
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
 * POST /api/local/models/pull — starts a background download and returns at once (202).
 * The download continues on the server even if the browser closes or its connection drops;
 * progress and logs come from GET /api/local/pulls. Nothing is ever downloaded automatically.
 */
localRouter.post("/models/pull", async (req, res) => {
  const model = String(req.body?.model ?? "").trim();
  if (!model) return res.status(400).json({ error: "A model name is required" });
  if (!/^[a-z0-9][a-z0-9._\-/]*(:[a-z0-9._\-]+)?$/i.test(model) || model.length > 200) {
    return res.status(400).json({ error: `"${model}" is not a valid model tag, e.g. "qwen2.5:1.5b" or "llama3.2:1b"` });
  }
  log.info({ model }, "model pull requested");
  const pull = startPull(model, await baseUrl());
  res.status(202).json({ pull });
});

/** GET /api/local/pulls — running and recent downloads with progress and logs. */
localRouter.get("/pulls", (_req, res) => {
  res.json({ pulls: listPulls().map((p) => ({ ...p, error: p.error ? friendlierPullError(p.model, p.error) : null })) });
});

localRouter.get("/pulls/:id", (req, res) => {
  const pull = getPull(req.params.id);
  if (!pull) return res.status(404).json({ error: "not found" });
  res.json({ pull });
});

/** POST /api/local/pulls/:id/cancel — stops a download (partial layers stay and are reused next time). */
localRouter.post("/pulls/:id/cancel", (req, res) => {
  const pull = cancelPull(req.params.id);
  if (!pull) return res.status(404).json({ error: "not found" });
  res.json({ pull });
});

/** POST /api/local/pulls/:id/retry — pulls the same model again (continues from what is on disk). */
localRouter.post("/pulls/:id/retry", async (req, res) => {
  const old = getPull(req.params.id);
  if (!old) return res.status(404).json({ error: "not found" });
  res.status(202).json({ pull: startPull(old.model, await baseUrl()) });
});

/** DELETE /api/local/pulls/:id — removes a finished download from the list. */
localRouter.delete("/pulls/:id", (req, res) => {
  if (!dismissPull(req.params.id)) return res.status(409).json({ error: "only finished downloads can be removed" });
  res.status(204).end();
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
