import { and, eq, or, sql } from "drizzle-orm";
import { db } from "../db/client";
import { campaignScraperRuns, campaigns, leads } from "../db/schema";
import { env } from "../lib/env";
import { dedupeBatch, type CleanedLeadRecord } from "../lib/cleaning";
import { logger } from "../lib/logger";
import { recordLeadEvent } from "./leadEvents";
import {
  buildActorInput,
  listDatasetItems,
  normalizeActorItem,
  pollActorRun,
  startActorRun,
} from "./leadScraperService";
import { DEFAULT_INPUT_TEMPLATE, DEFAULT_OUTPUT_MAPPING } from "./scraperPresets";
import { resolveScraperConfigs, type ResolvedScraperConfig } from "./scraperConfigs";
import { getCurrentCampaignRunId, syncCampaignRunStats } from "./campaignRuns";

const log = logger.child({ module: "multiScraperRunner" });

type CampaignRow = typeof campaigns.$inferSelect;
type RunRow = typeof campaignScraperRuns.$inferSelect;
type LeadRow = typeof leads.$inferSelect;

export type AggregateScrapeStatus = "RUNNING" | "SUCCEEDED" | "PARTIAL" | "FAILED";
const APIFY_TERMINAL = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function campaignSelectedIds(campaign: CampaignRow) {
  const ids = stringArray(campaign.scraperConfigIds);
  if (ids.length > 0) return [...new Set(ids)];
  return campaign.scraperConfigId ? [campaign.scraperConfigId] : [];
}

function envFallbackConfig(): ResolvedScraperConfig {
  if (!env.APIFY_API_TOKEN) throw new Error("No enabled scraper configured and APIFY_API_TOKEN fallback is not set");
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

function scrapeBuffer(target: number) {
  const percentExtra = Math.ceil(target * (env.SCRAPE_OVERFETCH_PERCENT / 100));
  return Math.max(
    0,
    Math.min(
      env.SCRAPE_OVERFETCH_MAX_EXTRA,
      Math.max(env.SCRAPE_OVERFETCH_MIN, percentExtra)
    )
  );
}

function scrapeRequestLimit(campaign: CampaignRow) {
  const target = Math.max(campaign.targetLeadCount, 1);
  const attempts = Math.max(campaign.scrapeTopUpAttempts ?? 0, 0);
  return target + scrapeBuffer(target) * (attempts + 1);
}

async function selectedScrapersForCampaign(campaign: CampaignRow) {
  const ids = campaignSelectedIds(campaign);
  if (ids.length > 0) return await resolveScraperConfigs(ids);
  return await resolveScraperConfigs(null);
}

async function configForRun(run: RunRow): Promise<ResolvedScraperConfig> {
  if (!run.scraperConfigId) return envFallbackConfig();
  const [config] = await resolveScraperConfigs([run.scraperConfigId]);
  if (!config) throw new Error(`Selected scraper ${run.scraperConfigId} was not found`);
  return config;
}

function perScraperLimit(campaign: CampaignRow, count: number) {
  const remaining = Math.max(campaign.targetLeadCount - campaign.scrapedCount, 1);
  if (campaign.leadLimitMode === "limit_per_scraper") return remaining;
  return Math.max(1, Math.ceil(Math.max(remaining, scrapeRequestLimit(campaign)) / Math.max(count, 1)));
}

async function countCampaignLeads(campaignId: string, campaignRunId?: string | null) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined));
  return row?.count ?? 0;
}

async function runLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(Math.max(1, limit), queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (item) await task(item);
    }
  });
  await Promise.all(workers);
}

async function ensureRunRows(campaign: CampaignRow, campaignRunId?: string | null) {
  const runId = campaignRunId ?? campaign.currentCampaignRunId;
  const existing = await db
    .select()
    .from(campaignScraperRuns)
    .where(and(eq(campaignScraperRuns.campaignId, campaign.id), runId ? eq(campaignScraperRuns.campaignRunId, runId) : undefined));
  if (existing.length > 0) {
    const currentTotal = await countCampaignLeads(campaign.id, runId);
    const allDrained = existing.every((row) => row.status === "FAILED" || (row.status === "COMPLETED" && row.ingestCompleted));
    const shouldAppendTopUpRows =
      campaign.status === "SCRAPING" &&
      currentTotal < campaign.targetLeadCount &&
      allDrained &&
      (campaign.scrapeTopUpAttempts ?? 0) > 0;
    if (!shouldAppendTopUpRows) return existing;
  }

  const scrapers = await selectedScrapersForCampaign(campaign);
  const limit = perScraperLimit(campaign, scrapers.length);
  const rows: RunRow[] = [...existing];

  for (const scraper of scrapers) {
    const inputJson = buildActorInput(scraper, {
      businessType: campaign.industry,
      location: campaign.location,
      limit,
      searchTerms: [campaign.industry],
    });
    const [row] = await db
      .insert(campaignScraperRuns)
      .values({
        campaignId: campaign.id,
        campaignRunId: runId,
        scraperConfigId: scraper.id,
        scraperName: scraper.name,
        provider: scraper.provider,
        actorId: scraper.actorId,
        status: campaign.apifyRunId && rows.length === 0 ? "RUNNING" : "PENDING",
        runId: campaign.apifyRunId && rows.length === 0 ? campaign.apifyRunId : null,
        datasetId: campaign.apifyDatasetId && rows.length === 0 ? campaign.apifyDatasetId : null,
        apifyStatus: campaign.apifyStatus && rows.length === 0 ? campaign.apifyStatus : null,
        inputJson,
        startedAt: campaign.apifyRunId && rows.length === 0 ? campaign.createdAt : null,
      })
      .returning();
    rows.push(row);
  }

  return rows;
}

