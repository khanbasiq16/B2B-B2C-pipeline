import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { businessLeads, discoveryJobSources, discoveryJobs, discoveryResults } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { discoveryCrawlQueue, discoverySourceQueue } from "../../queues/queues";
import { countryCodeFor, countryNameFor } from "./countries";
import { logJobEvent } from "./jobEvents";
import { webSearchQueries, knowledgeSearchQueries } from "./classification/queries";
import { describeBusinessTypes } from "./classification/qualification";
import { jobTaxonomy, settingsForJob } from "./classification/service";
import { getAdapter } from "./sources/registry";

const log = logger.child({ module: "leadDatabase:jobs" });

export const JOB_STATUSES = ["PENDING", "QUEUED", "RUNNING", "PAUSED", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"] as const;
export const TERMINAL_JOB_STATUSES = ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"];
const ACTIVE = ["QUEUED", "RUNNING"];
const TERMINAL_SOURCE = ["COMPLETED", "FAILED", "SKIPPED"];

export const createJobSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  industry: z.string().trim().max(200).optional().nullable(),
  category: z.string().trim().max(200).optional().nullable(),
  keywords: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  locations: z
    .array(
      z.object({
        country: z.string().trim().max(100).optional(),
        countryCode: z.string().trim().length(2).optional(),
        state: z.string().trim().max(100).optional(),
        city: z.string().trim().max(100).optional(),
      })
    )
    .max(20)
    .default([]),
  sources: z.array(z.string().min(1).max(100)).min(1).max(10),
  seedUrls: z.array(z.string().trim().min(3).max(500)).max(5000).default([]),
  requireWebsite: z.boolean().default(true),
  targetLeadCount: z.number().int().min(1).max(100_000),
  minLeadScore: z.number().int().min(0).max(100).default(0),
  /** 0 disables relevance filtering; default 40 for keyword (search) sources, 0 for seed URLs only. */
  minRelevance: z.number().int().min(0).max(100).optional(),
  expandLinks: z.boolean().default(false),
  /** Custom Crawler: what to extract and whether to classify with AI. Missing = on (AI classification = off). */
  options: z
    .object({
      extractEmails: z.boolean().optional(),
      extractPhones: z.boolean().optional(),
      extractBusinessInfo: z.boolean().optional(),
      extractSocial: z.boolean().optional(),
      discoverContactPages: z.boolean().optional(),
      aiClassification: z.boolean().optional(),
      customCrawler: z.boolean().optional(),
      qualification: z
        .object({
          businessTypes: z.array(z.enum(["CONTRACTOR", "SUPPLIER", "MANUFACTURER", "RELATED"])).min(1).max(4).optional(),
          minIndustryRelevance: z.number().int().min(0).max(100).optional(),
          minBusinessTypeConfidence: z.number().int().min(0).max(100).optional(),
          countryRequirement: z.enum(["CONFIRMED", "LIKELY"]).optional(),
        })
        .optional(),
    })
    .default({}),
  maxDepth: z.number().int().min(0).max(4).default(env.CRAWLER_MAX_DEPTH),
  maxPagesPerDomain: z.number().int().min(1).max(30).default(env.CRAWLER_MAX_PAGES_PER_DOMAIN),
});
export type CreateJobInput = z.infer<typeof createJobSchema>;

export class JobError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Public data sources (Overpass especially) are often briefly overloaded, so a
 * source gets more and longer retries than other queues: 30s, 1m, 2m, 4m, 8m.
 * The saved cursor means a retry resumes where it stopped.
 */
export const SOURCE_JOB_ATTEMPTS = 6;
export const SOURCE_JOB_BACKOFF = { type: "exponential" as const, delay: 30_000 };

export async function enqueueSource(jobId: string, sourceId: string, delay = 0) {
  await discoverySourceQueue.add(
    "source",
    { jobId, sourceId },
    { jobId: `dsrc-${jobId}-${sourceId}-${Date.now()}`, delay, attempts: SOURCE_JOB_ATTEMPTS, backoff: SOURCE_JOB_BACKOFF }
  );
}

export async function enqueueCrawl(jobId: string, businessLeadId: string, delay = 0) {
  // One queued crawl per lead at a time, whichever job found it.
  await discoveryCrawlQueue.add("crawl", { jobId, businessLeadId }, { jobId: `dcrawl-${businessLeadId}`, delay });
}

