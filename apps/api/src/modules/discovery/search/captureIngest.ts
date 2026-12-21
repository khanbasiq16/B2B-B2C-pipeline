import { createHash } from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { advertisingEvidence, businessSources, campaigns, discoveryCaptures, leads } from "../../../db/schema";
import { logger } from "../../../lib/logger";
import { ensureCampaignRun } from "../../../services/campaignRuns";
import { recordLeadEvent } from "../../../services/leadEvents";
import { parseGoogleSerp } from "./serpParser";
import { candidatesFromSerp, type SearchCandidate } from "./candidates";

const log = logger.child({ module: "discovery:capture" });

/** Statuses in which a search-capture campaign still accepts new results. */
export const CAPTURE_OPEN_STATUSES = ["DRAFT", "ENRICHING", "PAUSED"] as const;

export class CaptureError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface CaptureSummary {
  captureId: string;
  duplicate: boolean;
  query: string | null;
  organic: number;
  sponsored: number;
  local: number;
  verifiedAdvertisers: number;
  leadsCreated: number;
  leadsMerged: number;
  skipped: number;
  warnings: string[];
}

type LeadRow = typeof leads.$inferSelect;

function leadSourceEntry(captureId: string, query: string | null, observedAt: Date, sourceType: string) {
  return {
    scraperConfigId: null,
    scraperName: `Google Search${sourceType === "GOOGLE_SEARCH_SPONSORED" ? " (sponsored)" : ""}: ${query ?? "unknown query"}`,
    provider: "google_search",
    actorId: "chrome-extension",
    runId: captureId,
    discoveredAt: observedAt.toISOString(),
  };
}

/**
 * Inserts a lead for the candidate's domain or returns the existing one.
 * The (campaign_id, domain) unique index makes this safe under concurrent
 * captures: a losing insert falls through to the select.
 */