export async function startMultiScrapeRun(campaignId: string, campaignRunId?: string | null) {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));

  const rows = await ensureRunRows(campaign, runId);
  const pending = rows.filter((row) => row.status === "PENDING");
  if (pending.length === 0) return campaign;

  await recordLeadEvent({
    campaignId,
    campaignRunId: runId,
    status: "Searching",
    message: `Starting ${pending.length} scraper${pending.length === 1 ? "" : "s"}`,
  });

  await runLimited(pending, env.MAX_CONCURRENT_SCRAPERS, async (runRow) => {
    try {
      const scraper = await configForRun(runRow);
      const limit = perScraperLimit(campaign, pending.length || rows.length);
      const { run, actorInput } = await startActorRun(scraper, {
        businessType: campaign.industry,
        location: campaign.location,
        limit,
        searchTerms: [campaign.industry],
      });

      await db
        .update(campaignScraperRuns)
        .set({
          status: "RUNNING",
          runId: run.id,
          datasetId: run.defaultDatasetId,
          apifyStatus: run.status,
          inputJson: actorInput,
          startedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(campaignScraperRuns.id, runRow.id));

      await db
        .update(campaigns)
        .set({
          apifyRunId: sql`coalesce(${campaigns.apifyRunId}, ${run.id})`,
          apifyDatasetId: sql`coalesce(${campaigns.apifyDatasetId}, ${run.defaultDatasetId})`,
          apifyStatus: run.status,
          scraperConfigId: sql`coalesce(${campaigns.scraperConfigId}, ${scraper.id})`,
          sourceProvider: "Apify",
          sourceScraper: sql`coalesce(${campaigns.sourceScraper}, ${scraper.name})`,
          sourceActorId: sql`coalesce(${campaigns.sourceActorId}, ${scraper.actorId})`,
          updatedAt: new Date(),
        })
        .where(eq(campaigns.id, campaignId));

      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Searching",
        message: `[${scraper.name}] Actor run started`,
        payload: { scraperRunId: runRow.id, runId: run.id, actorId: scraper.actorId },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown scraper start error";
      await db
        .update(campaignScraperRuns)
        .set({ status: "FAILED", error: message, completedAt: new Date(), updatedAt: new Date() })
        .where(eq(campaignScraperRuns.id, runRow.id));
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Error",
        message: `[${runRow.scraperName}] Failed to start: ${message}`,
        payload: { scraperRunId: runRow.id, error: message },
      });
      log.warn({ campaignId, scraperRunId: runRow.id, error: message }, "scraper run failed to start");
    }
  });

  return campaign;
}