export async function createDiscoveryJob(raw: unknown, createdBy: string | null, link?: { campaignId: string; campaignRunId: string | null }) {
  const parsed = createJobSchema.safeParse(raw);
  if (!parsed.success) throw new JobError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const input = parsed.data;
  let sources = [...new Set(input.sources)];
  const notes: string[] = [];
  // "Website list" ticked without URLs next to other sources: run the others instead of refusing the job.
  if (sources.includes("url_list") && input.seedUrls.length === 0 && sources.length > 1) {
    sources = sources.filter((s) => s !== "url_list");
    notes.push("Website list was selected without URLs, so it was left out");
  }
  for (const id of sources) {
    const entry = await getAdapter(id);
    if (!entry) throw new JobError(400, `unknown source: ${id}`);
    if (!entry.enabled) throw new JobError(400, `source is disabled: ${id}`);
    if (entry.adapter.getSourceMetadata().role !== "discovery") throw new JobError(400, `${id} enriches leads but cannot discover them`);
  }
  if (sources.includes("url_list") && input.seedUrls.length === 0) throw new JobError(400, "the website list source needs at least one URL");
  if (!input.industry && !input.category && input.keywords.length === 0 && !(sources.length === 1 && sources[0] === "url_list")) {
    throw new JobError(400, "give an industry, category or keyword");
  }
  const locations = input.locations.map((l) => {
    const code = l.countryCode?.toUpperCase() ?? countryCodeFor(l.country) ?? undefined;
    return { ...l, countryCode: code, country: l.country ?? countryNameFor(code) ?? undefined };
  });
  const unknownCountry = input.locations.find((l, i) => l.country && !locations[i].countryCode);
  if (unknownCountry) throw new JobError(400, `unknown country: ${unknownCountry.country}`);

  const subject = input.category ?? input.industry ?? input.keywords[0] ?? "Websites";
  const where = locations.map((l) => l.city ?? l.state ?? l.country).filter(Boolean).join(", ");
  const keywordSearch = sources.some((s) => s !== "url_list");
  const [job] = await db
    .insert(discoveryJobs)
    .values({
      name: input.name ?? `${subject}${where ? ` in ${where}` : ""}`,
      status: "QUEUED",
      industry: input.industry ?? null,
      category: input.category ?? null,
      keywords: input.keywords,
      locations,
      sources,
      seedUrls: input.seedUrls,
      requireWebsite: input.requireWebsite,
      targetLeadCount: Math.min(input.targetLeadCount, env.DISCOVERY_MAX_LEADS_PER_JOB),
      minLeadScore: input.minLeadScore,
      minRelevance: input.minRelevance ?? (keywordSearch ? 40 : 0),
      expandLinks: input.expandLinks,
      options: input.options,
      maxDepth: input.maxDepth,
      maxPagesPerDomain: input.maxPagesPerDomain,
      createdBy,
      campaignId: link?.campaignId ?? null,
      campaignRunId: link?.campaignRunId ?? null,
    })
    .returning();
  await db.insert(discoveryJobSources).values(sources.map((sourceId) => ({ jobId: job.id, sourceId })));
  await logJobEvent(job.id, "info", "job", `Job created: "${job.name}", target ${job.targetLeadCount} lead(s), sources: ${sources.join(", ")}`);
  for (const n of notes) await logJobEvent(job.id, "warning", "job", n);
  if (keywordSearch) {
    const tax = jobTaxonomy(job);
    const settings = settingsForJob(job);
    await logJobEvent(
      job.id,
      "info",
      "plan",
      `Industry: ${tax.label}${tax.id.startsWith("generic:") ? " (built from your keywords)" : ""} · looking for ${describeBusinessTypes(settings.businessTypes, tax)} · qualify at industry relevance ≥ ${settings.minIndustryRelevance}, business type confidence ≥ ${settings.minBusinessTypeConfidence}; below ${settings.reviewFloor} is rejected`,
      { taxonomy: tax.id, settings }
    );
    for (const loc of locations.length ? locations : [{} as (typeof locations)[number]]) {
      const place = [loc.city, loc.state].filter(Boolean).join(", ") || null;
      const base = { keywords: input.keywords, category: input.category, industry: input.industry, countryCode: loc.countryCode, countryName: loc.country, place, businessTypes: settings.businessTypes };
      const web = webSearchQueries(base);
      const wiki = knowledgeSearchQueries(base);
      const where = [loc.city, loc.state, loc.country].filter(Boolean).join(", ");
      if (sources.includes("brave_search")) await logJobEvent(job.id, "info", "plan", `Web search plan${where ? ` for ${where}` : ""}: ${web.map((q) => `"${q}"`).join(", ")}`, { queries: web });
      if (sources.includes("open_knowledge")) await logJobEvent(job.id, "info", "plan", `Wikipedia search plan${where ? ` for ${where}` : ""}: ${wiki.map((q) => `"${q}"`).join(", ")}`, { queries: wiki });
    }
    await logJobEvent(job.id, "info", "plan", job.minRelevance > 0 ? "Qualification on: unrelated results are rejected before crawling, the rest are classified after crawling" : "Qualification filter off: every result is kept (still classified)");
  }
  for (const s of sources) await enqueueSource(job.id, s);
  log.info({ jobId: job.id, sources, target: job.targetLeadCount }, "discovery job created");
  return job;
}

