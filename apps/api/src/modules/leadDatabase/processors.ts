import { and, eq } from "drizzle-orm";
import { db } from "../../db/client";
import { discoveryJobSources, discoveryJobs } from "../../db/schema";
import { env } from "../../lib/env";
import { logger } from "../../lib/logger";
import { DomainBusyError } from "../discovery/crawler/crawlLead";
import { enrichBusinessLead, SiteSlowDownError, type EnrichOptions } from "./enrich";
import { ingestBusiness } from "./ingest";
import { logJobEvent } from "./jobEvents";
import { applyRelevance, expandFromLinks, LINK_GRAPH_SOURCE } from "./keyword/jobRelevance";
import { isDirectoryDomain } from "../discovery/search/directories";
import { normalizeDomain } from "../../lib/cleaning";
import { prequalifyCandidate } from "./classification/service";
import { activeJobsForLead, addJobWarning, enqueueCrawl, getJob, jobLeadCount, maybeCompleteJob } from "./jobs";
import { queriesForJob } from "./sources/queryBuilder";
import { getAdapter, recordSourceError, recordSourceSuccess } from "./sources/registry";
import { sourceContext, waitForSourceSlot } from "./sources/context";
import { SourceError, type DiscoveryQuery, type SourceContext } from "./sources/types";

const log = logger.child({ module: "leadDatabase:processors" });

/** Thrown when work must wait (job paused, domain busy); the worker re-queues with a delay. */
export class DeferJob extends Error {
  constructor(public delayMs: number, reason: string) {
    super(reason);
    this.name = "DeferJob";
  }
}

/** Human label for a query, e.g. "dentist in Austin, TX, US". */
export function describeQuery(q: DiscoveryQuery): string {
  const what = [q.category, ...q.keywords].filter(Boolean)[0] ?? q.industry ?? "businesses";
  const where = [q.location.city, q.location.state, q.location.countryCode ?? q.location.country].filter(Boolean).join(", ");
  return where ? `${what} in ${where}` : String(what);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

async function crawlSummary(businessLeadId: string) {
  const { businessContacts, businessLeads } = await import("../../db/schema");
  const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, businessLeadId));
  if (!lead) return null;
  const contacts = await db.select({ type: businessContacts.type }).from(businessContacts).where(eq(businessContacts.businessLeadId, businessLeadId));
  return {
    lead,
    emails: contacts.filter((c) => c.type === "EMAIL").length,
    phones: contacts.filter((c) => c.type === "PHONE").length,
  };
}

/** Sources whose results are matched by keyword, not located by the source. */
const KEYWORD_SOURCES = new Set(["open_knowledge", "local_index", "brave_search", LINK_GRAPH_SOURCE]);

/**
 * Cheap checks before a search result is stored and crawled: directories,
 * news sites, and businesses whose search metadata already shows they are
 * unrelated (a city, a stadium, a hotel chain). Uncertain results are crawled.
 */
function preCheck(job: NonNullable<Awaited<ReturnType<typeof getJob>>>, nb: Parameters<typeof prequalifyCandidate>[1]): { reject: string | null; summary: string | null } {
  const domain = nb.website ? normalizeDomain(nb.website) : null;
  if (!domain) return { reject: job.requireWebsite ? "no website" : null, summary: null };
  if (isDirectoryDomain(domain)) return { reject: "directory, marketplace or social site", summary: null };
  if (/(news|times|post|herald|tribune|journal|magazine|blog|wiki|gazette|review)s?\./i.test(`${domain}.`)) return { reject: "news or reference site", summary: null };
  const p = prequalifyCandidate(job, nb, domain);
  return { reject: p.reject, summary: p.summary };
}

interface SourceCursor {
  q: number;
  page: unknown | null;
}

/**
 * Runs one source of one job: every query (location), every page, until the
 * target is reached. The cursor is saved after each page, so a worker restart
 * or a pause resumes where it stopped. A failing query is recorded and the
 * next query continues; a failing source never stops other sources.
 */
