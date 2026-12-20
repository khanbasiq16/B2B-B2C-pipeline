import { createId } from "@paralleldrive/cuid2";
import { logger } from "../lib/logger";
import { defaultLocalBaseUrl } from "./localRuntime";

const log = logger.child({ module: "ai:pull-manager" });

/**
 * Model downloads run here, in the API process, independent of the browser:
 * closing the tab or a flaky connection on the admin's side no longer stops a
 * multi-GB pull. Each pull keeps its own progress (per layer and overall),
 * speed, ETA and a log, which Settings → Local AI polls.
 *
 * Network failures between the API and Ollama, or between Ollama and the
 * registry, are retried with backoff; Ollama keeps partially downloaded layers,
 * so a retry continues where it stopped rather than starting over.
 */

export type PullState = "QUEUED" | "RUNNING" | "RETRYING" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface PullLogLine {
  at: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
}

export interface PullLayer {
  digest: string;
  totalBytes: number;
  completedBytes: number;
}

export interface ModelPull {
  id: string;
  model: string;
  state: PullState;
  phase: string;
  completedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  layers: PullLayer[];
  attempt: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error: string | null;
  logs: PullLogLine[];
}

const MAX_ATTEMPTS = 5;
let RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
const MAX_LOG_LINES = 400;
const KEEP_FINISHED = 20;
/** No byte for this long means the connection is stuck: abort and retry. */
const STALL_TIMEOUT_MS = 120_000;

interface Internal extends ModelPull {
  controller: AbortController | null;
  cancelled: boolean;
  baseUrl: string;
  lastSampleAt: number;
  lastSampleBytes: number;
  lastLoggedDecile: number;
}

const pulls = new Map<string, Internal>();

function now() {
  return new Date().toISOString();
}

function mb(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function addLog(p: Internal, level: PullLogLine["level"], message: string) {
  p.logs.push({ at: now(), level, message });
  if (p.logs.length > MAX_LOG_LINES) p.logs.splice(0, p.logs.length - MAX_LOG_LINES);
  p.updatedAt = now();
  const fn = level === "error" ? log.warn.bind(log) : log.info.bind(log);
  fn({ tag: "[OLLAMA PULL]", pullId: p.id, model: p.model }, message);
}

function publicView(p: Internal): ModelPull {
  const { controller: _c, cancelled: _x, baseUrl: _b, lastSampleAt: _t, lastSampleBytes: _s, lastLoggedDecile: _d, ...rest } = p;
  return { ...rest, layers: p.layers.map((l) => ({ ...l })), logs: [...p.logs] };
}

function recompute(p: Internal) {
  const total = p.layers.reduce((a, l) => a + l.totalBytes, 0);
  const done = p.layers.reduce((a, l) => a + Math.min(l.completedBytes, l.totalBytes), 0);
  p.totalBytes = total > 0 ? total : null;
  p.completedBytes = done;
  p.percent = total > 0 ? Math.min(100, Math.floor((done / total) * 1000) / 10) : null;

  const t = Date.now();
  if (t - p.lastSampleAt >= 1_000) {
    const rate = ((done - p.lastSampleBytes) * 1000) / (t - p.lastSampleAt);
    if (rate >= 0) p.bytesPerSecond = p.bytesPerSecond === null ? rate : Math.round(p.bytesPerSecond * 0.7 + rate * 0.3);
    p.lastSampleAt = t;
    p.lastSampleBytes = done;
  }
  p.etaSeconds = p.bytesPerSecond && p.bytesPerSecond > 0 && total > 0 ? Math.round((total - done) / p.bytesPerSecond) : null;

  // A progress line every 10 % keeps the log readable on a multi-GB download.
  if (p.percent !== null) {
    const decile = Math.floor(p.percent / 10);
    if (decile > p.lastLoggedDecile && decile < 10) {
      p.lastLoggedDecile = decile;
      addLog(p, "info", `${decile * 10}% — ${mb(done)} of ${mb(total)}${p.bytesPerSecond ? ` at ${mb(p.bytesPerSecond)}/s` : ""}`);
    }
  }
}

function prune() {
  const finished = [...pulls.values()].filter((p) => p.finishedAt).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!));
  for (const p of finished.slice(KEEP_FINISHED)) pulls.delete(p.id);
}

