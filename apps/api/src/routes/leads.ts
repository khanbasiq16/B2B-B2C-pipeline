import { Router } from "express";
import { eq, and, gte, ilike, or, sql, desc, inArray, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db/client";
import { leads, campaigns, suppressionEntries, leadEvents } from "../db/schema";
import { leadFilterSchema, globalLeadFilterSchema } from "@leadgen/shared";
import {
  canRunEmailDelivery,
  enqueueEmailDiscovery,
  enqueueEmailGeneration,
  enqueueQualification,
  withLeadLock,
} from "../queues/leadPipeline";
import { sendLeadEmail } from "../email/send";
import { maybeAdvanceCampaign } from "../queues/orchestrator";
import { logger } from "../lib/logger";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";

const log = logger.child({ module: "routes:leads" });
export const leadsRouter = Router();

// GET /api/campaigns/:campaignId/leads?location=&industry=&minOpportunityScore=&emailStatus=&qualificationStatus=&search=&page=&pageSize=
export async function listCampaignLeads(req: any, res: any) {
  const parsed = leadFilterSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid filters", details: parsed.error.flatten() });
  const f = parsed.data;
  const campaignId = req.params.campaignId;

  const conditions = [eq(leads.campaignId, campaignId)];
  if (f.qualificationStatus) conditions.push(eq(leads.qualificationStatus, f.qualificationStatus as any));
  if (f.emailStatus) conditions.push(eq(leads.emailStatus, f.emailStatus as any));
  if (f.emailStatuses) {
    const list = f.emailStatuses.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length > 0) conditions.push(inArray(leads.emailStatus, list as any));
  }
  if (f.minOpportunityScore) conditions.push(gte(leads.websiteOpportunityScore, f.minOpportunityScore));
  if (f.minRating) conditions.push(gte(leads.rating, f.minRating));
  if (f.hasEmail === "true") conditions.push(isNotNull(leads.email));
  if (f.hasEmail === "false") conditions.push(isNull(leads.email));
  if (f.location) conditions.push(or(ilike(leads.city, `%${f.location}%`), ilike(leads.state, `%${f.location}%`))!);
  if (f.search) {
    conditions.push(
      or(ilike(leads.companyName, `%${f.search}%`), ilike(leads.email, `%${f.search}%`), ilike(leads.domain, `%${f.search}%`))!
    );
  }

  const where = and(...conditions);

  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(leads).where(where);
  const rows = await db
    .select()
    .from(leads)
    .where(where)
    .orderBy(desc(leads.websiteOpportunityScore), desc(leads.createdAt))
    .limit(f.pageSize)
    .offset((f.page - 1) * f.pageSize);

  res.json({ leads: rows, total: count, page: f.page, pageSize: f.pageSize });
}

// GET /api/leads — cross-campaign lead list, used by the global Leads and
// Email Activity views. Same filter vocabulary as the per-campaign list.
leadsRouter.get("/", async (req, res) => {
  const parsed = globalLeadFilterSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid filters", details: parsed.error.flatten() });
  const f = parsed.data;

  const conditions = [];
  if (f.campaignId) conditions.push(eq(leads.campaignId, f.campaignId));
  if (f.qualificationStatus) conditions.push(eq(leads.qualificationStatus, f.qualificationStatus as any));
  if (f.emailStatus) conditions.push(eq(leads.emailStatus, f.emailStatus as any));
  if (f.emailStatuses) {
    const list = f.emailStatuses.split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length > 0) conditions.push(inArray(leads.emailStatus, list as any));
  }
  if (f.minRating) conditions.push(gte(leads.rating, f.minRating));
  if (f.minOpportunityScore) conditions.push(gte(leads.websiteOpportunityScore, f.minOpportunityScore));
  if (f.hasEmail === "true") conditions.push(isNotNull(leads.email));
  if (f.hasEmail === "false") conditions.push(isNull(leads.email));
  if (f.location) conditions.push(or(ilike(leads.city, `%${f.location}%`), ilike(leads.state, `%${f.location}%`))!);
  if (f.search) {
    conditions.push(
      or(ilike(leads.companyName, `%${f.search}%`), ilike(leads.email, `%${f.search}%`), ilike(leads.domain, `%${f.search}%`))!
    );
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(leads).where(where);
  const rows = await db
    .select({ lead: leads, campaignName: campaigns.name })
    .from(leads)
    .leftJoin(campaigns, eq(leads.campaignId, campaigns.id))
    .where(where)
    .orderBy(desc(leads.createdAt))
    .limit(f.pageSize)
    .offset((f.page - 1) * f.pageSize);

  res.json({
    leads: rows.map((r) => ({ ...r.lead, campaignName: r.campaignName })),
    total: count,
    page: f.page,
    pageSize: f.pageSize,
  });
});

leadsRouter.get("/:id", async (req, res) => {
  const [row] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });
  res.json({ lead: row });
});

