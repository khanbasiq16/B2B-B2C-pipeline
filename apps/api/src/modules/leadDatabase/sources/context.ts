import { createHash } from "crypto";
import { redis } from "../../../lib/redis";
import { env } from "../../../lib/env";
import { safeFetch } from "../../../lib/safeFetch";
import type { HttpResponseLike, SourceContext } from "./types";

const REQUEST_TIMEOUT_MS = 60_000;

/** SSRF-safe fetch with a timeout, shaped for source adapters. */
export async function sourceFetch(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}
): Promise<HttpResponseLike> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const { response } = await safeFetch(url, { ...init, signal: init.signal ?? controller.signal });
    const body = await response.text();
    return { status: response.status, headers: response.headers, text: async () => body };
  } finally {
    clearTimeout(timer);
  }
}

export function sourceContext(config: Record<string, unknown> = {}): SourceContext {
  return { fetch: sourceFetch, config, userAgent: env.CRAWLER_USER_AGENT };
}

/**
 * Waits until this source may send another request (shared across workers
 * through Redis), so a source's documented rate limit is never exceeded.
 */
export async function waitForSourceSlot(sourceId: string, minIntervalMs: number, maxWaitMs = 120_000): Promise<void> {
  if (minIntervalMs <= 0) return;
  const key = `discovery:slot:${sourceId}`;
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const ok = await redis.set(key, "1", "PX", minIntervalMs, "NX");
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for a ${sourceId} request slot`);
    const ttl = await redis.pttl(key);
    await new Promise((r) => setTimeout(r, Math.max(50, Math.min(ttl > 0 ? ttl : minIntervalMs, 5_000))));
  }
}

/** Small Redis cache for source responses (e.g. identical Overpass queries). */
export async function cached<T>(namespace: string, keyParts: unknown, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const key = `discovery:cache:${namespace}:${createHash("sha256").update(JSON.stringify(keyParts)).digest("hex")}`;
  try {
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit) as T;
  } catch {
    // Cache is an optimisation only.
  }
  const value = await load();
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    // ignore
  }
  return value;
}
