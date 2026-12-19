import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { appSettings } from "../db/schema";
import { env } from "./env";
import { logger } from "./logger";

const log = logger.child({ module: "sendingMode" });

/**
 * The global TEST_MODE switch. Set from Settings in the dashboard
 * (app_settings key "test_mode"); when it has never been set there, the
 * TEST_MODE environment variable is used. The API and the worker are separate
 * processes, so the value is re-read from the database at most every
 * CACHE_MS — a change reaches the worker within that window.
 */

const KEY = "test_mode";
const CACHE_MS = 2_000;
let cache: { at: number; value: boolean } | null = null;

export const LIVE_CONFIRMATION = "SEND REAL EMAILS";

export interface SendingModeInfo {
  testMode: boolean;
  /** "dashboard" when set in Settings, "env" when falling back to TEST_MODE. */
  source: "dashboard" | "env";
  envDefault: boolean;
  updatedBy: string | null;
  updatedAt: Date | null;
}

export async function getSendingMode(): Promise<SendingModeInfo> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, KEY));
  const stored = row && typeof row.value.enabled === "boolean" ? (row.value.enabled as boolean) : null;
  return {
    testMode: stored ?? env.TEST_MODE,
    source: stored === null ? "env" : "dashboard",
    envDefault: env.TEST_MODE,
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** Effective server-wide TEST_MODE. On a database error it fails safe (TEST). */
export async function isTestMode(): Promise<boolean> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const value = (await getSendingMode()).testMode;
    cache = { at: Date.now(), value };
    return value;
  } catch (err) {
    log.error({ err: (err as Error).message }, "could not read sending mode; treating as TEST_MODE");
    return true;
  }
}

export async function setTestMode(enabled: boolean, actor: string): Promise<SendingModeInfo> {
  await db
    .insert(appSettings)
    .values({ key: KEY, value: { enabled }, updatedBy: actor, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: { enabled }, updatedBy: actor, updatedAt: new Date() } });
  cache = null;
  log.warn({ testMode: enabled, by: actor }, enabled ? "TEST_MODE turned ON from the dashboard" : "TEST_MODE turned OFF from the dashboard — real emails can be sent");
  return getSendingMode();
}

/** For tests: forget the cached value. */
export function clearSendingModeCache() {
  cache = null;
}
