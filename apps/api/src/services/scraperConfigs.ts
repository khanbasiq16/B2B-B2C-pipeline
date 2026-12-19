import { ApifyClient } from "apify-client";
import { eq, desc, inArray } from "drizzle-orm";
import { db } from "../db/client";
import { scraperConfigs } from "../db/schema";
import { env } from "../lib/env";
import { encryptSecret, decryptSecret, maskSecret } from "./scraperCrypto";
import { DEFAULT_INPUT_TEMPLATE, DEFAULT_OUTPUT_MAPPING, SCRAPER_PRESETS } from "./scraperPresets";

export type ScraperStatus =
  | "Active"
  | "Connected"
  | "Not Tested"
  | "Error"
  | "Invalid Token"
  | "Actor Not Found"
  | "No Credits";

export interface ScraperFormInput {
  name: string;
  provider?: string;
  actorId: string;
  actorType?: string;
  description?: string | null;
  apiToken?: string;
  isActive?: boolean;
  capabilities?: string[];
  inputSchemaJson?: Record<string, unknown>;
  outputMappingJson?: Record<string, string>;
  preset?: keyof typeof SCRAPER_PRESETS;
}

export interface ResolvedScraperConfig {
  id: string | null;
  name: string;
  provider: "apify";
  actorId: string;
  actorType: string;
  apiToken: string;
  inputSchemaJson: Record<string, unknown>;
  outputMappingJson: Record<string, string>;
  capabilities: string[];
  isFallback: boolean;
}

export function serializeScraper(row: typeof scraperConfigs.$inferSelect) {
  return {
    ...row,
    tokenMasked: row.apiTokenEncrypted ? "************" : "",
    apiTokenEncrypted: undefined,
  };
}

function withPreset(input: ScraperFormInput) {
  const preset = SCRAPER_PRESETS[input.preset ?? "custom"] ?? SCRAPER_PRESETS.custom;
  return {
    provider: "apify",
    actorType: input.actorType || preset.actorType,
    capabilities: input.capabilities?.length ? input.capabilities : preset.capabilities,
    inputSchemaJson: input.inputSchemaJson ?? preset.inputSchemaJson,
    outputMappingJson: input.outputMappingJson ?? preset.outputMappingJson,
  };
}

export async function listScrapers() {
  const rows = await db.select().from(scraperConfigs).orderBy(desc(scraperConfigs.isActive), desc(scraperConfigs.createdAt));
  return rows.map(serializeScraper);
}

export async function getScraper(id: string) {
  const [row] = await db.select().from(scraperConfigs).where(eq(scraperConfigs.id, id));
  return row ?? null;
}

export async function createScraper(input: ScraperFormInput) {
  const preset = withPreset(input);
  const token = input.apiToken?.trim();
  const [row] = await db
    .insert(scraperConfigs)
    .values({
      name: input.name.trim(),
      provider: "apify",
      actorId: input.actorId.trim(),
      actorType: preset.actorType,
      description: input.description?.trim() || null,
      apiTokenEncrypted: token ? encryptSecret(token) : null,
      isActive: input.isActive ?? false,
      status: "Not Tested",
      capabilities: preset.capabilities,
      inputSchemaJson: preset.inputSchemaJson,
      outputMappingJson: preset.outputMappingJson,
    })
    .returning();

  return (await getScraper(row.id))!;
}

export async function updateScraper(id: string, input: Partial<ScraperFormInput>) {
  const existing = await getScraper(id);
  if (!existing) return null;
  const patch: Partial<typeof scraperConfigs.$inferInsert> = { updatedAt: new Date() };

  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.actorId !== undefined) patch.actorId = input.actorId.trim();
  if (input.actorType !== undefined) patch.actorType = input.actorType.trim();
  if (input.description !== undefined) patch.description = input.description?.trim() || null;
  if (input.isActive !== undefined) patch.isActive = input.isActive;
  if (input.capabilities !== undefined) patch.capabilities = input.capabilities;
  if (input.inputSchemaJson !== undefined) patch.inputSchemaJson = input.inputSchemaJson;
  if (input.outputMappingJson !== undefined) patch.outputMappingJson = input.outputMappingJson;
  if (input.apiToken && input.apiToken.trim() && !input.apiToken.includes("*")) {
    patch.apiTokenEncrypted = encryptSecret(input.apiToken.trim());
  }

  await db.update(scraperConfigs).set(patch).where(eq(scraperConfigs.id, id));
  return await getScraper(id);
}

export async function activateScraper(id: string) {
  await db.update(scraperConfigs).set({ isActive: true, updatedAt: new Date() }).where(eq(scraperConfigs.id, id));
}

export async function disableScraper(id: string) {
  await db.update(scraperConfigs).set({ isActive: false, updatedAt: new Date() }).where(eq(scraperConfigs.id, id));
}

export async function deleteScraper(id: string) {
  await db.delete(scraperConfigs).where(eq(scraperConfigs.id, id));
}