async function upsertLead(
  campaign: typeof campaigns.$inferSelect,
  runId: string,
  c: SearchCandidate,
  source: ReturnType<typeof leadSourceEntry>
): Promise<{ lead: LeadRow; created: boolean } | { lead: null; reason: string }> {
  const [inserted] = await db
    .insert(leads)
    .values({
      campaignId: campaign.id,
      campaignRunId: runId,
      companyName: c.companyName ?? c.domain!,
      website: c.website,
      domain: c.domain,
      phone: c.phone,
      source: "google_search",
      sourceProvider: "Google Search (Chrome extension)",
      sourceScraper: "Google Search capture",
      sourceRunId: source.runId,
      leadSources: [source],
      scrapeStatus: "SCRAPED",
      qualificationStatus: "PENDING",
      emailDiscoveryStatus: "PENDING",
      emailGenerationStatus: "PENDING",
      emailStatus: "NOT_READY",
    })
    .onConflictDoNothing({ target: [leads.campaignId, leads.domain] })
    .returning();
  if (inserted) return { lead: inserted, created: true };

  const [existing] = await db
    .select()
    .from(leads)
    .where(and(eq(leads.campaignId, campaign.id), eq(leads.domain, c.domain!)))
    .limit(1);
  if (!existing) return { lead: null, reason: "lead conflict could not be resolved" };
  if (existing.campaignRunId !== runId) return { lead: null, reason: "already a lead in an earlier run of this campaign" };

  // Atomic append in SQL: concurrent captures merging into the same lead must
  // not overwrite each other's source entries (read-modify-write loses some).
  const key = JSON.stringify([{ runId: source.runId, scraperName: source.scraperName }]);
  await db
    .update(leads)
    .set({
      leadSources: sql`coalesce(${leads.leadSources}, '[]'::jsonb) || ${JSON.stringify([source])}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(leads.id, existing.id), sql`not (coalesce(${leads.leadSources}, '[]'::jsonb) @> ${key}::jsonb)`));
  return { lead: existing, created: false };
}

export async function ingestSearchCapture(input: {
  campaignId: string;
  pageUrl: string;
  html: string;
  query?: string;
  capturedAt?: string;
}): Promise<CaptureSummary> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, input.campaignId));
  if (!campaign) throw new CaptureError(404, "campaign not found");
  if (campaign.discoveryMode !== "search_capture") {
    throw new CaptureError(409, "this campaign uses Apify scrapers; create a campaign with discovery mode 'Google Search (Chrome extension)'");
  }
  if (!(CAPTURE_OPEN_STATUSES as readonly string[]).includes(campaign.status)) {
    throw new CaptureError(409, `campaign is ${campaign.status}; captures are accepted only before qualification starts (re-run the campaign to capture more)`);
  }

  const contentHash = createHash("sha256").update(input.html).digest("hex");
  const [dup] = await db
    .select()
    .from(discoveryCaptures)
    .where(and(eq(discoveryCaptures.campaignId, campaign.id), eq(discoveryCaptures.contentHash, contentHash)))
    .limit(1);
  if (dup) {
    return {
      captureId: dup.id,
      duplicate: true,
      query: dup.query,
      organic: dup.organicCount,
      sponsored: dup.sponsoredCount,
      local: 0,
      verifiedAdvertisers: 0,
      leadsCreated: 0,
      leadsMerged: 0,
      skipped: 0,
      warnings: ["this page was already captured"],
    };
  }

  const serp = parseGoogleSerp(input.html, input.pageUrl);
  if (serp.blocked) throw new CaptureError(422, "Google showed a CAPTCHA page; solve it in your browser, then capture again");

  const run = await ensureCampaignRun(campaign);
  const observedAt = input.capturedAt ? new Date(input.capturedAt) : new Date();
  const query = input.query?.trim() || serp.query;
  const candidates = candidatesFromSerp(serp);

  const [capture] = await db
    .insert(discoveryCaptures)
    .values({
      campaignId: campaign.id,
      campaignRunId: run.id,
      query,
      pageUrl: input.pageUrl,
      contentHash,
      capturedAt: observedAt,
      organicCount: serp.organic.length,
      sponsoredCount: serp.sponsored.length,
      warning: serp.warnings.join("; ") || null,
    })
    .onConflictDoNothing({ target: [discoveryCaptures.campaignId, discoveryCaptures.contentHash] })
    .returning();
  if (!capture) throw new CaptureError(409, "this page is being captured already");

  const [{ count: existingCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaign.id), eq(leads.campaignRunId, run.id)));
  let runLeadCount = existingCount;

  let created = 0;
  let merged = 0;
  let skipped = 0;
  let verified = 0;
  const newLeadIds: string[] = [];

  for (const c of candidates) {
    let leadId: string | null = null;
    let outcome: "CREATED" | "MERGED" | "SKIPPED" = "SKIPPED";
    let skipReason = c.skipReason;

    if (!skipReason) {
      const existsInRun = await db
        .select({ id: leads.id })
        .from(leads)
        .where(and(eq(leads.campaignId, campaign.id), eq(leads.domain, c.domain!)))
        .limit(1);
      if (existsInRun.length === 0 && runLeadCount >= campaign.targetLeadCount) {
        skipReason = `target of ${campaign.targetLeadCount} leads reached`;
      } else {
        const source = leadSourceEntry(capture.id, query, observedAt, c.sourceType);
        const res = await upsertLead(campaign, run.id, c, source);
        if (res.lead) {
          leadId = res.lead.id;
          outcome = res.created ? "CREATED" : "MERGED";
          if (res.created) {
            created++;
            runLeadCount++;
            newLeadIds.push(res.lead.id);
            await recordLeadEvent({
              campaignId: campaign.id,
              campaignRunId: run.id,
              leadId: res.lead.id,
              status: "Lead Found",
              message: `[Google ${c.sourceType === "GOOGLE_SEARCH_SPONSORED" ? "ad" : c.sourceType === "GOOGLE_LOCAL_PACK" ? "local" : "search"}] Found: ${res.lead.companyName} (${c.domain})`,
              payload: { captureId: capture.id, query, sourceType: c.sourceType, position: c.position },
            });
          } else {
            merged++;
          }
        } else {
          skipReason = res.reason;
        }
      }
    }
    if (outcome === "SKIPPED") skipped++;

    await db
      .insert(businessSources)
      .values({
        campaignId: campaign.id,
        captureId: capture.id,
        leadId,
        sourceType: c.sourceType,
        position: c.position,
        title: c.title,
        snippet: c.snippet,
        url: c.url,
        domain: c.domain,
        outcome,
        skipReason,
        details: c.details,
        observedAt,
      })
      .onConflictDoNothing();

    // Evidence is recorded for every ad observed, even when the advertiser
    // was skipped as a lead — the observation itself is the fact.
    if (c.ad) {
      if (c.ad.status === "VERIFIED") verified++;
      await db.insert(advertisingEvidence).values({
        campaignId: campaign.id,
        leadId,
        captureId: capture.id,
        category: "GOOGLE_SEARCH_SPONSORED",
        platform: "google_search",
        status: c.ad.status,
        advertiserName: c.ad.advertiserName,
        adHeadline: c.ad.headline,
        adDescription: c.ad.description,
        displayUrl: c.ad.displayUrl,
        landingPageUrl: c.ad.landingPageUrl,
        domain: c.domain,
        sourceQuery: query,
        sourceUrl: input.pageUrl,
        verificationMethod: c.ad.verificationMethod,
        evidenceHtml: c.ad.evidenceHtml,
        observedAt,
      });
    }
  }

  await db
    .update(discoveryCaptures)
    .set({ leadsCreated: created, leadsMerged: merged, skippedCount: skipped })
    .where(eq(discoveryCaptures.id, capture.id));
  await db
    .update(campaigns)
    .set({ scrapedCount: runLeadCount, updatedAt: new Date() })
    .where(eq(campaigns.id, campaign.id));
  await recordLeadEvent({
    campaignId: campaign.id,
    campaignRunId: run.id,
    status: "Searching",
    message: `Captured "${query ?? "search"}": ${serp.organic.length} organic, ${serp.sponsored.length} sponsored, ${serp.local.length} local → ${created} new leads, ${merged} merged, ${skipped} skipped`,
    payload: { captureId: capture.id },
  });

  // Strict sequential pipeline: captured leads are NOT crawled for email
  // discovery before Qualification. Stage 2 (Qualification) runs first when
  // the campaign starts, then hands off to Stage 3 (Email Discovery).
  log.info({ campaignId: campaign.id, captureId: capture.id, created, merged, skipped, verified }, "search capture ingested");
  return {
    captureId: capture.id,
    duplicate: false,
    query,
    organic: serp.organic.length,
    sponsored: serp.sponsored.length,
    local: serp.local.length,
    verifiedAdvertisers: verified,
    leadsCreated: created,
    leadsMerged: merged,
    skipped,
    warnings: serp.warnings,
  };
}