export async function pollMultiScrapeRun(campaignId: string, campaignRunId?: string | null): Promise<AggregateScrapeStatus> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));
  await ensureRunRows(campaign, runId);

  const rows = await db
    .select()
    .from(campaignScraperRuns)
    .where(and(eq(campaignScraperRuns.campaignId, campaignId), runId ? eq(campaignScraperRuns.campaignRunId, runId) : undefined));
  for (const runRow of rows.filter((row) => row.status === "RUNNING" && row.runId)) {
    try {
      const scraper = await configForRun(runRow);
      const run = await pollActorRun(scraper, runRow.runId!);
      if (!run) throw new Error(`Apify run ${runRow.runId} not found`);

      const terminal = APIFY_TERMINAL.has(run.status);
      const succeeded = run.status === "SUCCEEDED";
      await db
        .update(campaignScraperRuns)
        .set({
          status: terminal ? (succeeded ? "COMPLETED" : "FAILED") : "RUNNING",
          datasetId: run.defaultDatasetId ?? runRow.datasetId,
          apifyStatus: run.status,
          error: terminal && !succeeded ? `Apify run ended with status ${run.status}` : null,
          completedAt: terminal ? new Date() : runRow.completedAt,
          updatedAt: new Date(),
        })
        .where(eq(campaignScraperRuns.id, runRow.id));

      if (terminal) {
        await recordLeadEvent({
          campaignId,
          campaignRunId: runId,
          status: succeeded ? "Searching" : "Error",
          message: `[${runRow.scraperName}] Actor run ${succeeded ? "completed" : `failed with ${run.status}`}`,
          payload: { scraperRunId: runRow.id, runId: runRow.runId, datasetId: run.defaultDatasetId },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown scraper poll error";
      await db
        .update(campaignScraperRuns)
        .set({ status: "FAILED", error: message, completedAt: new Date(), updatedAt: new Date() })
        .where(eq(campaignScraperRuns.id, runRow.id));
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Error",
        message: `[${runRow.scraperName}] Poll failed: ${message}`,
        payload: { scraperRunId: runRow.id, error: message },
      });
    }
  }

  const latest = await db
    .select()
    .from(campaignScraperRuns)
    .where(and(eq(campaignScraperRuns.campaignId, campaignId), runId ? eq(campaignScraperRuns.campaignRunId, runId) : undefined));
  const completed = latest.filter((row) => row.status === "COMPLETED").length;
  const failed = latest.filter((row) => row.status === "FAILED").length;
  const stillRunning = latest.some((row) => row.status === "PENDING" || row.status === "RUNNING");

  if (stillRunning) return "RUNNING";
  if (completed > 0 && failed > 0) return "PARTIAL";
  if (completed > 0) return "SUCCEEDED";
  return "FAILED";
}

export function isTerminalAggregateScrapeStatus(status: string) {
  return status === "SUCCEEDED" || status === "PARTIAL" || status === "FAILED";
}

function sourceForRun(scraper: ResolvedScraperConfig, run: RunRow) {
  return {
    scraperConfigId: scraper.id,
    scraperName: scraper.name,
    provider: "Apify",
    actorId: scraper.actorId,
    runId: run.runId,
    discoveredAt: new Date().toISOString(),
  };
}

async function findDuplicate(campaignId: string, campaignRunId: string | null | undefined, rec: CleanedLeadRecord) {
  const checks = [];
  if (rec.domain) checks.push(eq(leads.domain, rec.domain));
  if (rec.email) checks.push(eq(leads.email, rec.email));
  if (rec.phone) checks.push(eq(leads.phone, rec.phone));
  if (rec.companyName && rec.city) checks.push(and(eq(leads.companyName, rec.companyName), eq(leads.city, rec.city)));
  if (checks.length === 0) return null;

  const [row] = await db
    .select()
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined, or(...checks)!))
    .limit(1);
  return row ?? null;
}

function mergedLead(existing: LeadRow, rec: CleanedLeadRecord) {
  return {
    category: existing.category || rec.category,
    website: existing.website || rec.website,
    domain: existing.domain || rec.domain,
    email: existing.email || rec.email,
    phone: existing.phone || rec.phone,
    address: existing.address || rec.address,
    city: existing.city || rec.city,
    state: existing.state || rec.state,
    country: existing.country || rec.country,
    googleMapsUrl: existing.googleMapsUrl || rec.googleMapsUrl,
    rating: existing.rating ?? rec.rating,
    reviewCount: existing.reviewCount ?? rec.reviewCount,
    linkedin: existing.linkedin || rec.linkedin,
    facebook: existing.facebook || rec.facebook,
    instagram: existing.instagram || rec.instagram,
    contactPageUrl: existing.contactPageUrl || rec.contactPageUrl,
    updatedAt: new Date(),
  };
}

function appendSource(existing: LeadRow, source: ReturnType<typeof sourceForRun>) {
  const sources = Array.isArray(existing.leadSources) ? existing.leadSources : [];
  const seen = sources.some((item) => item.actorId === source.actorId && item.runId === source.runId);
  return seen ? sources : [...sources, source];
}