export async function resolveScraperConfig(scraperConfigId?: string | null): Promise<ResolvedScraperConfig> {
  const row = scraperConfigId
    ? await getScraper(scraperConfigId)
    : (await db.select().from(scraperConfigs).where(eq(scraperConfigs.isActive, true)).limit(1))[0];

  if (row) {
    const token = row.apiTokenEncrypted ? decryptSecret(row.apiTokenEncrypted) : env.APIFY_API_TOKEN;
    if (!token) throw new Error(`Scraper "${row.name}" has no Apify token and APIFY_API_TOKEN fallback is not set`);
    return {
      id: row.id,
      name: row.name,
      provider: "apify",
      actorId: row.actorId,
      actorType: row.actorType,
      apiToken: token,
      inputSchemaJson: row.inputSchemaJson as Record<string, unknown>,
      outputMappingJson: row.outputMappingJson as Record<string, string>,
      capabilities: row.capabilities as string[],
      isFallback: false,
    };
  }

  if (!env.APIFY_API_TOKEN) {
    throw new Error("No active scraper configured and APIFY_API_TOKEN fallback is not set");
  }
  return {
    id: null,
    name: "Environment fallback",
    provider: "apify",
    actorId: env.APIFY_ACTOR_ID,
    actorType: "Google Maps / Places",
    apiToken: env.APIFY_API_TOKEN,
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
    capabilities: ["Business Search", "Location Search", "Email Discovery", "Website", "Phone"],
    isFallback: true,
  };
}

export async function resolveScraperConfigs(scraperConfigIds?: string[] | null): Promise<ResolvedScraperConfig[]> {
  const ids = [...new Set((scraperConfigIds ?? []).filter(Boolean))];
  if (ids.length > 0) {
    const rows = await db.select().from(scraperConfigs).where(inArray(scraperConfigs.id, ids));
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    return Promise.all(
      ids.map(async (id) => {
        const row = rowsById.get(id);
        if (!row) throw new Error(`Selected scraper ${id} was not found`);
        const token = row.apiTokenEncrypted ? decryptSecret(row.apiTokenEncrypted) : env.APIFY_API_TOKEN;
        if (!token) throw new Error(`Scraper "${row.name}" has no Apify token and APIFY_API_TOKEN fallback is not set`);
        return {
          id: row.id,
          name: row.name,
          provider: "apify" as const,
          actorId: row.actorId,
          actorType: row.actorType,
          apiToken: token,
          inputSchemaJson: row.inputSchemaJson as Record<string, unknown>,
          outputMappingJson: row.outputMappingJson as Record<string, string>,
          capabilities: row.capabilities as string[],
          isFallback: false,
        };
      })
    );
  }

  const enabledRows = await db.select().from(scraperConfigs).where(eq(scraperConfigs.isActive, true)).orderBy(desc(scraperConfigs.createdAt));
  if (enabledRows.length > 0) {
    return Promise.all(enabledRows.map((row) => resolveScraperConfig(row.id)));
  }

  return [await resolveScraperConfig(null)];
}

export function getApifyClient(config: ResolvedScraperConfig) {
  return new ApifyClient({ token: config.apiToken });
}

export async function searchApifyStore(query: string, limit = 20) {
  const client = new ApifyClient({ token: env.APIFY_API_TOKEN || undefined });
  const { items } = await client.store().list({
    search: query,
    limit,
    includeUnrunnableActors: false,
  });

  return items.map((actor) => ({
    id: actor.id,
    name: actor.title || actor.name,
    actorId: `${actor.username}/${actor.name}`,
    developer: actor.username,
    description: actor.description || actor.readmeSummary || "",
    url: actor.url,
    pricingModel: actor.currentPricingInfo?.pricingModel ?? null,
  }));
}

export function classifyScraperError(err: unknown): { status: ScraperStatus; code: string; message: string } {
  const e = err as Error & { statusCode?: number; status?: number; type?: string };
  const message = e.message || "Unknown scraper error";
  const lower = message.toLowerCase();
  const statusCode = e.statusCode ?? e.status;
  if (statusCode === 401 || statusCode === 403 || lower.includes("token")) {
    return { status: "Invalid Token", code: "SCRAPER_AUTH_ERROR", message };
  }
  if (statusCode === 404 || lower.includes("not found")) {
    return { status: "Actor Not Found", code: "SCRAPER_ACTOR_NOT_FOUND", message };
  }
  if (lower.includes("credit") || lower.includes("insufficient")) {
    return { status: "No Credits", code: "SCRAPER_CREDIT_ERROR", message };
  }
  if (lower.includes("timeout") || lower.includes("timed out")) {
    return { status: "Error", code: "SCRAPER_TIMEOUT", message };
  }
  if (lower.includes("input")) {
    return { status: "Error", code: "SCRAPER_INPUT_INVALID", message };
  }
  return { status: "Error", code: "SCRAPER_RUN_FAILED", message };
}

export function maskScraperToken(row: typeof scraperConfigs.$inferSelect) {
  return row.apiTokenEncrypted ? maskSecret("configured-token") : "";
}