export async function getJob(jobId: string) {
  const [job] = await db.select().from(discoveryJobs).where(eq(discoveryJobs.id, jobId));
  return job ?? null;
}

/** Live statistics for a job (never loads all leads into memory). */
export async function jobStats(jobId: string) {
  const [r] = await db
    .select({
      results: sql<number>`count(*)::int`,
      skipped: sql<number>`count(*) filter (where ${discoveryResults.outcome} = 'SKIPPED')::int`,
      duplicates: sql<number>`count(*) filter (where ${discoveryResults.outcome} in ('MERGED','FLAGGED'))::int`,
      discovered: sql<number>`count(distinct ${discoveryResults.businessLeadId})::int`,
      relevant: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${relevantResult(jobId)} and ${discoveryResults.relevance} is not null)::int`,
      qualified: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'QUALIFIED')::int`,
      partiallyEnriched: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'PARTIALLY_ENRICHED')::int`,
      needsReview: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'NEEDS_REVIEW')::int`,
      contactMissing: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'CONTACT_MISSING')::int`,
      crawlFailed: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'CRAWL_FAILED')::int`,
      rejected: sql<number>`(count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.leadStatus} = 'REJECTED') + count(*) filter (where ${discoveryResults.outcome} = 'SKIPPED' and ${discoveryResults.skipReason} is not null and ${discoveryResults.skipReason} not in ('no website', 'website is a directory/social site or invalid')))::int`,
      irrelevant: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where not ${relevantResult(jobId)})::int`,
      viaLinks: sql<number>`count(distinct ${discoveryResults.businessLeadId}) filter (where ${discoveryResults.sourceId} = 'link_graph')::int`,
    })
    .from(discoveryResults)
    .where(eq(discoveryResults.jobId, jobId));
  const job = await getJob(jobId);
  const [l] = await db
    .select({
      crawled: sql<number>`count(*) filter (where ${businessLeads.crawlStatus} = 'CRAWLED')::int`,
      pendingCrawl: sql<number>`count(*) filter (where ${businessLeads.crawlStatus} = 'PENDING')::int`,
      failedUrls: sql<number>`count(*) filter (where ${businessLeads.crawlStatus} = 'FAILED')::int`,
      emails: sql<number>`count(*) filter (where ${businessLeads.email} is not null)::int`,
      phones: sql<number>`count(*) filter (where ${businessLeads.phone} is not null)::int`,
      validLeads: sql<number>`count(*) filter (where ${businessLeads.duplicateOfId} is null and ${businessLeads.email} is not null and ${businessLeads.emailStatus} not in ('INVALID','DISPOSABLE') and coalesce(${businessLeads.leadScore}, 0) >= ${job?.minLeadScore ?? 0})::int`,
    })
    .from(businessLeads)
    .where(sql`${businessLeads.id} in (select ${discoveryResults.businessLeadId} from ${discoveryResults} where ${discoveryResults.jobId} = ${jobId} and ${relevantResult(jobId)})`);
  const [s] = await db
    .select({ failedSources: sql<number>`count(*) filter (where ${discoveryJobSources.status} in ('FAILED','SKIPPED'))::int` })
    .from(discoveryJobSources)
    .where(eq(discoveryJobSources.jobId, jobId));
  return { ...r, ...l, errors: s.failedSources };
}

/**
 * Results that are this job's leads: everything except REJECTED (undecided results count until decided).
 * Results decided before lead statuses existed fall back to the old relevance threshold.
 * A job whose filter is off (min relevance 0) keeps everything.
 */
export function relevantResult(jobId: string) {
  const min = sql`(select ${discoveryJobs.minRelevance} from ${discoveryJobs} where ${discoveryJobs.id} = ${jobId})`;
  return sql`(${min} = 0 or (case when ${discoveryResults.leadStatus} is not null then ${discoveryResults.leadStatus} <> 'REJECTED' else (${discoveryResults.relevance} is null or ${discoveryResults.relevance} >= ${min}) end))`;
}

export async function jobLeadCount(jobId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(distinct ${discoveryResults.businessLeadId})::int` })
    .from(discoveryResults)
    .where(and(eq(discoveryResults.jobId, jobId), ne(discoveryResults.outcome, "SKIPPED"), relevantResult(jobId)));
  return r.n;
}