/** One streaming /api/pull request. Resolves "done", or throws with a retryable flag. */
async function attempt(p: Internal): Promise<void> {
  const controller = new AbortController();
  p.controller = controller;
  let stallTimer: NodeJS.Timeout | null = null;
  const armStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(new Error(`no data for ${STALL_TIMEOUT_MS / 1000}s (connection stalled)`)), STALL_TIMEOUT_MS);
  };

  try {
    armStall();
    let res: Response;
    try {
      res = await fetch(`${p.baseUrl}/api/pull`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: p.model, stream: true }),
        signal: controller.signal,
      });
    } catch (err) {
      throw Object.assign(new Error(`could not reach the Ollama runtime at ${p.baseUrl}: ${reason(err, controller)}`), { retryable: true });
    }
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => "");
      throw Object.assign(new Error(`Ollama responded HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`), { retryable: res.status >= 500 });
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let lastPhase = "";
    let success = false;
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        throw Object.assign(new Error(`download interrupted: ${reason(err, controller)}`), { retryable: true });
      }
      if (chunk.done) break;
      armStall();
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.error) {
          // Registry/network problems reported by Ollama are worth another try; a wrong tag is not.
          const retryable = !/manifest|not found|does not exist|invalid|unauthorized|pull model manifest: file does not exist/i.test(ev.error) || /timeout|connection|reset|EOF|temporar|TLS|dial|i\/o/i.test(ev.error);
          throw Object.assign(new Error(ev.error), { retryable });
        }
        const status = ev.status ?? "";
        if (ev.digest && typeof ev.total === "number" && ev.total > 0) {
          let layer = p.layers.find((l) => l.digest === ev.digest);
          if (!layer) {
            layer = { digest: ev.digest, totalBytes: ev.total, completedBytes: 0 };
            p.layers.push(layer);
            addLog(p, "info", `Downloading layer ${ev.digest.replace("sha256:", "").slice(0, 12)} (${mb(ev.total)})`);
          }
          layer.totalBytes = ev.total;
          if (typeof ev.completed === "number") layer.completedBytes = ev.completed;
          p.phase = `Downloading ${mb(p.completedBytes)} of ${mb(p.totalBytes ?? ev.total)}`;
          recompute(p);
        } else if (status && status !== lastPhase) {
          lastPhase = status;
          p.phase = status;
          if (!status.startsWith("pulling ") || !ev.digest) addLog(p, status === "success" ? "success" : "info", phaseText(status));
        }
        if (status === "success") success = true;
        p.updatedAt = now();
      }
    }
    if (!success) throw Object.assign(new Error("the runtime closed the download before it finished"), { retryable: true });
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    p.controller = null;
  }
}

function reason(err: unknown, controller: AbortController): string {
  if (controller.signal.aborted && controller.signal.reason instanceof Error) return controller.signal.reason.message;
  const e = err as { message?: string; cause?: { code?: string; message?: string } };
  return [e.message, e.cause?.code ?? e.cause?.message].filter(Boolean).join(" — ") || String(err);
}

function phaseText(status: string): string {
  if (status === "pulling manifest") return "Fetching the model manifest from the Ollama registry";
  if (status === "verifying sha256 digest") return "Verifying the downloaded files (sha256)";
  if (status === "writing manifest") return "Writing the model manifest";
  if (status === "removing any unused layers") return "Removing unused layers";
  if (status === "success") return "Model installed";
  return status;
}