export async function processSourceJob(jobId: string, sourceId: string, ctxOverride?: Partial<SourceContext>) {
  let job = await getJob(jobId);
  if (!job || ["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "CANCELLED"].includes(job.status)) return;
  if (job.status === "PAUSED") throw new DeferJob(15_000, "job paused");
  await db.update(discoveryJobs).set({ status: "RUNNING", startedAt: job.startedAt ?? new Date(), updatedAt: new Date() }).where(and(eq(discoveryJobs.id, jobId), eq(discoveryJobs.status, "QUEUED")));

  const [js] = await db.select().from(discoveryJobSources).where(and(eq(discoveryJobSources.jobId, jobId), eq(discoveryJobSources.sourceId, sourceId)));
  if (!js || ["COMPLETED", "FAILED", "SKIPPED"].includes(js.status)) {
    await maybeCompleteJob(jobId);
    return;
  }
  let found = js.recordsFound;
  const finish = async (status: "COMPLETED" | "SKIPPED" | "FAILED", error?: string) => {
    await db.update(discoveryJobSources).set({ status, error: error ?? null, completedAt: new Date() }).where(eq(discoveryJobSources.id, js.id));
    if (error) await addJobWarning(jobId, `${sourceId}: ${error}`);
    if (status === "COMPLETED") await logJobEvent(jobId, "success", "source", `${sourceId}: finished, ${found} record(s) processed`, { sourceId, found });
    else await logJobEvent(jobId, status === "FAILED" ? "error" : "warning", "source", `${sourceId}: ${status.toLowerCase()} — ${error ?? ""}`, { sourceId });
    await maybeCompleteJob(jobId);
  };

  const entry = await getAdapter(sourceId);
  if (!entry || !entry.enabled) return finish("SKIPPED", "source not found or disabled");
  const ctx: SourceContext = { ...sourceContext(entry.config), ...ctxOverride };
  const availability = await entry.adapter.validateAvailability(ctx);
  if (!availability.available) return finish("SKIPPED", `not available: ${availability.reason}`);
  const meta = entry.adapter.getSourceMetadata();

  await db.update(discoveryJobSources).set({ status: "RUNNING", startedAt: js.startedAt ?? new Date() }).where(eq(discoveryJobSources.id, js.id));
  await logJobEvent(jobId, "info", "source", `${entry.adapter.name}: started`, { sourceId });
  const target = Math.min(job.targetLeadCount, env.DISCOVERY_MAX_LEADS_PER_JOB);
  const queries = queriesForJob(job, Math.min(target, 500));
  let cursor: SourceCursor = (js.cursor as SourceCursor | null) ?? { q: 0, page: null };
  let failedQueries = 0;

  while (cursor.q < queries.length) {
    job = await getJob(jobId);
    if (!job || job.status === "CANCELLED") return;
    if (job.status === "PAUSED") throw new DeferJob(15_000, "job paused");
    if ((await jobLeadCount(jobId)) >= target) break;

    await waitForSourceSlot(sourceId, meta.minIntervalMs);
    const label = describeQuery(queries[cursor.q]);
    if (cursor.page === null) await logJobEvent(jobId, "info", "search", `${sourceId}: searching for ${label} — location ${cursor.q + 1}/${queries.length}`, { sourceId, query: cursor.q + 1 });
    let page;
    try {
      page = await entry.adapter.search(queries[cursor.q], cursor.page, ctx);
    } catch (err) {
      if (err instanceof SourceError && !err.retryable) {
        failedQueries++;
        await addJobWarning(jobId, `${sourceId} query ${cursor.q + 1}: ${err.message}`);
        await logJobEvent(jobId, "warning", "search", `${sourceId}: query failed, moving on — ${err.message}`, { sourceId });
        cursor = { q: cursor.q + 1, page: null };
        await db.update(discoveryJobSources).set({ cursor }).where(eq(discoveryJobSources.id, js.id));
        continue;
      }
      await logJobEvent(jobId, "warning", "retry", `${sourceId}: ${(err as Error).message}`, { sourceId });
      throw err; // retryable: BullMQ retries with backoff from the saved cursor
    }

    await logJobEvent(jobId, "info", "search", `${sourceId}: "${page.label ?? label}" → ${page.records.length} result(s)`, { sourceId, count: page.records.length });
    for (const raw of page.records) {
      const nb = entry.adapter.normalize(raw, queries[cursor.q]);
      if (!nb) continue;
      const check = job.minRelevance > 0 ? preCheck(job, nb) : { reject: null, summary: null };
      const r = await ingestBusiness(jobId, sourceId, nb, {
        requireWebsite: job.requireWebsite,
        // A keyword search's location is a filter, not a fact about each result: never stamp it on the lead.
        defaultCountry: KEYWORD_SOURCES.has(sourceId) ? null : queries[cursor.q].location.countryCode ?? null,
        recrawlDays: env.DISCOVERY_RECRAWL_DAYS,
        rejectReason: check.reject,
      });
      found++;
      const who = nb.website ? `${nb.companyName} (${hostOf(nb.website)})` : nb.companyName;
      const via = nb.searchMeta ? ` — found via "${nb.searchMeta.query}"${nb.searchMeta.rank ? ` (#${nb.searchMeta.rank})` : ""}` : "";
      if (r.outcome === "SKIPPED" && check.reject) await logJobEvent(jobId, "info", "qualify", `REJECTED before crawl: ${who} — ${check.reject}`, { sourceId, reason: check.reject });
      else if (r.outcome === "CREATED") await logJobEvent(jobId, "success", "lead", `New lead: ${who}${via}${check.summary ? ` · ${check.summary.split(": ").slice(1).join(": ")}` : ""}`, { leadId: r.businessLeadId });
      else if (r.outcome === "MERGED") await logJobEvent(jobId, "info", "lead", `Already known, merged: ${who}`, { leadId: r.businessLeadId });
      else if (r.outcome === "FLAGGED") await logJobEvent(jobId, "warning", "lead", `Possible duplicate flagged for review: ${who}`, { leadId: r.businessLeadId });
      else await logJobEvent(jobId, "info", "lead", `Skipped ${who}: ${r.skipReason ?? "filtered"}`);
      if (r.businessLeadId && r.needsCrawl) await enqueueCrawl(jobId, r.businessLeadId);
      else if (r.businessLeadId) await applyRelevance(job, r.businessLeadId); // crawled recently: score from stored text
    }
    // Sources with several phrasings per location (cursor = next phrasing) continue even after an empty page.
    const multiPhrase = sourceId === "open_knowledge" || sourceId === "brave_search";
    cursor = page.nextCursor !== null && (page.records.length > 0 || multiPhrase) ? { q: cursor.q, page: page.nextCursor } : { q: cursor.q + 1, page: null };
    await db.update(discoveryJobSources).set({ cursor, recordsFound: found }).where(eq(discoveryJobSources.id, js.id));
  }

  await recordSourceSuccess(sourceId, found - js.recordsFound);
  if (failedQueries > 0 && failedQueries === queries.length) return finish("FAILED", "every query failed");
  return finish("COMPLETED");
}

/** Called when BullMQ gives up on a source job. */
export async function failSourceJob(jobId: string, sourceId: string, message: string) {
  await db
    .update(discoveryJobSources)
    .set({ status: "FAILED", error: message.slice(0, 500), completedAt: new Date() })
    .where(and(eq(discoveryJobSources.jobId, jobId), eq(discoveryJobSources.sourceId, sourceId)));
  await recordSourceError(sourceId, message);
  await logJobEvent(jobId, "error", "source", `${sourceId}: gave up after all retries — ${message}`, { sourceId });
  await addJobWarning(jobId, `${sourceId} failed: ${message}`);
  await maybeCompleteJob(jobId);
}

/** Crawls/enriches one lead, then lets every job waiting on it complete. */
export async function processCrawlJob(jobId: string, businessLeadId: string, opts: EnrichOptions = {}) {
  const job = await getJob(jobId);
  if (job?.status === "PAUSED") throw new DeferJob(15_000, "job paused");
  if (job?.status === "CANCELLED") return;
  const before = await crawlSummary(businessLeadId);
  const site = before?.lead.domain ?? (before?.lead.website ? hostOf(before.lead.website) : businessLeadId);
  if (before?.lead.crawlStatus === "PENDING") await logJobEvent(jobId, "info", "crawl", `Crawling ${site}`, { leadId: businessLeadId });
  let result;
  try {
    result = await enrichBusinessLead(businessLeadId, job, opts);
  } catch (err) {
    if (err instanceof DomainBusyError) throw new DeferJob(20_000, err.message);
    if (err instanceof SiteSlowDownError) {
      await logJobEvent(jobId, "warning", "retry", `${site} asked us to slow down (${err.message.split("answered ")[1] ?? "429"}); trying again in ${Math.round(err.delayMs / 60_000)} min`, { leadId: businessLeadId });
      throw new DeferJob(err.delayMs, err.message);
    }
    await logJobEvent(jobId, "warning", "retry", `Crawl of ${site} errored, will retry: ${(err as Error).message}`, { leadId: businessLeadId });
    throw err;
  }
  if (result === "CRAWLED" || result === "FAILED") {
    const after = await crawlSummary(businessLeadId);
    if (after) {
      const l = after.lead;
      if (l.duplicateOfId) await logJobEvent(jobId, "info", "lead", `${site}: same business as an existing lead, merged`, { leadId: businessLeadId });
      if (result === "CRAWLED") {
        await logJobEvent(jobId, "success", "crawl", `${site}: done — ${after.emails} email(s), ${after.phones} phone(s), score ${l.leadScore ?? 0}`, { leadId: businessLeadId, emails: after.emails, phones: after.phones, score: l.leadScore });
      } else {
        await logJobEvent(jobId, "warning", "crawl", `${site}: crawl failed — ${l.crawlError ?? "unknown error"}`, { leadId: businessLeadId });
      }
    }
  }
  // Relevance for every active job that found this lead, then one-hop link discovery.
  for (const id of new Set([jobId, ...(await activeJobsForLead(businessLeadId))])) {
    const j = id === jobId ? job : await getJob(id);
    if (!j) continue;
    const rel = await applyRelevance(j, businessLeadId);
    if (rel && result === "CRAWLED") await expandFromLinks(j, businessLeadId, rel, (website, name, sourcePage, rejectReason) => ingestLink(j, website, name, sourcePage, rejectReason));
  }
  for (const id of new Set([jobId, ...(await activeJobsForLead(businessLeadId))])) await maybeCompleteJob(id);
}

async function ingestLink(job: NonNullable<Awaited<ReturnType<typeof getJob>>>, website: string, name: string, sourcePage: string, rejectReason: string | null): Promise<string | null> {
  const host = hostOf(website);
  const r = await ingestBusiness(
    job.id,
    LINK_GRAPH_SOURCE,
    { externalId: `link:${host}`, sourceUrl: sourcePage, companyName: name.slice(0, 200), nameIsGuess: true, website },
    { requireWebsite: true, defaultCountry: null, recrawlDays: env.DISCOVERY_RECRAWL_DAYS, rejectReason }
  );
  if (r.outcome === "SKIPPED") {
    await logJobEvent(job.id, "info", "lead", `Link skipped ${host}: ${r.skipReason ?? "filtered"}`);
    return null;
  }
  await logJobEvent(job.id, r.outcome === "CREATED" ? "success" : "info", "lead", `${r.outcome === "CREATED" ? "New lead" : "Already known"} via link: ${name} (${host})`, { leadId: r.businessLeadId });
  if (r.businessLeadId && r.needsCrawl) await enqueueCrawl(job.id, r.businessLeadId);
  else if (r.businessLeadId) await applyRelevance(job, r.businessLeadId);
  return r.businessLeadId;
}

/** Called when BullMQ gives up on a crawl: never leave the lead PENDING forever. */
export async function failCrawlJob(jobId: string, businessLeadId: string, message: string) {
  const { businessLeads } = await import("../../db/schema");
  await db
    .update(businessLeads)
    .set({ crawlStatus: "FAILED", crawlError: message.slice(0, 500), updatedAt: new Date() })
    .where(and(eq(businessLeads.id, businessLeadId), eq(businessLeads.crawlStatus, "PENDING")));
  log.warn({ jobId, businessLeadId, message }, "discovery crawl failed after retries");
  await logJobEvent(jobId, "error", "crawl", `Crawl gave up after all retries: ${message}`, { leadId: businessLeadId });
  for (const id of new Set([jobId, ...(await activeJobsForLead(businessLeadId))])) await maybeCompleteJob(id);
}