// GET /api/leads/:id/events — the lead's own recorded pipeline timeline,
// used by the Activity tab of the lead drawer.
leadsRouter.get("/:id/events", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });

  const rows = await db
    .select()
    .from(leadEvents)
    .where(eq(leadEvents.leadId, lead.id))
    .orderBy(leadEvents.createdAt);

  res.json({ events: rows });
});

leadsRouter.post("/:id/analyze", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });
  if (lead.scrapeStatus !== "SCRAPED") {
    return res.status(409).json({ error: `Stage 1 (Lead Scraping) must complete first (current: ${lead.scrapeStatus})` });
  }
  // Restarting Qualification resets all downstream stages so they execute strictly in sequence.
  await db
    .update(leads)
    .set({
      qualificationStatus: "PENDING",
      emailDiscoveryStatus: "PENDING",
      emailDiscoveryCompletedAt: null,
      emailDiscoveryError: null,
      emailGenerationStatus: "PENDING",
      emailGenerationError: null,
      emailStatus: "NOT_READY",
      emailSubject: null,
      emailBody: null,
      emailPlainTextBody: null,
      emailHtmlBody: null,
      emailGeneratedAt: null,
      emailReview: null,
      emailReviewedAt: null,
      emailReviewedBy: null,
      pipelineCurrentStage: null,
      lastError: null,
      failureStage: null,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, lead.id));
  await recordLeadEvent({ campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id, status: "Searching", message: `Manual qualification queued for ${lead.companyName}` });
  await enqueueQualification(lead.campaignId, lead.campaignRunId, lead.id, `manual-${Date.now()}`);
  res.json({ ok: true });
});