async function run(p: Internal) {
  p.state = "RUNNING";
  addLog(p, "info", `Pull started: ${p.model} from the Ollama registry via ${p.baseUrl}`);
  for (p.attempt = 1; p.attempt <= p.maxAttempts; p.attempt++) {
    if (p.cancelled) break;
    try {
      p.state = "RUNNING";
      p.nextRetryAt = null;
      if (p.attempt > 1) addLog(p, "info", `Attempt ${p.attempt}/${p.maxAttempts}: resuming (layers already downloaded are kept)`);
      await attempt(p);
      for (const l of p.layers) l.completedBytes = l.totalBytes;
      recompute(p);
      p.percent = 100;
      p.etaSeconds = 0;
      p.state = "COMPLETED";
      p.phase = "Installed";
      p.finishedAt = now();
      addLog(p, "success", `${p.model} installed${p.totalBytes ? ` (${mb(p.totalBytes)})` : ""}`);
      prune();
      return;
    } catch (err) {
      const message = (err as Error).message;
      if (p.cancelled) break;
      const retryable = (err as { retryable?: boolean }).retryable !== false;
      if (!retryable || p.attempt >= p.maxAttempts) {
        p.state = "FAILED";
        p.error = message;
        p.phase = "Failed";
        p.finishedAt = now();
        addLog(p, "error", `${retryable ? `Gave up after ${p.attempt} attempt(s)` : "Failed"}: ${message}`);
        prune();
        return;
      }
      const delay = RETRY_DELAYS_MS[Math.min(p.attempt - 1, RETRY_DELAYS_MS.length - 1)];
      p.state = "RETRYING";
      p.error = message;
      p.bytesPerSecond = null;
      p.nextRetryAt = new Date(Date.now() + delay).toISOString();
      p.phase = `Network problem — retrying in ${Math.round(delay / 1000)}s`;
      addLog(p, "warning", `Network error: ${message}. Retrying in ${Math.round(delay / 1000)}s (attempt ${p.attempt + 1}/${p.maxAttempts})`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  if (p.cancelled && !p.finishedAt) {
    p.state = "CANCELLED";
    p.phase = "Cancelled";
    p.finishedAt = now();
    addLog(p, "warning", "Pull cancelled — partly downloaded layers stay on disk and are reused by the next pull of this model");
    prune();
  }
}

const ACTIVE: PullState[] = ["QUEUED", "RUNNING", "RETRYING"];

/** Starts (or returns the already running) pull of a model. Never blocks on the download. */
export function startPull(model: string, baseUrl?: string | null): ModelPull {
  const existing = [...pulls.values()].find((p) => p.model === model && ACTIVE.includes(p.state));
  if (existing) return publicView(existing);
  const p: Internal = {
    id: createId(),
    model,
    state: "QUEUED",
    phase: "Starting",
    completedBytes: 0,
    totalBytes: null,
    percent: null,
    bytesPerSecond: null,
    etaSeconds: null,
    layers: [],
    attempt: 0,
    maxAttempts: MAX_ATTEMPTS,
    nextRetryAt: null,
    startedAt: now(),
    updatedAt: now(),
    finishedAt: null,
    error: null,
    logs: [],
    controller: null,
    cancelled: false,
    baseUrl: (baseUrl?.trim() || defaultLocalBaseUrl()).replace(/\/+$/, ""),
    lastSampleAt: Date.now(),
    lastSampleBytes: 0,
    lastLoggedDecile: 0,
  };
  pulls.set(p.id, p);
  void run(p).catch((err) => {
    p.state = "FAILED";
    p.error = (err as Error).message;
    p.finishedAt = now();
    addLog(p, "error", `Unexpected error: ${p.error}`);
  });
  return publicView(p);
}

export function listPulls(): ModelPull[] {
  return [...pulls.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(publicView);
}

export function getPull(id: string): ModelPull | null {
  const p = pulls.get(id);
  return p ? publicView(p) : null;
}

export function cancelPull(id: string): ModelPull | null {
  const p = pulls.get(id);
  if (!p) return null;
  if (ACTIVE.includes(p.state)) {
    p.cancelled = true;
    p.controller?.abort(new Error("cancelled by admin"));
    if (p.state === "RETRYING" || p.state === "QUEUED") {
      // Not inside a request: finish now instead of after the backoff sleep.
      p.state = "CANCELLED";
      p.phase = "Cancelled";
      p.finishedAt = now();
      addLog(p, "warning", "Pull cancelled");
    }
  }
  return publicView(p);
}

/** Removes a finished pull from the list (running ones must be cancelled first). */
export function dismissPull(id: string): boolean {
  const p = pulls.get(id);
  if (!p || ACTIVE.includes(p.state)) return false;
  return pulls.delete(id);
}

/** Test hooks. */
export function _resetPulls() {
  pulls.clear();
}
export function _setRetryDelays(ms: number[]) {
  RETRY_DELAYS_MS = ms;
}