export async function addJobWarning(jobId: string, warning: string) {
  await db
    .update(discoveryJobs)
    .set({ warnings: sql`(${discoveryJobs.warnings} || ${JSON.stringify([warning.slice(0, 300)])}::jsonb)`, updatedAt: new Date() })
    .where(eq(discoveryJobs.id, jobId));
}

/** Completes the job once every source is done and no crawl is pending. Safe to call repeatedly. */
export async function maybeCompleteJob(jobId: string) {
  const job = await getJob(jobId);
  if (!job || !ACTIVE.includes(job.status)) return;
  const sources = await db.select().from(discoveryJobSources).where(eq(discoveryJobSources.jobId, jobId));
  if (sources.some((s) => !TERMINAL_SOURCE.includes(s.status))) return;
  const stats = await jobStats(jobId);
  if (stats.pendingCrawl > 0) return;
  const allFailed = sources.every((s) => s.status !== "COMPLETED");
  const status = allFailed && stats.discovered === 0 ? "FAILED" : allFailed || stats.errors > 0 || stats.failedUrls > 0 || job.warnings.length > 0 ? "COMPLETED_WITH_WARNINGS" : "COMPLETED";
  const done = await db
    .update(discoveryJobs)
    .set({ status, stats, completedAt: new Date(), updatedAt: new Date(), error: status === "FAILED" ? "every source failed or was unavailable" : null })
    .where(and(eq(discoveryJobs.id, jobId), inArray(discoveryJobs.status, ACTIVE)))
    .returning({ id: discoveryJobs.id });
  if (done.length) {
    log.info({ jobId, status, stats }, "discovery job finished");
    const level = status === "FAILED" ? "error" : status === "COMPLETED" ? "success" : "warning";
    await logJobEvent(jobId, level, "job", `Job ${status.toLowerCase().replace(/_/g, " ")}: ${stats.discovered} lead(s), ${stats.emails} with email, ${stats.phones} with phone`, { status });
    await notifyCampaign(jobId);
  }
}

/** Jobs that reference a lead and are still active (a crawl can finish several). */
export async function activeJobsForLead(leadId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ jobId: discoveryResults.jobId })
    .from(discoveryResults)
    .innerJoin(discoveryJobs, eq(discoveryJobs.id, discoveryResults.jobId))
    .where(and(eq(discoveryResults.businessLeadId, leadId), inArray(discoveryJobs.status, [...ACTIVE, "PAUSED"])));
  return rows.map((r) => r.jobId);
}

async function pendingCrawlLeads(jobId: string, statuses = ["PENDING"]) {
  return db
    .selectDistinct({ id: businessLeads.id })
    .from(businessLeads)
    .innerJoin(discoveryResults, eq(discoveryResults.businessLeadId, businessLeads.id))
    .where(and(eq(discoveryResults.jobId, jobId), inArray(businessLeads.crawlStatus, statuses)));
}

/** Re-enqueues everything still outstanding; used by resume, retry and worker restart. */
export async function requeueOutstanding(jobId: string) {
  const sources = await db
    .select()
    .from(discoveryJobSources)
    .where(and(eq(discoveryJobSources.jobId, jobId), inArray(discoveryJobSources.status, ["PENDING", "RUNNING"])));
  for (const s of sources) await enqueueSource(jobId, s.sourceId);
  for (const l of await pendingCrawlLeads(jobId)) await enqueueCrawl(jobId, l.id);
  await maybeCompleteJob(jobId);
}

