import { Router } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db/client";
import { scraperConfigs } from "../db/schema";
import {
  activateScraper,
  classifyScraperError,
  createScraper,
  deleteScraper,
  disableScraper,
  getScraper,
  listScrapers,
  resolveScraperConfig,
  searchApifyStore,
  serializeScraper,
  updateScraper,
} from "../services/scraperConfigs";
import { DEFAULT_INPUT_TEMPLATE, DEFAULT_OUTPUT_MAPPING, SCRAPER_PRESETS } from "../services/scraperPresets";
import { runScraperTest } from "../services/leadScraperService";
import { env } from "../lib/env";
import { logger } from "../lib/logger";

const log = logger.child({ module: "routes:scrapers" });
export const scrapersRouter = Router();

const scraperSchema = z.object({
  name: z.string().min(1).max(160),
  provider: z.literal("apify").default("apify"),
  actorId: z.string().min(1).max(300),
  actorType: z.string().max(120).optional(),
  description: z.string().max(1000).optional().nullable(),
  apiToken: z.string().optional(),
  isActive: z.boolean().optional(),
  capabilities: z.array(z.string().min(1).max(80)).default([]),
  inputSchemaJson: z.record(z.unknown()).default(DEFAULT_INPUT_TEMPLATE),
  outputMappingJson: z.record(z.string()).default(DEFAULT_OUTPUT_MAPPING),
  preset: z.enum(["google_maps_places", "google_maps_email", "contact_discovery", "instagram_profile", "custom"]).optional(),
});

const patchScraperSchema = scraperSchema.partial();

function fallbackScraper() {
  return {
    id: null,
    name: "Environment fallback",
    provider: "apify",
    actorId: env.APIFY_ACTOR_ID,
    actorType: "Google Maps / Places",
    description: "Uses APIFY_API_TOKEN and APIFY_ACTOR_ID from .env when no database scraper is active.",
    isActive: false,
    status: env.APIFY_API_TOKEN ? "Connected" : "Error",
    capabilities: ["Business Search", "Location Search", "Email Discovery", "Website", "Phone"],
    inputSchemaJson: DEFAULT_INPUT_TEMPLATE,
    outputMappingJson: DEFAULT_OUTPUT_MAPPING,
    lastTestedAt: null,
    lastError: env.APIFY_API_TOKEN ? null : "APIFY_API_TOKEN is not set",
    tokenMasked: env.APIFY_API_TOKEN ? "************" : "",
    isFallback: true,
  };
}

scrapersRouter.get("/", async (_req, res) => {
  const rows = await listScrapers();
  const enabled = rows.filter((s) => s.isActive);
  const fallback = fallbackScraper();
  res.json({
    scrapers: rows,
    enabledScrapers: enabled,
    activeScraper: enabled[0] ?? fallback,
    fallbackScraper: fallback,
    presets: SCRAPER_PRESETS,
  });
});

scrapersRouter.get("/actors/search", async (req, res) => {
  const q = String(req.query.q ?? "").trim();
  if (!q) return res.json({ actors: [] });

  try {
    const actors = await searchApifyStore(q, 25);
    res.json({ actors });
  } catch (err) {
    const details = classifyScraperError(err);
    res.status(400).json({ error: details.message, code: details.code });
  }
});

scrapersRouter.post("/", async (req, res) => {
  const parsed = scraperSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid scraper config", details: parsed.error.flatten() });

  try {
    const row = await createScraper(parsed.data);
    res.status(201).json({ scraper: serializeScraper(row) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

scrapersRouter.patch("/:id", async (req, res) => {
  const parsed = patchScraperSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid scraper config", details: parsed.error.flatten() });

  try {
    const row = await updateScraper(req.params.id, parsed.data);
    if (!row) return res.status(404).json({ error: "not found" });
    res.json({ scraper: serializeScraper(row) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

scrapersRouter.post("/:id/activate", async (req, res) => {
  const row = await getScraper(req.params.id);
  if (!row) return res.status(404).json({ error: "not found" });
  await activateScraper(req.params.id);
  const updated = await getScraper(req.params.id);
  res.json({ scraper: serializeScraper(updated!) });
});

scrapersRouter.post("/:id/disable", async (req, res) => {
  const row = await getScraper(req.params.id);
  if (!row) return res.status(404).json({ error: "not found" });
  await disableScraper(req.params.id);
  const updated = await getScraper(req.params.id);
  res.json({ scraper: serializeScraper(updated!) });
});

scrapersRouter.delete("/:id", async (req, res) => {
  await deleteScraper(req.params.id);
  res.status(204).send();
});

scrapersRouter.post("/:id/test", async (req, res) => {
  const row = await getScraper(req.params.id);
  if (!row) return res.status(404).json({ error: "not found" });

  try {
    const config = await resolveScraperConfig(req.params.id);
    const result = await runScraperTest(config);
    await db
      .update(scraperConfigs)
      .set({ status: "Connected", lastError: null, lastTestedAt: new Date(), updatedAt: new Date() })
      .where(eq(scraperConfigs.id, req.params.id));
    res.json({ ok: true, result });
  } catch (err) {
    const details = classifyScraperError(err);
    await db
      .update(scraperConfigs)
      .set({ status: details.status, lastError: details.message, lastTestedAt: new Date(), updatedAt: new Date() })
      .where(eq(scraperConfigs.id, req.params.id));
    log.warn({ scraperId: req.params.id, actorId: row.actorId, code: details.code, error: details.message }, "scraper test failed");
    res.status(400).json({ error: details.message, code: details.code, status: details.status });
  }
});
