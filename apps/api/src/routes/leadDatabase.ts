import { Router, type Request } from "express";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { stringify } from "csv-stringify";
import { db } from "../db/client";
import {
  businessContacts,
  businessLeadMatches,
  businessLeads,
  campaigns,
  discoveryJobSources,
  discoveryJobs,
  discoveryResults,
  discoverySources,
  leads,
  websiteCrawls,
} from "../db/schema";
import { logger } from "../lib/logger";
import { redis } from "../lib/redis";
import { rateLimit } from "../middleware/rateLimit";
import { addLeadsToCampaign, MAX_ADD_PER_REQUEST } from "../modules/leadDatabase/campaignLink";
import {
  cancelJob,
  createDiscoveryJob,
  deleteJob,
  getJob,
  JobError,
  jobStats,
  pauseJob,
  resumeJob,
  retryJob,
  TERMINAL_JOB_STATUSES,
} from "../modules/leadDatabase/jobs";
import { listJobEvents } from "../modules/leadDatabase/jobEvents";
import { expandQueries } from "../modules/leadDatabase/keyword/queryExpansion";
import { knowledgeSearchQueries, webSearchQueries } from "../modules/leadDatabase/classification/queries";
import { jobTaxonomy, requalifyJob, settingsForJob } from "../modules/leadDatabase/classification/service";
import { describeBusinessTypes } from "../modules/leadDatabase/classification/qualification";
import { leadFilterSchema, leadFilterWhere, leadOrder, listSchema } from "../modules/leadDatabase/query";
import { directoryConfigSchema } from "../modules/leadDatabase/sources/directory";
import { listSources, syncSourceRegistry } from "../modules/leadDatabase/sources/registry";

/** Fully qualified business_leads.id for correlated subqueries (drizzle renders bare "id" in select lists). */
const BL_ID = sql.raw('"business_leads"."id"');

const log = logger.child({ module: "routes:leadDatabase" });
export const leadDatabaseRouter = Router();

const actor = (req: Request) => ((req as any).session?.user as string | undefined) ?? "api-token";
const perUser = (req: Request) => actor(req);
const writeLimiter = rateLimit({ redis, name: "leaddb-write", windowMs: 60_000, max: 30, key: perUser });
const exportLimiter = rateLimit({ redis, name: "leaddb-export", windowMs: 60_000, max: 10, key: perUser });

function sendError(res: any, err: unknown) {
  const status = (err as { status?: number }).status ?? 500;
  if (status >= 500) log.error({ err: (err as Error).message }, "lead database request failed");
  res.status(status).json({ error: status >= 500 ? "internal server error" : (err as Error).message });
}

/* ---------------------------- Overview ---------------------------- */

leadDatabaseRouter.get("/overview", async (_req, res) => {
  try {
    const [l] = await db
      .select({
        total: sql<number>`count(*)::int`,
        today: sql<number>`count(*) filter (where ${businessLeads.createdAt} >= date_trunc('day', now()))::int`,
        validEmails: sql<number>`count(*) filter (where ${businessLeads.emailStatus} in ('MX_VALID','DOMAIN_VALID','SMTP_UNCONFIRMED','ROLE_BASED'))::int`,
        invalidEmails: sql<number>`count(*) filter (where ${businessLeads.emailStatus} in ('INVALID','DISPOSABLE'))::int`,
        withPhone: sql<number>`count(*) filter (where ${businessLeads.phone} is not null)::int`,
        duplicates: sql<number>`count(*) filter (where ${businessLeads.duplicateOfId} is not null)::int`,
        inCampaigns: sql<number>`count(*) filter (where exists (select 1 from ${leads} x where x.business_lead_id = ${BL_ID}))::int`,
      })
      .from(businessLeads);
    const [flagged] = await db.select({ n: sql<number>`count(*) filter (where ${businessLeadMatches.decision} = 'FLAGGED')::int` }).from(businessLeadMatches);
    const [j] = await db
      .select({
        active: sql<number>`count(*) filter (where ${discoveryJobs.status} in ('QUEUED','RUNNING','PAUSED'))::int`,
        completed: sql<number>`count(*) filter (where ${discoveryJobs.status} in ('COMPLETED','COMPLETED_WITH_WARNINGS'))::int`,
        failed: sql<number>`count(*) filter (where ${discoveryJobs.status} = 'FAILED')::int`,
      })
      .from(discoveryJobs);
    res.json({ leads: { ...l, flaggedDuplicates: flagged.n }, jobs: j });
  } catch (err) {
    sendError(res, err);
  }
});