async function setStatus(jobId: string, from: string[], to: string) {
  const rows = await db
    .update(discoveryJobs)
    .set({ status: to, updatedAt: new Date(), ...(TERMINAL_JOB_STATUSES.includes(to) ? { completedAt: new Date() } : {}) })
    .where(and(eq(discoveryJobs.id, jobId), inArray(discoveryJobs.status, from)))
    .returning();
  if (rows.length === 0) {
    const job = await getJob(jobId);
    if (!job) throw new JobError(404, "job not found");
    throw new JobError(409, `cannot change a ${job.status} job to ${to}`);
  }
  return rows[0];
}

export async function pauseJob(id: string) {
  const job = await setStatus(id, ["QUEUED", "RUNNING"], "PAUSED");
  await logJobEvent(id, "info", "job", "Job paused");
  return job;
}

export async function resumeJob(id: string) {
  const job = await setStatus(id, ["PAUSED"], "RUNNING");
  await logJobEvent(id, "info", "job", "Job resumed");
  await requeueOutstanding(id);
  return job;
}

export async function cancelJob(id: string) {
  const job = await setStatus(id, ["PENDING", "QUEUED", "RUNNING", "PAUSED"], "CANCELLED");
  await db
    .update(discoveryJobSources)
    .set({ status: "SKIPPED", error: "job cancelled", completedAt: new Date() })
    .where(and(eq(discoveryJobSources.jobId, id), inArray(discoveryJobSources.status, ["PENDING", "RUNNING"])));
  await logJobEvent(id, "warning", "job", "Job cancelled");
  await notifyCampaign(id);
  return job;
}

/** A finished/cancelled job lets the campaign it feeds (if any) move on. Loaded lazily: campaignDiscovery imports this module. */
async function notifyCampaign(jobId: string) {
  try {
    const { onDiscoveryJobFinished } = await import("./campaignDiscovery");
    await onDiscoveryJobFinished(jobId);
  } catch (err) {
    log.error({ err, jobId }, "could not notify the campaign of a finished discovery job");
  }
}

/** Retries failed sources and failed website crawls of a job. */
export async function retryJob(id: string) {
  const job = await getJob(id);
  if (!job) throw new JobError(404, "job not found");
  if (["RUNNING", "QUEUED"].includes(job.status)) throw new JobError(409, "job is still running");
  const failedLeads = await pendingCrawlLeads(id, ["FAILED"]);
  if (failedLeads.length) {
    await db
      .update(businessLeads)
      .set({ crawlStatus: "PENDING", crawlError: null, updatedAt: new Date() })
      .where(inArray(businessLeads.id, failedLeads.map((l) => l.id)));
  }
  await db
    .update(discoveryJobSources)
    .set({ status: "PENDING", error: null, completedAt: null })
    .where(and(eq(discoveryJobSources.jobId, id), eq(discoveryJobSources.status, "FAILED")));
  await db
    .update(discoveryJobs)
    .set({ status: "RUNNING", completedAt: null, error: null, warnings: [], updatedAt: new Date() })
    .where(eq(discoveryJobs.id, id));
  await logJobEvent(id, "info", "job", `Retry started: failed sources and ${failedLeads.length} failed crawl(s) re-queued`);
  await requeueOutstanding(id);
  return { retriedCrawls: failedLeads.length };
}

/** Deletes a finished job and its result history. Leads in the Lead Database are kept. */
export async function deleteJob(id: string) {
  const job = await getJob(id);
  if (!job) throw new JobError(404, "job not found");
  if (!TERMINAL_JOB_STATUSES.includes(job.status) && job.status !== "PAUSED") throw new JobError(409, "pause or cancel the job before deleting it");
  await db.delete(discoveryJobs).where(eq(discoveryJobs.id, id));
}

/** Worker boot: resume every job that was mid-flight. */
export async function recoverDiscoveryJobs() {
  const jobs = await db.select({ id: discoveryJobs.id }).from(discoveryJobs).where(inArray(discoveryJobs.status, ACTIVE));
  for (const j of jobs) await requeueOutstanding(j.id);
  if (jobs.length) log.info({ count: jobs.length }, "recovered in-flight discovery jobs");
  return jobs.length;
}
