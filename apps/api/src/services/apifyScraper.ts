import { eq, and, sql } from "drizzle-orm";
import { db } from "../db/client";
import { campaignScraperRuns, campaigns, leads } from "../db/schema";
import { env } from "../lib/env";
import { logger } from "../lib/logger";
import { dedupeBatch } from "../lib/cleaning";
import { recordLeadEvent } from "./leadEvents";
import {
  buildActorInput,
  listDatasetItems,
  normalizeActorItem,
  pollActorRun,
  startActorRun,
} from "./leadScraperService";
import { resolveScraperConfig } from "./scraperConfigs";
import {
  ingestNextMultiBatch,
  isTerminalAggregateScrapeStatus,
  pollMultiScrapeRun,
  startMultiScrapeRun,
} from "./multiScraperRunner";
import { getCurrentCampaignRunId, markRunStatus, syncCampaignRunStats } from "./campaignRuns";

const log = logger.child({ module: "apifyScraper" });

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

function scrapeRequestLimit(campaign: typeof campaigns.$inferSelect) {
  const target = Math.max(campaign.targetLeadCount, 1);
  const attempts = Math.max(campaign.scrapeTopUpAttempts ?? 0, 0);
  const requested = target + scrapeBuffer(target) * (attempts + 1);
  return Math.max(1, requested);
}

function selectedScraperIds(campaign: typeof campaigns.$inferSelect) {
  return Array.isArray(campaign.scraperConfigIds)
    ? campaign.scraperConfigIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
}

function usesMultiScraperRuns(campaign: typeof campaigns.$inferSelect) {
  return selectedScraperIds(campaign).length > 1;
}

/**
 * Kicks off a Google Maps scrape for a campaign. Idempotent: if the
 * campaign already has an apifyRunId recorded, does nothing (so calling
 * this again after a crash just resumes polling the existing run instead
 * of starting a duplicate, wasted Apify run).
 */
export async function startScrapeRun(campaignId: string, campaignRunId?: string | null) {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));
  if (usesMultiScraperRuns(campaign)) return await startMultiScrapeRun(campaignId, runId);

  if (campaign.apifyRunId) {
    log.info({ campaignId, runId: campaign.apifyRunId }, "scrape run already started, skipping");
    return campaign;
  }

  const scraper = await resolveScraperConfig(campaign.scraperConfigId);
  const remaining = Math.max(campaign.targetLeadCount - campaign.scrapedCount, 1);
  const limit = Math.max(remaining, scrapeRequestLimit(campaign));
  const actorInput = buildActorInput(scraper, {
    businessType: campaign.industry,
    location: campaign.location,
    limit,
    searchTerms: [campaign.industry],
  });

  log.info(
    {
      campaignId,
      industry: campaign.industry,
      location: campaign.location,
      remaining,
      requestedLimit: limit,
      scraper: scraper.name,
      actorId: scraper.actorId,
    },
    "starting Apify run"
  );
  await recordLeadEvent({
    campaignId,
    campaignRunId: runId,
    status: "Searching",
    message: `Scraping started for ${campaign.industry} in ${campaign.location}`,
    payload: {
      provider: scraper.provider,
      scraper: scraper.name,
      actorId: scraper.actorId,
      input: actorInput,
    },
  });

  const { run } = await startActorRun(scraper, {
    businessType: campaign.industry,
    location: campaign.location,
    limit,
    searchTerms: [campaign.industry],
  });

  await db.insert(campaignScraperRuns).values({
    campaignId,
    campaignRunId: runId,
    scraperConfigId: scraper.id,
    scraperName: scraper.name,
    provider: scraper.provider,
    actorId: scraper.actorId,
    status: "RUNNING",
    runId: run.id,
    datasetId: run.defaultDatasetId,
    apifyStatus: run.status,
    inputJson: actorInput,
    startedAt: new Date(),
  });

  await db
    .update(campaigns)
    .set({
      apifyRunId: run.id,
      apifyDatasetId: run.defaultDatasetId,
      apifyStatus: run.status,
      scraperConfigId: scraper.id,
      sourceProvider: "Apify",
      sourceScraper: scraper.name,
      sourceActorId: scraper.actorId,
      status: "SCRAPING",
      updatedAt: new Date(),
    })
    .where(eq(campaigns.id, campaignId));

  return { ...campaign, apifyRunId: run.id, apifyDatasetId: run.defaultDatasetId };
}