/* ------------------------------ Leads ------------------------------ */

leadDatabaseRouter.get("/leads", async (req, res) => {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid filters", details: parsed.error.flatten() });
  const f = parsed.data;
  try {
    const where = leadFilterWhere(f);
    const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(businessLeads).where(where);
    const rows = await db
      .select({
        id: businessLeads.id,
        companyName: businessLeads.companyName,
        domain: businessLeads.domain,
        website: businessLeads.website,
        email: businessLeads.email,
        emailType: businessLeads.emailType,
        emailStatus: businessLeads.emailStatus,
        phone: businessLeads.phone,
        whatsapp: businessLeads.whatsapp,
        whatsappSource: businessLeads.whatsappSource,
        aiCategory: sql<string | null>`${businessLeads.aiClassification}->>'category'`,
        businessLabel: sql<string | null>`${businessLeads.classification}->>'label'`,
        businessCategory: sql<string | null>`${businessLeads.classification}->>'category'`,
        city: businessLeads.city,
        state: businessLeads.state,
        country: businessLeads.country,
        countryCode: businessLeads.countryCode,
        industry: businessLeads.industry,
        category: businessLeads.category,
        leadScore: businessLeads.leadScore,
        quality: businessLeads.quality,
        confidence: businessLeads.confidence,
        status: businessLeads.status,
        crawlStatus: businessLeads.crawlStatus,
        duplicateOfId: businessLeads.duplicateOfId,
        firstDiscoveredAt: businessLeads.firstDiscoveredAt,
        sources: sql<string[]>`coalesce((select array_agg(distinct r.source_id) from ${discoveryResults} r where r.business_lead_id = ${BL_ID}), '{}')`,
        campaignCount: sql<number>`(select count(*)::int from ${leads} x where x.business_lead_id = ${BL_ID})`,
        /** Most advanced outreach state across this lead's campaigns. */
        campaignStatus: sql<string | null>`(select case
            when bool_or(x.email_status = 'REPLIED') then 'REPLIED'
            when bool_or(x.email_status = 'UNSUBSCRIBED') then 'UNSUBSCRIBED'
            when bool_or(x.email_status = 'SENT') or exists (select 1 from outreach_messages om join ${leads} y on y.id = om.lead_id where y.business_lead_id = ${BL_ID} and om.status in ('SENT','DELIVERED','READ')) then 'CONTACTED'
            when bool_or(x.email_status in ('QUEUED','SENDING')) then 'QUEUED'
            when bool_or(x.email_status = 'READY') then 'DRAFTED'
            else 'ADDED' end
          from ${leads} x where x.business_lead_id = ${BL_ID} having count(*) > 0)`,
      })
      .from(businessLeads)
      .where(where)
      .orderBy(...leadOrder(f.sort))
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize);
    res.json({ leads: rows, total, page: f.page, pageSize: f.pageSize });
  } catch (err) {
    sendError(res, err);
  }
});

/** IDs of every lead matching the filters (for "select all matching"), capped. */
leadDatabaseRouter.get("/leads/ids", async (req, res) => {
  const parsed = leadFilterSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid filters" });
  try {
    const rows = await db.select({ id: businessLeads.id }).from(businessLeads).where(leadFilterWhere(parsed.data)).limit(MAX_ADD_PER_REQUEST + 1);
    res.json({ ids: rows.slice(0, MAX_ADD_PER_REQUEST).map((r) => r.id), truncated: rows.length > MAX_ADD_PER_REQUEST });
  } catch (err) {
    sendError(res, err);
  }
});