export async function ingestNextMultiBatch(campaignId: string, campaignRunId?: string | null): Promise<number> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));

  const rows = await db
    .select()
    .from(campaignScraperRuns)
    .where(and(eq(campaignScraperRuns.campaignId, campaignId), runId ? eq(campaignScraperRuns.campaignRunId, runId) : undefined));
  if (rows.length === 0) throw new Error(`Campaign ${campaignId} has no scraper run records`);

  const runnable = rows.filter((row) => row.status === "COMPLETED" && row.datasetId && !row.ingestCompleted);
  if (runnable.length === 0) return 0;

  const currentTotal = await countCampaignLeads(campaignId, runId);
  if (campaign.leadLimitMode !== "limit_per_scraper" && currentTotal >= campaign.targetLeadCount) {
    await db
      .update(campaignScraperRuns)
      .set({ ingestCompleted: true, updatedAt: new Date() })
      .where(or(...runnable.map((row) => eq(campaignScraperRuns.id, row.id)))!);
    return 0;
  }

  for (const nextRun of runnable) {
    const scraper = await configForRun(nextRun);
    const freshTotal = await countCampaignLeads(campaignId, runId);
    const remaining = Math.max(campaign.targetLeadCount - freshTotal, 1);
    const limit = campaign.leadLimitMode === "limit_per_scraper" ? env.INGEST_BATCH_SIZE : Math.min(env.INGEST_BATCH_SIZE, remaining);
    const { items } = await listDatasetItems(scraper, nextRun.datasetId!, nextRun.ingestCursor, limit);

    if (items.length === 0) {
      await db
        .update(campaignScraperRuns)
        .set({ ingestCompleted: true, updatedAt: new Date() })
        .where(eq(campaignScraperRuns.id, nextRun.id));
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Searching",
        message: `[${nextRun.scraperName}] Dataset fully ingested`,
        payload: { scraperRunId: nextRun.id },
      });
      continue;
    }

    const cleaned = dedupeBatch(
      items
        .map((raw) => normalizeActorItem(raw as Record<string, unknown>, scraper))
        .filter((result) => result.ok && result.record) as Array<ReturnType<typeof normalizeActorItem> & { dedupeKey: string }>
    );

    let inserted = 0;
    let merged = 0;
    const source = sourceForRun(scraper, nextRun);

    for (const result of cleaned) {
      const rec = result.record!;
      const existing = await findDuplicate(campaignId, runId, rec);
      if (existing) {
        await db
          .update(leads)
          .set({
            ...mergedLead(existing, rec),
            sourceScraper: existing.sourceScraper || scraper.name,
            sourceActorId: existing.sourceActorId || scraper.actorId,
            sourceRunId: existing.sourceRunId || nextRun.runId,
            leadSources: appendSource(existing, source),
          })
          .where(eq(leads.id, existing.id));
        merged++;
        await recordLeadEvent({
          campaignId,
          campaignRunId: runId,
          leadId: existing.id,
          status: "Skipped",
          message: `[${scraper.name}] Duplicate matched: ${existing.companyName}; merged source data`,
          payload: { scraperRunId: nextRun.id, source },
        });
        continue;
      }

      const [insertedLead] = await db
        .insert(leads)
        .values({
          campaignId,
          campaignRunId: runId,
          ...rec,
          source: "apify",
          sourceProvider: "Apify",
          sourceScraper: scraper.name,
          sourceActorId: scraper.actorId,
          sourceRunId: nextRun.runId,
          leadSources: [source],
          scrapeStatus: "SCRAPED",
        })
        .onConflictDoNothing({ target: [leads.campaignId, leads.domain] })
        .returning();

      if (!insertedLead) {
        const conflicted = await findDuplicate(campaignId, runId, rec);
        if (conflicted) {
          await db.update(leads).set({ ...mergedLead(conflicted, rec), leadSources: appendSource(conflicted, source) }).where(eq(leads.id, conflicted.id));
          merged++;
        }
        continue;
      }

      inserted++;
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        leadId: insertedLead.id,
        status: "Lead Found",
        message: `[${scraper.name}] Found: ${insertedLead.companyName}`,
        payload: { scraperRunId: nextRun.id, source },
      });
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        leadId: insertedLead.id,
        status: insertedLead.email ? "Email Found" : "Email Missing",
        message: insertedLead.email ? `[${scraper.name}] Email found: ${insertedLead.email}` : `[${scraper.name}] Email missing: ${insertedLead.companyName}`,
        payload: { scraperRunId: nextRun.id, email: insertedLead.email },
      });
    }

    await db
      .update(campaignScraperRuns)
      .set({
        ingestCursor: nextRun.ingestCursor + items.length,
        leadsReturned: nextRun.leadsReturned + items.length,
        uniqueLeadsAdded: nextRun.uniqueLeadsAdded + inserted,
        duplicatesMerged: nextRun.duplicatesMerged + merged,
        updatedAt: new Date(),
      })
      .where(eq(campaignScraperRuns.id, nextRun.id));

    await db
      .update(campaigns)
      .set({ scrapedCount: await countCampaignLeads(campaignId, runId), updatedAt: new Date() })
      .where(eq(campaigns.id, campaignId));

    log.info({ campaignId, scraperRunId: nextRun.id, raw: items.length, inserted, merged }, "multi-scraper batch ingested");
    await syncCampaignRunStats(runId);
    return items.length;
  }

  return 0;
}