export type ApifyRunTerminalStatus = "SUCCEEDED" | "FAILED" | "ABORTED" | "TIMED-OUT";
const TERMINAL_STATUSES = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

/**
 * Polls the current run's status once and persists it. Returns the status
 * so the caller (queue job) can decide whether to reschedule itself.
 */
export async function pollScrapeRun(campaignId: string, campaignRunId?: string | null): Promise<string> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));
  if (usesMultiScraperRuns(campaign)) return await pollMultiScrapeRun(campaignId, runId);
  if (!campaign.apifyRunId) throw new Error(`Campaign ${campaignId} has no apifyRunId`);

  const scraper = await resolveScraperConfig(campaign.scraperConfigId);
  const run = await pollActorRun(scraper, campaign.apifyRunId);
  if (!run) throw new Error(`Apify run ${campaign.apifyRunId} not found`);

  await db
    .update(campaigns)
    .set({ apifyStatus: run.status, updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));

  return run.status;
}

export function isTerminalApifyStatus(status: string): status is ApifyRunTerminalStatus {
  if (isTerminalAggregateScrapeStatus(status)) return true;
  return TERMINAL_STATUSES.has(status);
}

async function countRunLeads(campaignId: string, campaignRunId?: string | null) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined));
  return row?.count ?? 0;
}

export async function prepareScrapeTopUpIfNeeded(campaignId: string, campaignRunId?: string | null): Promise<boolean> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));
  const currentTotal = await countRunLeads(campaignId, runId);
  const target = campaign.targetLeadCount;

  if (target <= 0 || currentTotal >= target) return false;
  if ((campaign.scrapeTopUpAttempts ?? 0) >= env.SCRAPE_TOP_UP_MAX_ATTEMPTS) {
    await recordLeadEvent({
      campaignId,
      campaignRunId: runId,
      status: "Skipped",
      message: `Lead target still short after ${campaign.scrapeTopUpAttempts} top-up scrape attempts: found ${currentTotal} of ${target}`,
    });
    return false;
  }

  const nextAttempt = (campaign.scrapeTopUpAttempts ?? 0) + 1;
  await db
    .update(campaigns)
    .set({
      status: "SCRAPING",
      scrapedCount: currentTotal,
      apifyRunId: null,
      apifyDatasetId: null,
      apifyStatus: null,
      scrapeIngestCursor: 0,
      scrapeTopUpAttempts: nextAttempt,
      lastScrapeUniqueCount: currentTotal,
      updatedAt: new Date(),
    })
    .where(eq(campaigns.id, campaignId));

  await recordLeadEvent({
    campaignId,
    campaignRunId: runId,
    status: "Searching",
    message: `Top-up scrape ${nextAttempt}/${env.SCRAPE_TOP_UP_MAX_ATTEMPTS}: found ${currentTotal} of ${target}, searching for ${target - currentTotal} more unique lead${target - currentTotal === 1 ? "" : "s"}`,
  });
  await markRunStatus(runId, "SCRAPING");
  return true;
}

/**
 * Resumable ingestion: pulls one batch of dataset items starting at
 * campaign.scrapeIngestCursor, cleans/dedupes them, upserts Leads, then
 * advances + persists the cursor. Safe to call repeatedly / after a crash —
 * it always resumes from the last persisted cursor rather than the start.
 *
 * Returns the number of raw items processed in this batch (0 means the
 * dataset has been fully ingested).
 */
