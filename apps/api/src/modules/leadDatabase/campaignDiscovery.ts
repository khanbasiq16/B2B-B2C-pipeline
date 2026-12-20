import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { businessLeads, campaigns, discoveryJobs, leads } from "../../db/schema";
import { logger } from "../../lib/logger";
import { recordLeadEvent } from "../../services/leadEvents";
import { addLeadsToCampaign } from "./campaignLink";
import { countryCodeFor, countryNameFor } from "./countries";
import { categoriesNamedIn } from "./classification/taxonomy";
import { cancelJob, createDiscoveryJob, jobStats, pauseJob, resumeJob } from "./jobs";
import { listSources } from "./sources/registry";

const log = logger.child({ module: "leadDatabase:campaignDiscovery" });

type Campaign = typeof campaigns.$inferSelect;
type Job = typeof discoveryJobs.$inferSelect;

/** Statuses of a discovery job that is still working (or paused and may resume). */
const LIVE_JOB = ["PENDING", "QUEUED", "RUNNING", "PAUSED"];
/** Lead statuses good enough to hand to a campaign (it still checks email/WhatsApp itself). */
const CAMPAIGN_READY = ["QUALIFIED", "PARTIALLY_ENRICHED"];
/** Preferred discovery sources, in order; only enabled, configured ones are used. */
const PREFERRED_SOURCES = ["overpass", "brave_search", "open_knowledge", "local_index"];
/** Discovery looks for more than the campaign needs: many kept leads publish no usable email. */
const OVERSAMPLE = 3;

/** "Austin, Texas, United States" → city/state/country; the last part is the country when it is one. */
export function campaignLocation(location: string | null | undefined) {
  const parts = (location ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const code = countryCodeFor(parts[parts.length - 1]);
  const rest = code ? parts.slice(0, -1) : parts;
  return {
    countryCode: code ?? undefined,
    country: code ? (countryNameFor(code) ?? parts[parts.length - 1]) : undefined,
    state: rest.length >= 2 ? rest[rest.length - 1] : rest[0],
    city: rest.length >= 2 ? rest[0] : undefined,
  };
}

/** Discovery job input built from a campaign's industry, keywords, location and target. */
export async function discoveryInputFor(campaign: Campaign) {
  const available = (await listSources()).filter((s) => s.enabled && s.configured && s.role === "discovery");
  const sources = PREFERRED_SOURCES.filter((id) => available.some((s) => s.id === id));
  const keywords = (campaign.searchKeywords ?? []).map((k) => k.trim()).filter(Boolean).slice(0, 20);
  const loc = campaignLocation(campaign.location);
  // "Roofing Contractors" means contractors: manufacturers and distributors are not what the campaign wants.
  const namedTypes = categoriesNamedIn([campaign.industry, ...keywords]);
  return {
    name: `Campaign: ${campaign.name}`,
    category: campaign.industry,
    keywords: keywords.length ? keywords : [campaign.industry],
    locations: loc ? [loc] : [],
    sources,
    requireWebsite: true,
    targetLeadCount: Math.max(1, campaign.targetLeadCount * OVERSAMPLE),
    minRelevance: 40,
    expandLinks: true,
    ...(namedTypes.length ? { options: { qualification: { businessTypes: namedTypes } } } : {}),
  };
}

export async function linkedJobs(campaignId: string, campaignRunId?: string | null): Promise<Job[]> {
  return db
    .select()
    .from(discoveryJobs)
    .where(and(eq(discoveryJobs.campaignId, campaignId), campaignRunId ? eq(discoveryJobs.campaignRunId, campaignRunId) : undefined))
    .orderBy(desc(discoveryJobs.createdAt));
}

/** True while a discovery job is still filling this campaign run — the campaign waits for it. */
export async function campaignDiscoveryActive(campaignId: string, campaignRunId: string | null): Promise<boolean> {
  const jobs = await linkedJobs(campaignId, campaignRunId);
  return jobs.some((j) => LIVE_JOB.includes(j.status));
}

async function runLeadCount(campaignId: string, campaignRunId: string | null) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined));
  return row?.n ?? 0;
}

/**
 * Lead Database campaign started with no leads picked by hand: run Lead Discovery for it.
 * Returns the job, or null when leads were already added (they are used as they are).
 */
