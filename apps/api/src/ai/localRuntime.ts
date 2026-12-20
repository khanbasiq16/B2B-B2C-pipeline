import { env } from "../lib/env";
import { logger } from "../lib/logger";

const log = logger.child({ module: "ai:local-runtime" });

/**
 * Management operations for a local Ollama runtime: listing, pulling and
 * deleting models, plus a health probe. These are administrative actions and
 * are exposed only behind the authenticated admin API — never to the browser
 * directly, and never to an unauthenticated caller.
 *
 * Inference itself lives in providers/ollama.ts; this file is the control
 * plane around it.
 */

export interface LocalModel {
  name: string;
  sizeBytes: number | null;
  parameterSize: string | null;
  quantization: string | null;
  family: string | null;
  modifiedAt: string | null;
}

export interface RuntimeHealth {
  reachable: boolean;
  baseUrl: string;
  version: string | null;
  modelCount: number;
  error: string | null;
  latencyMs: number;
}

const FAST_MODEL_NAME_HINTS = [
  "llama3.2:1b",
  "qwen2.5:1.5b",
  "gemma3:1b",
  "gemma2:2b",
  "phi3:mini",
  "phi3.5",
  "llama3.2:3b",
];

function parameterBillions(model: Pick<LocalModel, "name" | "parameterSize">): number | null {
  const raw = `${model.parameterSize ?? ""} ${model.name}`.toLowerCase();
  const match = raw.match(/(\d+(?:\.\d+)?)\s*b/);
  return match ? Number(match[1]) : null;
}

function localModelSpeedScore(model: LocalModel): number {
  const name = model.name.toLowerCase();
  const params = parameterBillions(model);
  let score = 100;

  if (params !== null) score -= params * 12;
  if (model.sizeBytes !== null) score -= model.sizeBytes / 1024 ** 3 * 3;
  if (FAST_MODEL_NAME_HINTS.some((hint) => name.includes(hint))) score += 45;
  if (name.includes("qwen3") && (params ?? 0) >= 8) score -= 30;
  if (model.quantization?.toLowerCase().includes("q4")) score += 8;

  return score;
}

export function isHeavyLocalModel(model: Pick<LocalModel, "name" | "parameterSize" | "sizeBytes">): boolean {
  const params = parameterBillions(model);
  if (params !== null) return params >= 7;
  return (model.sizeBytes ?? 0) >= 4 * 1024 ** 3;
}

export function pickFastLocalModel(models: LocalModel[]): LocalModel | null {
  if (models.length === 0) return null;
  return [...models].sort((a, b) => localModelSpeedScore(b) - localModelSpeedScore(a))[0] ?? null;
}

export function defaultLocalBaseUrl(): string {
  return env.OLLAMA_BASE_URL.replace(/\/+$/, "");
}

function normalizeBaseUrl(baseUrl?: string | null): string {
  const url = (baseUrl ?? "").trim() || defaultLocalBaseUrl();
  return url.replace(/\/+$/, "");
}