export async function ingestNextBatch(campaignId: string, campaignRunId?: string | null): Promise<number> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) throw new Error(`Campaign ${campaignId} not found`);
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));
  if (usesMultiScraperRuns(campaign)) return await ingestNextMultiBatch(campaignId, runId);
  if (!campaign.apifyDatasetId) throw new Error(`Campaign ${campaignId} has no apifyDatasetId`);

  const scraper = await resolveScraperConfig(campaign.scraperConfigId);
  const { items } = await listDatasetItems(scraper, campaign.apifyDatasetId, campaign.scrapeIngestCursor, env.INGEST_BATCH_SIZE);

  if (items.length === 0) {
    await db
      .update(campaignScraperRuns)
      .set({ ingestCompleted: true, updatedAt: new Date() })
      .where(and(eq(campaignScraperRuns.campaignId, campaignId), eq(campaignScraperRuns.datasetId, campaign.apifyDatasetId)));
    await recordLeadEvent({
      campaignId,
      campaignRunId: runId,
      status: "Searching",
      message: "No more scraped leads to ingest",
    });
    return 0;
  }

  const cleaned = items
    .map((raw) => {
      return normalizeActorItem(raw as Record<string, unknown>, scraper);
    })
    .filter((r) => r.ok);

  const deduped = dedupeBatch(cleaned as (typeof cleaned[number] & { dedupeKey: string })[]);

  let inserted = 0;
  let storedCount = await countRunLeads(campaignId, runId);
  for (const result of deduped) {
    if (campaign.leadLimitMode !== "limit_per_scraper" && storedCount >= campaign.targetLeadCount) break;
    const rec = result.record!;
    // Global "don't store the same business twice" check (not just within
    // this campaign) — cheap indexed lookup on domain.
    const existing = rec.domain
      ? await db.select({ id: leads.id }).from(leads).where(eq(leads.domain, rec.domain)).limit(1)
      : [];
    if (existing.length > 0) {
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Skipped",
        message: `Skipped duplicate: ${rec.companyName}`,
        payload: {
          companyName: rec.companyName,
          website: rec.website,
          domain: rec.domain,
          source: "apify",
          sourceProvider: "Apify",
          sourceScraper: scraper.name,
          sourceActorId: scraper.actorId,
          sourceRunId: campaign.apifyRunId,
        },
      });
      continue;
    }

    const [insertedLead] = await db
      .insert(leads)
      .values({
        campaignId,
        campaignRunId: runId,
        companyName: rec.companyName,
        category: rec.category,
        website: rec.website,
        domain: rec.domain,
        email: rec.email,
        phone: rec.phone,
        address: rec.address,
        city: rec.city,
        state: rec.state,
        country: rec.country,
        googleMapsUrl: rec.googleMapsUrl,
        rating: rec.rating,
        reviewCount: rec.reviewCount,
        linkedin: rec.linkedin,
        facebook: rec.facebook,
        instagram: rec.instagram,
        contactPageUrl: rec.contactPageUrl,
        source: "apify",
        sourceProvider: "Apify",
        sourceScraper: scraper.name,
        sourceActorId: scraper.actorId,
        sourceRunId: campaign.apifyRunId,
        scrapeStatus: "SCRAPED",
      })
      .onConflictDoNothing({ target: [leads.campaignId, leads.domain] })
      .returning();

    if (!insertedLead) {
      await recordLeadEvent({
        campaignId,
        campaignRunId: runId,
        status: "Skipped",
        message: `Skipped duplicate: ${rec.companyName}`,
        payload: {
          companyName: rec.companyName,
          website: rec.website,
          domain: rec.domain,
          source: "apify",
          scraper: scraper.name,
          actorId: scraper.actorId,
        },
      });
      continue;
    }

    inserted++;
    storedCount++;
    await recordLeadEvent({
      campaignId,
      campaignRunId: runId,
      leadId: insertedLead.id,
      status: "Lead Found",
      message: `Found: ${insertedLead.companyName}`,
      payload: {
        companyName: insertedLead.companyName,
        source: insertedLead.source,
        provider: "Apify",
        scraper: scraper.name,
        actorId: scraper.actorId,
        runId: campaign.apifyRunId,
      },
    });
    await recordLeadEvent({
      campaignId,
      campaignRunId: runId,
      leadId: insertedLead.id,
      status: insertedLead.email ? "Email Found" : "Email Missing",
      message: insertedLead.email ? `Email found: ${insertedLead.email}` : `Email missing: ${insertedLead.companyName}`,
      payload: { email: insertedLead.email },
    });
    await recordLeadEvent({
      campaignId,
      campaignRunId: runId,
      leadId: insertedLead.id,
      status: "Lead Saved",
      message: `Lead saved: ${insertedLead.companyName}`,
    });
  }

  const newCursor = campaign.scrapeIngestCursor + items.length;
  await db
    .update(campaigns)
    .set({
      scrapeIngestCursor: newCursor,
      scrapedCount: storedCount,
      updatedAt: new Date(),
    })
    .where(eq(campaigns.id, campaignId));

  log.info(
    { campaignId, batchSize: items.length, inserted, newCursor },
    "ingested batch"
  );
  await syncCampaignRunStats(runId);

  return items.length;
}
