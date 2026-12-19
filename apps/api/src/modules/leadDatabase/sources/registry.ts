import { eq, sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { discoverySources } from "../../../db/schema";
import { braveSearchAdapter } from "./braveSearch";
import { makeDirectoryAdapter } from "./directory";
import { instagramAdapter } from "./instagram";
import { overpassAdapter } from "./overpass";
import { openKnowledgeAdapter } from "./openKnowledge";
import { localIndexAdapter } from "./localIndex";
import { sourceContext } from "./context";
import { urlListAdapter } from "./urlList";
import type { DiscoverySourceAdapter } from "./types";

/** Adapters that ship with the app. Directories are added at runtime (kind "directory"). */
export const BUILTIN_ADAPTERS: DiscoverySourceAdapter<any>[] = [openKnowledgeAdapter, localIndexAdapter, urlListAdapter, overpassAdapter, braveSearchAdapter, instagramAdapter];

/** Ensures a discovery_sources row exists for every built-in adapter (idempotent). */
export async function syncSourceRegistry() {
  for (const a of BUILTIN_ADAPTERS) {
    await db
      .insert(discoverySources)
      .values({ id: a.id, name: a.name, kind: a.kind, enabled: true })
      .onConflictDoUpdate({ target: discoverySources.id, set: { name: a.name, kind: a.kind } });
  }
}

export async function getAdapter(id: string): Promise<{ adapter: DiscoverySourceAdapter<any>; config: Record<string, unknown>; enabled: boolean } | null> {
  const [row] = await db.select().from(discoverySources).where(eq(discoverySources.id, id));
  const builtin = BUILTIN_ADAPTERS.find((a) => a.id === id);
  if (builtin) return { adapter: builtin, config: row?.config ?? {}, enabled: row?.enabled ?? true };
  if (row?.kind === "directory") return { adapter: makeDirectoryAdapter(row.id, row.name, row.config), config: row.config, enabled: row.enabled };
  return null;
}

/** Everything the Source Management page shows; never includes secrets. */
export async function listSources() {
  await syncSourceRegistry();
  const rows = await db.select().from(discoverySources).orderBy(discoverySources.kind, discoverySources.name);
  const out = [];
  for (const row of rows) {
    const entry = await getAdapter(row.id);
    if (!entry) continue;
    const meta = entry.adapter.getSourceMetadata();
    const availability = await entry.adapter.validateAvailability(sourceContext(entry.config));
    out.push({
      id: row.id,
      name: row.name,
      kind: row.kind,
      enabled: row.enabled,
      configured: availability.available,
      unavailableReason: availability.reason ?? null,
      requiredEnv: meta.requiredEnv,
      rateLimit: meta.rateLimit,
      attribution: meta.attribution ?? null,
      terms: meta.terms,
      liveVerified: meta.liveVerified,
      role: meta.role,
      lastSuccessAt: row.lastSuccessAt,
      lastErrorAt: row.lastErrorAt,
      lastError: row.lastError,
      totalRecords: row.totalRecords,
      errorCount: row.errorCount,
      // Directory selectors are not secret; other configs carry none.
      config: row.kind === "directory" ? row.config : undefined,
    });
  }
  return out;
}

export async function recordSourceSuccess(id: string, records: number) {
  await db
    .update(discoverySources)
    .set({ lastSuccessAt: new Date(), totalRecords: sql`${discoverySources.totalRecords} + ${records}`, updatedAt: new Date() })
    .where(eq(discoverySources.id, id));
}

export async function recordSourceError(id: string, message: string) {
  await db
    .update(discoverySources)
    .set({ lastErrorAt: new Date(), lastError: message.slice(0, 500), errorCount: sql`${discoverySources.errorCount} + 1`, updatedAt: new Date() })
    .where(eq(discoverySources.id, id));
}