async function call(
  baseUrl: string | null | undefined,
  path: string,
  init?: RequestInit,
  timeoutMs = 30_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${normalizeBaseUrl(baseUrl)}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is the runtime up? Reported honestly: a container that is still starting is
 * "not reachable yet" rather than an error, and the app must never crash
 * because Ollama has not finished booting.
 */
export async function checkRuntime(baseUrl?: string | null): Promise<RuntimeHealth> {
  const url = normalizeBaseUrl(baseUrl);
  const started = Date.now();
  try {
    const res = await call(url, "/api/tags", {}, 8_000);
    if (!res.ok) {
      return {
        reachable: false,
        baseUrl: url,
        version: null,
        modelCount: 0,
        error: `Runtime responded ${res.status}`,
        latencyMs: Date.now() - started,
      };
    }
    const body = (await res.json()) as { models?: unknown[] };

    let version: string | null = null;
    try {
      const versionRes = await call(url, "/api/version", {}, 5_000);
      if (versionRes.ok) version = ((await versionRes.json()) as { version?: string }).version ?? null;
    } catch {
      /* /api/version is optional on older builds */
    }

    return {
      reachable: true,
      baseUrl: url,
      version,
      modelCount: (body.models ?? []).length,
      error: null,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const message = (err as Error).message;
    return {
      reachable: false,
      baseUrl: url,
      version: null,
      modelCount: 0,
      // Distinguish "still starting / not running" from a real failure.
      error: /abort|timeout/i.test(message)
        ? "The runtime did not respond in time — it may still be starting."
        : `Could not reach the runtime at ${url}: ${message}`,
      latencyMs: Date.now() - started,
    };
  }
}

/** Models actually pulled onto this runtime. Never a static list. */
export async function listLocalModels(baseUrl?: string | null): Promise<LocalModel[]> {
  const res = await call(baseUrl ?? null, "/api/tags", {}, 15_000);
  if (!res.ok) throw new Error(`Runtime responded ${res.status}`);
  const body = (await res.json()) as {
    models?: {
      name?: string;
      model?: string;
      size?: number;
      modified_at?: string;
      details?: { parameter_size?: string; quantization_level?: string; family?: string };
    }[];
  };

  return (body.models ?? []).map((m) => ({
    name: m.model ?? m.name ?? "",
    sizeBytes: typeof m.size === "number" ? m.size : null,
    parameterSize: m.details?.parameter_size ?? null,
    quantization: m.details?.quantization_level ?? null,
    family: m.details?.family ?? null,
    modifiedAt: m.modified_at ?? null,
  }));
}

export interface PullProgress {
  status: string;
  completedBytes: number | null;
  totalBytes: number | null;
  percent: number | null;
}

/**
 * Pulls a model, streaming progress back through `onProgress`.
 *
 * No model is ever pulled automatically: a multi-gigabyte download is always
 * an explicit admin action, so a small machine is never surprised by one.
 */
export async function pullLocalModel(
  model: string,
  baseUrl: string | null,
  onProgress: (progress: PullProgress) => void
): Promise<{ ok: boolean; error?: string }> {
  log.info({ tag: "[OLLAMA PULL]", model }, "starting model pull");

  let res: Response;
  try {
    res = await call(
      baseUrl,
      "/api/pull",
      { method: "POST", body: JSON.stringify({ model, stream: true }) },
      // A pull can legitimately run for a long time on a slow connection.
      60 * 60 * 1000
    );
  } catch (err) {
    return { ok: false, error: `Could not reach the runtime: ${(err as Error).message}` };
  }

  if (!res.ok || !res.body) {
    return { ok: false, error: `Runtime responded ${res.status}` };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let failure: string | null = null;

  // Ollama streams newline-delimited JSON status objects.
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as {
          status?: string;
          completed?: number;
          total?: number;
          error?: string;
        };
        if (event.error) {
          failure = event.error;
          continue;
        }
        const completed = typeof event.completed === "number" ? event.completed : null;
        const total = typeof event.total === "number" && event.total > 0 ? event.total : null;
        onProgress({
          status: event.status ?? "working",
          completedBytes: completed,
          totalBytes: total,
          percent: completed !== null && total !== null ? Math.round((completed / total) * 100) : null,
        });
      } catch {
        /* partial line; the next chunk completes it */
      }
    }
  }

  if (failure) {
    log.warn({ tag: "[OLLAMA PULL]", model, error: failure }, "model pull failed");
    return { ok: false, error: failure };
  }

  log.info({ tag: "[OLLAMA PULL]", model }, "model pull complete");
  return { ok: true };
}

export interface ModelFiles {
  /** The model weights (largest layer), as the runtime reports it in its Modelfile. */
  blobPath: string | null;
  /** The manifest that names the model's layers. */
  manifestPath: string | null;
}

/** Where a model's files live inside the runtime (from /api/show), e.g. /root/.ollama/models/blobs/sha256-…. */
export async function localModelFiles(model: string, modelsDir: string, baseUrl?: string | null): Promise<ModelFiles> {
  let blobPath: string | null = null;
  try {
    const res = await call(baseUrl ?? null, "/api/show", { method: "POST", body: JSON.stringify({ model }) }, 10_000);
    if (res.ok) {
      const body = (await res.json()) as { modelfile?: string };
      blobPath = body.modelfile?.split("\n").find((l) => l.startsWith("FROM "))?.slice(5).trim() || null;
    }
  } catch {
    /* the path is informational; never fail the status page over it */
  }
  // "qwen2.5:1.5b" → manifests/registry.ollama.ai/library/qwen2.5/1.5b; "user/model:tag" keeps its namespace.
  const [name, tag = "latest"] = model.split(":");
  const parts = name.split("/");
  const repo = parts.length === 1 ? `registry.ollama.ai/library/${name}` : parts.length === 2 ? `registry.ollama.ai/${name}` : name;
  const manifestPath = `${modelsDir.replace(/\/+$/, "")}/manifests/${repo}/${tag}`;
  return { blobPath, manifestPath };
}

export async function deleteLocalModel(
  model: string,
  baseUrl?: string | null
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await call(
      baseUrl ?? null,
      "/api/delete",
      { method: "DELETE", body: JSON.stringify({ model }) },
      30_000
    );
    if (!res.ok) return { ok: false, error: `Runtime responded ${res.status}` };
    log.info({ tag: "[OLLAMA]", model }, "model deleted");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * A local runtime has finite memory, so concurrent generations are capped.
 * Requests over the limit queue rather than piling onto the GPU/CPU at once —
 * without this, a campaign with 50 leads would launch 50 generations and
 * either thrash or OOM.
 */
class ConcurrencyGate {
  private active = 0;
  private queue: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

export const localInferenceGate = new ConcurrencyGate(env.LOCAL_LLM_MAX_CONCURRENCY);