leadDatabaseRouter.get("/leads/export.csv", exportLimiter, async (req, res) => {
  const parsed = leadFilterSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid filters" });
  try {
    // Leads marked do-not-contact or rejected are never exported.
    const where = and(leadFilterWhere(parsed.data), sql`${businessLeads.status} not in ('DO_NOT_CONTACT','REJECTED')`);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="lead-database-${new Date().toISOString().slice(0, 10)}.csv"`);
    const csv = stringify({
      header: true,
      columns: ["company", "website", "email", "email_status", "phone", "address", "city", "state", "country", "industry", "category", "lead_score", "quality", "sources", "attribution", "first_discovered_at", "last_verified_at"],
    });
    csv.pipe(res);
    const PAGE = 1000;
    for (let offset = 0; ; offset += PAGE) {
      const rows = await db
        .select({
          l: businessLeads,
          sources: sql<string[]>`coalesce((select array_agg(distinct r.source_id) from ${discoveryResults} r where r.business_lead_id = ${BL_ID}), '{}')`,
        })
        .from(businessLeads)
        .where(where)
        .orderBy(businessLeads.createdAt)
        .limit(PAGE)
        .offset(offset);
      for (const { l, sources } of rows) {
        csv.write([
          l.companyName, l.website, l.email, l.emailStatus, l.phone, l.address, l.city, l.state, l.country ?? l.countryCode, l.industry, l.category,
          l.leadScore, l.quality, sources.join(";"), sources.includes("overpass") ? "© OpenStreetMap contributors (ODbL)" : "",
          l.firstDiscoveredAt.toISOString(), l.lastVerifiedAt?.toISOString() ?? "",
        ]);
      }
      if (rows.length < PAGE) break;
    }
    csv.end();
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.end();
  }
});

leadDatabaseRouter.get("/leads/:id", async (req, res) => {
  try {
    const [lead] = await db.select().from(businessLeads).where(eq(businessLeads.id, req.params.id));
    if (!lead) return res.status(404).json({ error: "lead not found" });
    const [contacts, sources, crawls, matches, campaignLinks] = await Promise.all([
      db.select().from(businessContacts).where(eq(businessContacts.businessLeadId, lead.id)),
      db
        .select({
          id: discoveryResults.id,
          sourceId: discoveryResults.sourceId,
          jobId: discoveryResults.jobId,
          jobName: discoveryJobs.name,
          externalId: discoveryResults.externalId,
          sourceUrl: discoveryResults.sourceUrl,
          outcome: discoveryResults.outcome,
          matchScore: discoveryResults.matchScore,
          createdAt: discoveryResults.createdAt,
        })
        .from(discoveryResults)
        .leftJoin(discoveryJobs, eq(discoveryJobs.id, discoveryResults.jobId))
        .where(eq(discoveryResults.businessLeadId, lead.id))
        .orderBy(desc(discoveryResults.createdAt))
        .limit(100),
      db
        .select({ id: websiteCrawls.id, status: websiteCrawls.status, pagesCrawled: websiteCrawls.pagesCrawled, pages: websiteCrawls.pages, error: websiteCrawls.error, startedAt: websiteCrawls.startedAt, completedAt: websiteCrawls.completedAt })
        .from(websiteCrawls)
        .where(eq(websiteCrawls.businessLeadId, lead.id))
        .orderBy(desc(websiteCrawls.startedAt))
        .limit(5),
      db.select().from(businessLeadMatches).where(sql`${businessLeadMatches.businessLeadId} = ${lead.id} or ${businessLeadMatches.matchedBusinessLeadId} = ${lead.id}`),
      db
        .select({ leadId: leads.id, campaignId: campaigns.id, campaignName: campaigns.name, campaignStatus: campaigns.status, testMode: campaigns.testMode, emailStatus: leads.emailStatus })
        .from(leads)
        .innerJoin(campaigns, eq(campaigns.id, leads.campaignId))
        .where(eq(leads.businessLeadId, lead.id)),
    ]);
    const relatedIds = [...new Set(matches.flatMap((m) => [m.businessLeadId, m.matchedBusinessLeadId]).concat(lead.duplicateOfId ? [lead.duplicateOfId] : []))].filter((x) => x !== lead.id);
    const related = relatedIds.length
      ? await db.select({ id: businessLeads.id, companyName: businessLeads.companyName, domain: businessLeads.domain }).from(businessLeads).where(inArray(businessLeads.id, relatedIds))
      : [];
    res.json({ lead, contacts, sources, crawls, matches, related, campaigns: campaignLinks });
  } catch (err) {
    sendError(res, err);
  }
});

leadDatabaseRouter.patch("/leads/:id", writeLimiter, async (req, res) => {
  const parsed = z.object({ status: z.enum(["NEW", "REVIEWED", "REJECTED", "DO_NOT_CONTACT"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "status must be NEW, REVIEWED, REJECTED or DO_NOT_CONTACT" });
  try {
    const [row] = await db.update(businessLeads).set({ status: parsed.data.status, updatedAt: new Date() }).where(eq(businessLeads.id, req.params.id)).returning();
    if (!row) return res.status(404).json({ error: "lead not found" });
    log.info({ leadId: row.id, status: row.status, by: actor(req) }, "lead status changed");
    res.json({ lead: row });
  } catch (err) {
    sendError(res, err);
  }
});

const addSchema = z.object({
  campaignId: z.string().min(1),
  ids: z.array(z.string().min(1)).max(MAX_ADD_PER_REQUEST).optional(),
  filter: leadFilterSchema.optional(),
  excludeDuplicates: z.boolean().default(true),
});

leadDatabaseRouter.post("/leads/add-to-campaign", writeLimiter, async (req, res) => {
  const parsed = addSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
  const { campaignId, ids, filter, excludeDuplicates } = parsed.data;
  if (!ids && !filter) return res.status(400).json({ error: "give ids or a filter" });
  try {
    let businessLeadIds = ids ?? [];
    if (!ids && filter) {
      const rows = await db.select({ id: businessLeads.id }).from(businessLeads).where(leadFilterWhere(filter)).limit(MAX_ADD_PER_REQUEST);
      businessLeadIds = rows.map((r) => r.id);
    }
    res.json(await addLeadsToCampaign({ campaignId, businessLeadIds, excludeDuplicates, actor: actor(req) }));
  } catch (err) {
    sendError(res, err);
  }
});

/* ------------------------------ Jobs ------------------------------ */

leadDatabaseRouter.post("/jobs", writeLimiter, async (req, res) => {
  try {
    const job = await createDiscoveryJob(req.body, actor(req));
    res.status(201).json({ job });
  } catch (err) {
    sendError(res, err instanceof JobError ? Object.assign(err, { status: err.status }) : err);
  }
});

leadDatabaseRouter.get("/jobs", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));
  try {
    const rows = await db.select().from(discoveryJobs).orderBy(desc(discoveryJobs.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
    const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(discoveryJobs);
    // Active jobs get live numbers; finished jobs keep their final snapshot.
    const jobs = [];
    for (const j of rows) jobs.push({ ...j, stats: TERMINAL_JOB_STATUSES.includes(j.status) && Object.keys(j.stats).length ? j.stats : await jobStats(j.id) });
    res.json({ jobs, total, page, pageSize });
  } catch (err) {
    sendError(res, err);
  }
});

leadDatabaseRouter.get("/jobs/:id", async (req, res) => {
  try {
    const job = await getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "job not found" });
    const [sources, stats, recent] = await Promise.all([
      db.select().from(discoveryJobSources).where(eq(discoveryJobSources.jobId, job.id)),
      jobStats(job.id),
      db
        .select({
          id: discoveryResults.id,
          sourceId: discoveryResults.sourceId,
          businessLeadId: discoveryResults.businessLeadId,
          companyName: businessLeads.companyName,
          domain: businessLeads.domain,
          crawlStatus: businessLeads.crawlStatus,
          crawlError: businessLeads.crawlError,
          outcome: discoveryResults.outcome,
          skipReason: discoveryResults.skipReason,
          relevance: discoveryResults.relevance,
          relevanceReasons: discoveryResults.relevanceReasons,
          leadStatus: discoveryResults.leadStatus,
          businessCategory: discoveryResults.businessCategory,
          businessLabel: discoveryResults.businessLabel,
          industry: discoveryResults.industry,
          businessTypeConfidence: discoveryResults.businessTypeConfidence,
          countryStatus: discoveryResults.countryStatus,
          countryConfidence: discoveryResults.countryConfidence,
          contactQuality: discoveryResults.contactQuality,
          sourceReliability: discoveryResults.sourceReliability,
          decision: sql<string | null>`${discoveryResults.qualification}->>'decision'`,
          countrySummary: sql<string | null>`${discoveryResults.qualification}->'country'->>'summary'`,
          foundVia: sql<string | null>`coalesce(${discoveryResults.qualification}->'search'->>'query', ${discoveryResults.record}->'searchMeta'->>'query')`,
          createdAt: discoveryResults.createdAt,
        })
        .from(discoveryResults)
        .leftJoin(businessLeads, eq(businessLeads.id, discoveryResults.businessLeadId))
        .where(eq(discoveryResults.jobId, job.id))
        .orderBy(desc(discoveryResults.createdAt))
        .limit(200),
    ]);
    const loc = job.locations.find((l) => l.countryCode) ?? job.locations[0];
    const tax = jobTaxonomy(job);
    const settings = settingsForJob(job);
    const base = { keywords: job.keywords, category: job.category, industry: job.industry, countryCode: loc?.countryCode, countryName: loc?.country, place: [loc?.city, loc?.state].filter(Boolean).join(", ") || null, businessTypes: settings.businessTypes };
    res.json({
      job,
      stats,
      sources,
      results: recent,
      plan: { queries: webSearchQueries(base), knowledgeQueries: knowledgeSearchQueries(base), industry: tax.label, businessTypes: settings.businessTypes, lookingFor: describeBusinessTypes(settings.businessTypes, tax), settings },
    });
  } catch (err) {
    sendError(res, err);
  }
});

const jobAction = (fn: (id: string) => Promise<unknown>) => async (req: Request, res: any) => {
  try {
    const result = await fn(req.params.id);
    log.info({ jobId: req.params.id, action: req.path.split("/").pop(), by: actor(req) }, "discovery job action");
    res.json({ ok: true, result, job: await getJob(req.params.id) });
  } catch (err) {
    sendError(res, err);
  }
};
/** The search queries a job with these inputs would generate (shown on the New Discovery form). */
leadDatabaseRouter.post("/preview-queries", async (req, res) => {
  const q = z
    .object({
      keywords: z.array(z.string().trim().max(100)).max(20).default([]),
      category: z.string().trim().max(200).optional().nullable(),
      industry: z.string().trim().max(200).optional().nullable(),
      countryCode: z.string().trim().length(2).optional().nullable(),
      country: z.string().trim().max(100).optional().nullable(),
      state: z.string().trim().max(100).optional().nullable(),
      city: z.string().trim().max(100).optional().nullable(),
      businessTypes: z.array(z.enum(["CONTRACTOR", "SUPPLIER", "MANUFACTURER", "RELATED"])).max(4).optional(),
    })
    .safeParse(req.body ?? {});
  if (!q.success) return res.status(400).json({ error: "invalid input" });
  const place = [q.data.city, q.data.state].filter(Boolean).join(", ") || null;
  const base = { ...q.data, countryName: q.data.country ?? null, place, businessTypes: q.data.businessTypes ?? null };
  const e = expandQueries(base);
  const tax = jobTaxonomy({ keywords: q.data.keywords, category: q.data.category ?? null, industry: q.data.industry ?? null });
  res.json({ ...e, queries: webSearchQueries(base), knowledgeQueries: knowledgeSearchQueries(base), industry: tax.label, industryKnown: !tax.id.startsWith("generic:"), categoryLabels: tax.categoryLabels });
});

/** Live log: events after the `after` cursor (event id), oldest first. Poll with the last id seen. */
leadDatabaseRouter.get("/jobs/:id/events", async (req, res) => {
  try {
    const q = z
      .object({ after: z.coerce.number().int().min(0).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) })
      .safeParse(req.query);
    if (!q.success) return res.status(400).json({ error: "invalid after/limit" });
    const job = await getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "job not found" });
    const events = await listJobEvents(job.id, q.data.after ?? null, q.data.limit);
    res.json({ events, status: job.status, lastId: events.length ? events[events.length - 1].id : q.data.after ?? 0 });
  } catch (err) {
    log.error({ err: (err as Error).message }, "job events failed");
    res.status(500).json({ error: "could not load job events" });
  }
});

leadDatabaseRouter.post("/jobs/:id/pause", writeLimiter, jobAction(pauseJob));
leadDatabaseRouter.post("/jobs/:id/resume", writeLimiter, jobAction(resumeJob));
leadDatabaseRouter.post("/jobs/:id/cancel", writeLimiter, jobAction(cancelJob));
leadDatabaseRouter.post("/jobs/:id/retry", writeLimiter, jobAction(retryJob));
/** Re-classifies every lead of a job with the current rules (no crawling, no outreach). */
leadDatabaseRouter.post(
  "/jobs/:id/requalify",
  writeLimiter,
  jobAction(async (id) => {
    const job = await getJob(id);
    if (!job) throw Object.assign(new Error("job not found"), { status: 404 });
    return requalifyJob(job);
  })
);
leadDatabaseRouter.delete("/jobs/:id", writeLimiter, async (req, res) => {
  try {
    await deleteJob(req.params.id);
    log.info({ jobId: req.params.id, by: actor(req) }, "discovery job deleted");
    res.status(204).end();
  } catch (err) {
    sendError(res, err);
  }
});

/* ----------------------------- Sources ----------------------------- */

leadDatabaseRouter.get("/sources", async (_req, res) => {
  try {
    res.json({ sources: await listSources() });
  } catch (err) {
    sendError(res, err);
  }
});

leadDatabaseRouter.patch("/sources/:id", writeLimiter, async (req, res) => {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "enabled (boolean) is required" });
  try {
    await syncSourceRegistry();
    const [row] = await db.update(discoverySources).set({ enabled: parsed.data.enabled, updatedAt: new Date() }).where(eq(discoverySources.id, req.params.id)).returning();
    if (!row) return res.status(404).json({ error: "source not found" });
    log.info({ sourceId: row.id, enabled: row.enabled, by: actor(req) }, "discovery source toggled");
    res.json({ source: { id: row.id, enabled: row.enabled } });
  } catch (err) {
    sendError(res, err);
  }
});

const directorySchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(1).max(100),
  config: directoryConfigSchema,
  enabled: z.boolean().default(false),
});

/** Adds or replaces a directory source (CSS-selector configuration; no secrets). */
leadDatabaseRouter.put("/sources/directories", writeLimiter, async (req, res) => {
  const parsed = directorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid directory configuration", details: parsed.error.flatten() });
  const { slug, name, config, enabled } = parsed.data;
  const id = `directory:${slug}`;
  try {
    await db
      .insert(discoverySources)
      .values({ id, name, kind: "directory", enabled, config })
      .onConflictDoUpdate({ target: discoverySources.id, set: { name, config, enabled, updatedAt: new Date() } });
    log.info({ sourceId: id, by: actor(req) }, "directory source saved");
    res.json({ source: { id, name, enabled } });
  } catch (err) {
    sendError(res, err);
  }
});

leadDatabaseRouter.delete("/sources/directories/:slug", writeLimiter, async (req, res) => {
  try {
    const id = `directory:${req.params.slug}`;
    const running = await db
      .select({ id: discoveryJobSources.id })
      .from(discoveryJobSources)
      .where(and(eq(discoveryJobSources.sourceId, id), inArray(discoveryJobSources.status, ["PENDING", "RUNNING"])))
      .limit(1);
    if (running.length) return res.status(409).json({ error: "a running job uses this directory" });
    await db.delete(discoverySources).where(and(eq(discoverySources.id, id), eq(discoverySources.kind, "directory")));
    res.status(204).end();
  } catch (err) {
    sendError(res, err);
  }
});