export async function startCampaignDiscovery(campaign: Campaign, campaignRunId: string | null, actor = "campaign"): Promise<Job | null> {
  if (campaign.discoveryMode !== "lead_database") return null;
  if ((await runLeadCount(campaign.id, campaignRunId)) > 0) return null;
  const existing = await linkedJobs(campaign.id, campaignRunId);
  const live = existing.find((j) => LIVE_JOB.includes(j.status));
  if (live) {
    if (live.status === "PAUSED") await resumeJob(live.id);
    return live;
  }
  const input = await discoveryInputFor(campaign);
  if (!input.sources.length) {
    await recordLeadEvent({ campaignId: campaign.id, campaignRunId, status: "Error", message: "Lead Discovery could not start: no discovery source is enabled and configured (Lead Discovery → Sources)" });
    return null;
  }
  try {
    const job = await createDiscoveryJob(input, actor, { campaignId: campaign.id, campaignRunId });
    await recordLeadEvent({
      campaignId: campaign.id,
      campaignRunId,
      status: "Searching",
      message: `Lead Discovery started for this campaign: "${input.keywords.join(", ")}" in ${campaign.location} via ${input.sources.join(", ")} (job ${job.id})`,
      payload: { discoveryJobId: job.id },
    });
    log.info({ campaignId: campaign.id, jobId: job.id, sources: input.sources }, "campaign discovery job started");
    return job;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordLeadEvent({ campaignId: campaign.id, campaignRunId, status: "Error", message: `Lead Discovery could not start: ${message}` });
    log.error({ err, campaignId: campaign.id }, "campaign discovery job failed to start");
    return null;
  }
}

/** Called each time a linked job decides a lead: qualified leads join the campaign run straight away. */
export async function addDiscoveredLeadToCampaign(job: Job, businessLeadId: string, status: string) {
  if (!job.campaignId || !CAMPAIGN_READY.includes(status)) return;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, job.campaignId));
  if (!campaign || campaign.currentCampaignRunId !== job.campaignRunId || campaign.status !== "ENRICHING") return;
  const have = await runLeadCount(campaign.id, job.campaignRunId);
  if (have >= campaign.targetLeadCount) return;

  try {
    const result = await addLeadsToCampaign({ campaignId: campaign.id, businessLeadIds: [businessLeadId], excludeDuplicates: true, actor: "Lead Discovery" });
    if (result.skipped.length) {
      const [lead] = await db.select({ name: businessLeads.companyName, domain: businessLeads.domain }).from(businessLeads).where(eq(businessLeads.id, businessLeadId));
      await recordLeadEvent({
        campaignId: campaign.id,
        campaignRunId: job.campaignRunId,
        status: "Skipped",
        message: `${lead?.name ?? "Lead"}${lead?.domain ? ` (${lead.domain})` : ""} not added: ${result.skipped[0].reason}`,
      });
    }
    if (result.added && have + result.added >= campaign.targetLeadCount && LIVE_JOB.includes(job.status)) {
      await recordLeadEvent({ campaignId: campaign.id, campaignRunId: job.campaignRunId, status: "Campaign Updated", message: `Target of ${campaign.targetLeadCount} lead(s) reached — stopping Lead Discovery` });
      await cancelJob(job.id);
    }
  } catch (err) {
    log.error({ err, campaignId: campaign.id, businessLeadId }, "could not add a discovered lead to its campaign");
  }
}

/** A linked job finished or was cancelled: summarise it on the campaign and let the campaign advance. */
export async function onDiscoveryJobFinished(jobId: string) {
  const [job] = await db.select().from(discoveryJobs).where(eq(discoveryJobs.id, jobId));
  if (!job?.campaignId) return;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, job.campaignId));
  if (!campaign || campaign.currentCampaignRunId !== job.campaignRunId) return;
  const added = await runLeadCount(campaign.id, job.campaignRunId);
  // Cancelled jobs keep no final stats: count from the results.
  const s: Record<string, number> = job.stats && Object.keys(job.stats).length ? job.stats : await jobStats(job.id);
  await recordLeadEvent({
    campaignId: campaign.id,
    campaignRunId: job.campaignRunId,
    status: added ? "Campaign Updated" : "Error",
    message: `Lead Discovery ${job.status.toLowerCase().replace(/_/g, " ")}: ${s.discovered ?? 0} found, ${(s.qualified ?? 0) + (s.partiallyEnriched ?? 0)} qualified, ${added} added to this campaign`,
  });
  if (campaign.status === "ENRICHING") {
    const { maybeAdvanceCampaign } = await import("../../queues/orchestrator");
    await maybeAdvanceCampaign(campaign.id);
  }
}

/** Keeps a campaign's discovery in step with Pause / Resume / Stop / Delete. */
export async function setCampaignDiscovery(campaignId: string, action: "pause" | "resume" | "cancel") {
  const jobs = await db
    .select()
    .from(discoveryJobs)
    .where(and(eq(discoveryJobs.campaignId, campaignId), inArray(discoveryJobs.status, LIVE_JOB)));
  for (const j of jobs) {
    try {
      if (action === "pause" && j.status !== "PAUSED") await pauseJob(j.id);
      else if (action === "resume" && j.status === "PAUSED") await resumeJob(j.id);
      else if (action === "cancel") await cancelJob(j.id);
    } catch (err) {
      log.warn({ err, jobId: j.id, action }, "could not change a campaign's discovery job");
    }
  }
}