leadsRouter.post("/:id/generate-email", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });
  if (lead.qualificationStatus !== "QUALIFIED") {
    return res.status(409).json({ error: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` });
  }
  if (lead.emailDiscoveryStatus !== "COMPLETED") {
    return res.status(409).json({ error: `Stage 3 (Email Discovery) must complete successfully first (current: ${lead.emailDiscoveryStatus})` });
  }
  if (!lead.email) return res.status(400).json({ error: "lead has no discovered email address" });
  await db
    .update(leads)
    .set({
      emailGenerationStatus: "PENDING",
      emailGenerationError: null,
      emailStatus: "NOT_READY",
      emailReview: null,
      emailReviewedAt: null,
      emailReviewedBy: null,
      pipelineCurrentStage: null,
      lastError: null,
      failureStage: null,
      emailError: null,
      emailErrorCode: null,
      smtpResponse: null,
      emailFailedAt: null,
      emailPlainTextBody: null,
      emailHtmlBody: null,
      pitchType: null,
      primaryOpportunity: null,
      secondaryOpportunity: null,
      emailVariant: null,
      aiModel: null,
      emailGeneratedAt: null,
      generationMetadata: null,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, lead.id));
  await recordLeadEvent({ campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id, status: "Generating Email", message: `Manual email generation queued for ${lead.companyName}` });
  await enqueueEmailGeneration(lead.campaignId, lead.campaignRunId, lead.id, { suffix: `manual-${Date.now()}` });
  res.json({ ok: true });
});

leadsRouter.post("/:id/send-email", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, lead.campaignId));
  if (!campaign) return res.status(404).json({ error: "campaign not found" });

  // Allow retrying a FAILED delivery only if prior stages all completed.
  if (lead.emailStatus === "FAILED") {
    if (lead.qualificationStatus !== "QUALIFIED" || lead.emailDiscoveryStatus !== "COMPLETED" || lead.emailGenerationStatus !== "COMPLETED" || !lead.emailSubject || !lead.emailBody) {
      return res.status(409).json({ error: "prior pipeline stages (Qualification, Email Discovery, AI Email Generation) must complete successfully first" });
    }
  } else {
    const gate = canRunEmailDelivery(lead, { ...campaign, requireApproval: false });
    if (!gate.ok) return res.status(409).json({ error: gate.reason });
  }

  log.info({ tag: "[EMAIL]", leadId: lead.id, to: lead.email }, "Manual send requested");
  const lock = await withLeadLock(lead.id, "EMAIL_DELIVERY", async () => {
    await db.update(leads).set({ emailStatus: "SENDING", pipelineCurrentStage: "EMAIL_DELIVERY", updatedAt: new Date() }).where(eq(leads.id, lead.id));
    try {
      return await sendLeadEmail(lead.id);
    } finally {
      await db.update(leads).set({ pipelineCurrentStage: null, updatedAt: new Date() }).where(eq(leads.id, lead.id));
    }
  });
  if (!lock.acquired) {
    return res.status(409).json({ error: "another pipeline stage is currently running for this lead" });
  }
  await syncCampaignRunStats(lead.campaignRunId);
  await maybeAdvanceCampaign(lead.campaignId);
  res.json({ outcome: lock.value });
});

leadsRouter.post("/:id/retry", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });

  if (lead.qualificationStatus === "FAILED") {
    await db
      .update(leads)
      .set({
        qualificationStatus: "PENDING",
        emailDiscoveryStatus: "PENDING",
        emailDiscoveryCompletedAt: null,
        emailDiscoveryError: null,
        emailGenerationStatus: "PENDING",
        emailGenerationError: null,
        emailStatus: "NOT_READY",
        pipelineCurrentStage: null,
        lastError: null,
        failureStage: null,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, lead.id));
    await recordLeadEvent({ campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id, status: "Searching", message: `Retry queued Qualification for ${lead.companyName}` });
    await enqueueQualification(lead.campaignId, lead.campaignRunId, lead.id, `retry-${Date.now()}`);
    return res.json({ ok: true, retried: "qualification" });
  }

  if (lead.emailDiscoveryStatus === "FAILED") {
    if (lead.qualificationStatus !== "QUALIFIED") {
      return res.status(409).json({ error: `Stage 2 (Qualification) must complete successfully first (current: ${lead.qualificationStatus})` });
    }
    await db
      .update(leads)
      .set({
        emailDiscoveryStatus: "PENDING",
        emailDiscoveryCompletedAt: null,
        emailDiscoveryError: null,
        emailGenerationStatus: "PENDING",
        emailGenerationError: null,
        emailStatus: "NOT_READY",
        pipelineCurrentStage: null,
        lastError: null,
        failureStage: null,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, lead.id));
    await recordLeadEvent({ campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id, status: "Searching", message: `Retry queued Email Discovery for ${lead.companyName}` });
    await enqueueEmailDiscovery(lead.campaignId, lead.campaignRunId, lead.id, `retry-${Date.now()}`);
    return res.json({ ok: true, retried: "email_discovery" });
  }

  if (lead.emailGenerationStatus === "FAILED" || (lead.emailStatus === "FAILED" && (!lead.emailSubject || !lead.emailBody))) {
    if (lead.qualificationStatus !== "QUALIFIED" || lead.emailDiscoveryStatus !== "COMPLETED") {
      return res.status(409).json({ error: "Stages 1–3 (Scraping, Qualification, Email Discovery) must complete successfully first" });
    }
    await db
      .update(leads)
      .set({
        emailGenerationStatus: "PENDING",
        emailGenerationError: null,
        emailStatus: "NOT_READY",
        emailReview: null,
        emailReviewedAt: null,
        emailReviewedBy: null,
        pipelineCurrentStage: null,
        lastError: null,
        failureStage: null,
        emailError: null,
        emailErrorCode: null,
        smtpResponse: null,
        emailFailedAt: null,
        emailPlainTextBody: null,
        emailHtmlBody: null,
        pitchType: null,
        primaryOpportunity: null,
        secondaryOpportunity: null,
        emailVariant: null,
        aiModel: null,
        emailGeneratedAt: null,
        generationMetadata: null,
        updatedAt: new Date(),
      })
      .where(eq(leads.id, lead.id));
    await recordLeadEvent({ campaignId: lead.campaignId, campaignRunId: lead.campaignRunId, leadId: lead.id, status: "Generating Email", message: `Retry queued AI Email Generation for ${lead.companyName}` });
    await enqueueEmailGeneration(lead.campaignId, lead.campaignRunId, lead.id, { sendAfterGenerate: true, suffix: `retry-${Date.now()}` });
    return res.json({ ok: true, retried: "email_generation_then_send" });
  }

  if (lead.emailStatus === "FAILED") {
    log.info({ tag: "[EMAIL]", leadId: lead.id, to: lead.email }, "Retry send requested");
    const lock = await withLeadLock(lead.id, "EMAIL_DELIVERY", async () => {
      await db.update(leads).set({ emailStatus: "SENDING", pipelineCurrentStage: "EMAIL_DELIVERY", updatedAt: new Date() }).where(eq(leads.id, lead.id));
      try {
        return await sendLeadEmail(lead.id);
      } finally {
        await db.update(leads).set({ pipelineCurrentStage: null, updatedAt: new Date() }).where(eq(leads.id, lead.id));
      }
    });
    if (!lock.acquired) {
      return res.status(409).json({ error: "another pipeline stage is currently running for this lead" });
    }
    await syncCampaignRunStats(lead.campaignRunId);
    await maybeAdvanceCampaign(lead.campaignId);
    return res.json({ ok: true, retried: "send", outcome: lock.value });
  }

  return res.status(400).json({ error: "lead is not in a FAILED state" });
});

leadsRouter.post("/:id/block", async (req, res) => {
  const [lead] = await db.select().from(leads).where(eq(leads.id, req.params.id));
  if (!lead) return res.status(404).json({ error: "not found" });

  await db.update(leads).set({ blocked: true, updatedAt: new Date() }).where(eq(leads.id, lead.id));
  await db.insert(suppressionEntries).values({
    email: lead.email,
    domain: lead.domain,
    reason: req.body?.reason ?? "manually blocked",
  });

  log.info({ leadId: lead.id }, "lead blocked");
  res.json({ ok: true });
});
