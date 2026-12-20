import { Router } from "express";
import { linkedJobs, setCampaignDiscovery } from "../modules/leadDatabase/campaignDiscovery";
import { jobStats } from "../modules/leadDatabase/jobs";
import { eq, desc, and, sql, inArray, gte, lte } from "drizzle-orm";
import { db } from "../db/client";
import { campaignRuns, campaignScraperRuns, campaigns, leadEvents, leads, outreachProfiles, scraperConfigs, whatsappAccounts } from "../db/schema";
import { createCampaignSchema, updateCampaignSchema } from "@leadgen/shared";
import { enqueueCurrentStage, startCampaign, pauseCampaign, resumeCampaign, stopCampaign, rerunCampaign } from "../queues/orchestrator";
import { allQueues } from "../queues/queues";
import { listCampaignLeads } from "./leads";
import { cleanLeadRecord } from "../lib/cleaning";
import { recordLeadEvent } from "../services/leadEvents";
import { syncCampaignRunStats } from "../services/campaignRuns";
import { logger } from "../lib/logger";
import { env } from "../lib/env";
import { isTestMode } from "../lib/sendingMode";
import { aiService } from "../ai/service";
import { AIProviderError, AI_ERROR_MESSAGES } from "../ai/types";
import { prepareScrapeTopUpIfNeeded } from "../services/apifyScraper";

const log = logger.child({ module: "routes:campaigns" });
export const campaignsRouter = Router();

async function removeCampaignJobs(campaignId: string) {
  const jobTypes = ["waiting", "delayed", "prioritized", "paused", "failed"] as const;

  await Promise.all(
    allQueues.map(async (queue) => {
      const jobs = await queue.getJobs(jobTypes as any, 0, -1, false);
      await Promise.all(
        jobs.map(async (job) => {
          const data = job.data as { campaignId?: string };
          if (data.campaignId !== campaignId) return;

          try {
            await job.remove();
          } catch (err) {
            log.warn({ campaignId, queue: queue.name, jobId: job.id, err }, "could not remove campaign queue job");
          }
        })
      );
    })
  );
}

function cleanText(value: string | null | undefined) {
  const v = value?.trim();
  return v ? v : null;
}

async function validateScraperSelection(scraperConfigIds: string[]) {
  if (scraperConfigIds.length === 0) return { ok: true as const };
  const selected = await db
    .select({ id: scraperConfigs.id, name: scraperConfigs.name, isActive: scraperConfigs.isActive })
    .from(scraperConfigs)
    .where(inArray(scraperConfigs.id, scraperConfigIds));
  if (selected.length !== scraperConfigIds.length) {
    return { ok: false as const, error: "one or more selected scrapers were not found" };
  }
  const disabled = selected.filter((scraper) => !scraper.isActive);
  if (disabled.length > 0) {
    return { ok: false as const, error: `selected scraper is disabled: ${disabled.map((scraper) => scraper.name).join(", ")}` };
  }
  return { ok: true as const };
}

function scraperIdsFromPayload(data: { scraperConfigId?: string | null; scraperConfigIds?: string[] }) {
  return [
    ...new Set(
      data.scraperConfigIds?.length
        ? data.scraperConfigIds
        : data.scraperConfigId
          ? [data.scraperConfigId]
          : []
    ),
  ];
}

function serializeRun(run: typeof campaignRuns.$inferSelect) {
  const started = run.startedAt?.getTime() ?? null;
  const completed = run.completedAt?.getTime() ?? null;
  const attempted = run.emailsSent + run.emailsFailed + run.emailsBounced;
  const status =
    run.status === "COMPLETED" && run.leadsRequested > 0 && run.leadsFound < run.leadsRequested
      ? "COMPLETED_WITH_WARNINGS"
      : run.status;
  return {
    ...run,
    status,
    durationMs: started && completed ? completed - started : null,
    successRate: attempted > 0 ? Math.round((run.emailsSent / attempted) * 100) : 0,
    stats: {
      leadsFound: run.leadsFound,
      validEmails: run.validEmails,
      emailsSent: run.emailsSent,
      emailsFailed: run.emailsFailed,
      emailsBounced: run.emailsBounced,
      replies: run.replies,
      successRate: attempted > 0 ? Math.round((run.emailsSent / attempted) * 100) : 0,
    },
  };
}

function dateRange(query: any) {
  const now = new Date();
  const range = String(query.range ?? "30d");
  let from = query.from ? new Date(String(query.from)) : null;
  let to = query.to ? new Date(String(query.to)) : now;

  if (!from || Number.isNaN(from.getTime())) {
    if (range === "today") {
      from = new Date(now);
      from.setHours(0, 0, 0, 0);
    } else if (range === "7d") {
      from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === "month") {
      from = new Date(now.getFullYear(), now.getMonth(), 1);
    } else {
      from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    }
  }
  if (Number.isNaN(to.getTime())) to = now;
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/**
 * Live per-campaign lead counts. The `campaigns` counter columns are written at
 * stage transitions only (e.g. emailsFailed is incremented by the send worker),
 * so a lead that failed during generation never reaches them. Deriving the
 * numbers from `leads` keeps every surface showing the same totals.
 */
async function liveCampaignStats() {
  const rows = await db
    .select({
      campaignId: leads.campaignId,
      scraped: sql<number>`count(*)::int`,
      qualified: sql<number>`count(*) filter (where ${leads.qualificationStatus} = 'QUALIFIED')::int`,
      emailsFound: sql<number>`count(*) filter (where ${leads.email} is not null)::int`,
      emailReady: sql<number>`count(*) filter (where ${leads.emailStatus} in ('READY','QUEUED'))::int`,
      sent: sql<number>`count(*) filter (where ${leads.emailStatus} = 'SENT')::int`,
      failed: sql<number>`count(*) filter (where ${leads.emailStatus} = 'FAILED')::int`,
      replies: sql<number>`count(*) filter (where ${leads.emailStatus} = 'REPLIED')::int`,
      unsubscribed: sql<number>`count(*) filter (where ${leads.unsubscribeStatus} = true)::int`,
    })
    .from(leads)
    .innerJoin(campaigns, eq(leads.campaignId, campaigns.id))
    .where(eq(leads.campaignRunId, campaigns.currentCampaignRunId))
    .groupBy(leads.campaignId);

  return new Map(rows.map((r) => [r.campaignId, r]));
}

campaignsRouter.get("/", async (_req, res) => {
  const [rows, stats] = await Promise.all([
    db.select().from(campaigns).orderBy(desc(campaigns.createdAt)),
    liveCampaignStats(),
  ]);
  res.json({
    campaigns: rows.map((c) => ({ ...c, liveStats: stats.get(c.id) ?? null })),
  });
});

/** Channel / approval / WhatsApp account / AI profile fields shared by create, update and re-run. */
async function channelFields(
  data: { channel?: string; requireApproval?: boolean; whatsappAccountId?: string | null; outreachProfileId?: string | null },
  current: { status: string } | null
): Promise<{ ok: true; update: Partial<typeof campaigns.$inferInsert> } | { ok: false; error: string }> {
  const update: Partial<typeof campaigns.$inferInsert> = {};
  if (data.channel !== undefined) {
    if (current && !["DRAFT", "PAUSED", "COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(current.status) && data.channel !== (current as any).channel) {
      return { ok: false, error: `the channel can't change while the campaign is ${current.status}` };
    }
    update.channel = data.channel;
  }
  if (data.requireApproval !== undefined) update.requireApproval = data.requireApproval;
  if (data.whatsappAccountId !== undefined) {
    if (data.whatsappAccountId) {
      const [a] = await db.select({ id: whatsappAccounts.id }).from(whatsappAccounts).where(eq(whatsappAccounts.id, data.whatsappAccountId));
      if (!a) return { ok: false, error: "WhatsApp account not found" };
    }
    update.whatsappAccountId = data.whatsappAccountId ?? null;
  }
  if (data.outreachProfileId !== undefined) {
    if (data.outreachProfileId) {
      const [p] = await db.select({ id: outreachProfiles.id }).from(outreachProfiles).where(eq(outreachProfiles.id, data.outreachProfileId));
      if (!p) return { ok: false, error: "AI outreach profile not found" };
    }
    update.outreachProfileId = data.outreachProfileId ?? null;
  }
  return { ok: true, update };
}

campaignsRouter.post("/", async (req, res) => {
  const parsed = createCampaignSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
  }
  const { name, industry, location, targetLeadCount, leadLimitMode } = parsed.data;
  const scraperConfigIds = scraperIdsFromPayload(parsed.data);
  const scraperValidation = await validateScraperSelection(scraperConfigIds);
  if (!scraperValidation.ok) return res.status(400).json({ error: scraperValidation.error });
  const channel = await channelFields(parsed.data, null);
  if (!channel.ok) return res.status(400).json({ error: channel.error });

  const [row] = await db
    .insert(campaigns)
    .values({
      ...channel.update,
      name,
      description: cleanText(parsed.data.description),
      industry,
      location,
      searchKeywords: parsed.data.searchKeywords ?? null,
      emailSubjectTemplate: cleanText(parsed.data.emailSubjectTemplate),
      emailBodyTemplate: cleanText(parsed.data.emailBodyTemplate),
      senderName: cleanText(parsed.data.senderName),
      outreachStrategy: parsed.data.outreachStrategy,
      customPitch: cleanText(parsed.data.customPitch),
      emailDetailLevel: parsed.data.emailDetailLevel,
      emailTone: parsed.data.emailTone,
      customTone: cleanText(parsed.data.customTone),
      targetLeadCount,
      scraperConfigId: scraperConfigIds[0] ?? null,
      scraperConfigIds: scraperConfigIds.length > 0 ? scraperConfigIds : null,
      leadLimitMode,
      discoveryMode: parsed.data.discoveryMode,
      requireWebsite: parsed.data.requireWebsite,
      // Every new campaign starts in TEST mode; LIVE needs an explicit,
      // audited confirmation (POST /:id/live-mode).
      testMode: true,
      status: "DRAFT",
    })
    .returning();
  log.info({ campaignId: row.id, name, industry, location, targetLeadCount }, "campaign created");
  res.status(201).json({ campaign: row });
});

campaignsRouter.post("/generate-description", async (req, res) => {
  const input = req.body as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    return res.status(400).json({ error: "campaign name is required to generate a description" });
  }

  const field = (key: string, label: string) => {
    const value = typeof input[key] === "string" ? (input[key] as string).trim() : "";
    return value ? `${label}: ${value}` : null;
  };
  const keywords = Array.isArray(input.searchKeywords)
    ? input.searchKeywords.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];

  const details = [
    field("industry", "Industry / business type"),
    field("location", "Target location"),
    keywords.length ? `Search keywords: ${keywords.join(", ")}` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  try {
    const result = await aiService.generate(
      {
        system:
          "You write short internal notes describing a B2B lead-generation outreach campaign, for the admin's own reference — never shown to a prospect. " +
          "Return plain text only: no markdown, no quotes, no labels, no line breaks. 1-3 sentences, under 300 characters. Plain, factual, specific to the details given. Never invent facts that were not provided.",
        messages: [
          {
            role: "user",
            content: `Campaign name: ${name}\n${details || "No other details provided."}\n\nWrite the internal description now.`,
          },
        ],
        temperature: 0.7,
        maxTokens: 160,
      },
      { feature: "GENERAL_AI" }
    );

    const description = result.text.trim().replace(/^["']|["']$/g, "");
    if (!description) return res.status(502).json({ error: "AI returned an empty response" });
    res.json({ description: description.slice(0, 2000) });
  } catch (err) {
    if (err instanceof AIProviderError) {
      return res.status(422).json({ error: AI_ERROR_MESSAGES[err.code] ?? err.providerMessage });
    }
    res.status(500).json({ error: (err as Error).message });
  }
});

campaignsRouter.get("/analytics", async (req, res) => {
  const { from, to } = dateRange(req.query);
  const campaignId = typeof req.query.campaignId === "string" ? req.query.campaignId : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";

  const conditions = [gte(campaignRuns.createdAt, from), lte(campaignRuns.createdAt, to)];
  if (campaignId) conditions.push(eq(campaignRuns.campaignId, campaignId));
  if (status) conditions.push(eq(campaignRuns.status, status as any));
  const where = and(...conditions);

  const [kpi] = await db
    .select({
      totalCampaignRuns: sql<number>`count(*)::int`,
      activeCampaigns: sql<number>`count(distinct ${campaignRuns.campaignId}) filter (where ${campaignRuns.status} in ('SCRAPING','ENRICHING','QUALIFYING','GENERATING_EMAILS','SENDING','PAUSED'))::int`,
      completedCampaigns: sql<number>`count(distinct ${campaignRuns.campaignId}) filter (where ${campaignRuns.status} in ('COMPLETED','COMPLETED_WITH_WARNINGS'))::int`,
      totalLeadsFound: sql<number>`coalesce(sum(${campaignRuns.leadsFound}), 0)::int`,
      totalEmailsSent: sql<number>`coalesce(sum(${campaignRuns.emailsSent}), 0)::int`,
      failedEmails: sql<number>`coalesce(sum(${campaignRuns.emailsFailed} + ${campaignRuns.emailsBounced}), 0)::int`,
      replies: sql<number>`coalesce(sum(${campaignRuns.replies}), 0)::int`,
    })
    .from(campaignRuns)
    .where(where);

  const [{ totalCampaigns }] = await db
    .select({ totalCampaigns: sql<number>`count(distinct ${campaignRuns.campaignId})::int` })
    .from(campaignRuns)
    .where(where);

  const timeline = await db
    .select({
      date: sql<string>`to_char(date_trunc('day', ${campaignRuns.createdAt}), 'YYYY-MM-DD')`,
      campaignRuns: sql<number>`count(*)::int`,
      emailsSent: sql<number>`coalesce(sum(${campaignRuns.emailsSent}), 0)::int`,
    })
    .from(campaignRuns)
    .where(where)
    .groupBy(sql`date_trunc('day', ${campaignRuns.createdAt})`)
    .orderBy(sql`date_trunc('day', ${campaignRuns.createdAt})`);

  const performance = await db
    .select({
      campaignId: campaignRuns.campaignId,
      campaignName: campaigns.name,
      runs: sql<number>`count(*)::int`,
      leadsFound: sql<number>`coalesce(sum(${campaignRuns.leadsFound}), 0)::int`,
      emailsSent: sql<number>`coalesce(sum(${campaignRuns.emailsSent}), 0)::int`,
      failed: sql<number>`coalesce(sum(${campaignRuns.emailsFailed} + ${campaignRuns.emailsBounced}), 0)::int`,
      replies: sql<number>`coalesce(sum(${campaignRuns.replies}), 0)::int`,
    })
    .from(campaignRuns)
    .innerJoin(campaigns, eq(campaignRuns.campaignId, campaigns.id))
    .where(where)
    .groupBy(campaignRuns.campaignId, campaigns.name)
    .orderBy(sql`coalesce(sum(${campaignRuns.emailsSent}), 0) desc`)
    .limit(20);

  const attempted = (kpi?.totalEmailsSent ?? 0) + (kpi?.failedEmails ?? 0);
  res.json({
    kpis: {
      totalCampaigns: totalCampaigns ?? 0,
      totalCampaignRuns: kpi?.totalCampaignRuns ?? 0,
      activeCampaigns: kpi?.activeCampaigns ?? 0,
      completedCampaigns: kpi?.completedCampaigns ?? 0,
      totalLeadsFound: kpi?.totalLeadsFound ?? 0,
      totalEmailsSent: kpi?.totalEmailsSent ?? 0,
      failedEmails: kpi?.failedEmails ?? 0,
      replies: kpi?.replies ?? 0,
      successRate: attempted > 0 ? Math.round(((kpi?.totalEmailsSent ?? 0) / attempted) * 100) : 0,
    },
    timeline,
    performance: performance.map((row) => {
      const rowAttempted = row.emailsSent + row.failed;
      return {
        ...row,
        successRate: rowAttempted > 0 ? Math.round((row.emailsSent / rowAttempted) * 100) : 0,
      };
    }),
  });
});

campaignsRouter.get("/:id", async (req, res) => {
  const [row] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
  if (!row) return res.status(404).json({ error: "not found" });
  const [scraperRuns, runs] = await Promise.all([
    db
      .select()
      .from(campaignScraperRuns)
      .where(eq(campaignScraperRuns.campaignId, req.params.id))
      .orderBy(desc(campaignScraperRuns.createdAt)),
    db
      .select()
      .from(campaignRuns)
      .where(eq(campaignRuns.campaignId, req.params.id))
      .orderBy(desc(campaignRuns.runNumber)),
  ]);
  res.json({ campaign: { ...row, scraperRuns, runs: runs.map(serializeRun) } });
});

campaignsRouter.patch("/:id", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });

  const parsed = updateCampaignSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
  }

  const data = parsed.data;
  const update: Partial<typeof campaigns.$inferInsert> = { updatedAt: new Date() };

  if (data.name !== undefined) update.name = data.name;
  if (data.description !== undefined) update.description = cleanText(data.description);
  if (data.industry !== undefined) update.industry = data.industry;
  if (data.location !== undefined) update.location = data.location;
  if (data.searchKeywords !== undefined) update.searchKeywords = data.searchKeywords;
  if (data.targetLeadCount !== undefined) update.targetLeadCount = data.targetLeadCount;
  if (data.emailSubjectTemplate !== undefined) update.emailSubjectTemplate = cleanText(data.emailSubjectTemplate);
  if (data.emailBodyTemplate !== undefined) update.emailBodyTemplate = cleanText(data.emailBodyTemplate);
  if (data.senderName !== undefined) update.senderName = cleanText(data.senderName);
  if (data.outreachStrategy !== undefined) update.outreachStrategy = data.outreachStrategy;
  if (data.customPitch !== undefined) update.customPitch = cleanText(data.customPitch);
  if (data.emailDetailLevel !== undefined) update.emailDetailLevel = data.emailDetailLevel;
  if (data.emailTone !== undefined) update.emailTone = data.emailTone;
  if (data.customTone !== undefined) update.customTone = cleanText(data.customTone);
  if (data.leadLimitMode !== undefined) update.leadLimitMode = data.leadLimitMode;
  if (data.discoveryMode !== undefined) update.discoveryMode = data.discoveryMode;
  if (data.requireWebsite !== undefined) update.requireWebsite = data.requireWebsite;
  const channel = await channelFields(data, campaign);
  if (!channel.ok) return res.status(400).json({ error: channel.error });
  Object.assign(update, channel.update);

  if (data.scraperConfigId !== undefined || data.scraperConfigIds !== undefined) {
    const scraperConfigIds = scraperIdsFromPayload(data);
    const scraperValidation = await validateScraperSelection(scraperConfigIds);
    if (!scraperValidation.ok) return res.status(400).json({ error: scraperValidation.error });
    update.scraperConfigId = scraperConfigIds[0] ?? null;
    update.scraperConfigIds = scraperConfigIds.length > 0 ? scraperConfigIds : null;
  }

  const [row] = await db.update(campaigns).set(update).where(eq(campaigns.id, campaignId)).returning();
  await recordLeadEvent({
    campaignId,
    campaignRunId: row.currentCampaignRunId,
    status: "Campaign Updated",
    message: `Campaign settings updated: ${row.name}`,
  });
  res.json({ campaign: row });
});

campaignsRouter.post("/:id/rerun", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });

  if (req.body && Object.keys(req.body).length > 0) {
    const parsed = updateCampaignSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
    const data = parsed.data;
    const update: Partial<typeof campaigns.$inferInsert> = { updatedAt: new Date() };
    if (data.name !== undefined) update.name = data.name;
    if (data.description !== undefined) update.description = cleanText(data.description);
    if (data.industry !== undefined) update.industry = data.industry;
    if (data.location !== undefined) update.location = data.location;
    if (data.searchKeywords !== undefined) update.searchKeywords = data.searchKeywords;
    if (data.targetLeadCount !== undefined) update.targetLeadCount = data.targetLeadCount;
    if (data.emailSubjectTemplate !== undefined) update.emailSubjectTemplate = cleanText(data.emailSubjectTemplate);
    if (data.emailBodyTemplate !== undefined) update.emailBodyTemplate = cleanText(data.emailBodyTemplate);
    if (data.senderName !== undefined) update.senderName = cleanText(data.senderName);
    if (data.outreachStrategy !== undefined) update.outreachStrategy = data.outreachStrategy;
    if (data.customPitch !== undefined) update.customPitch = cleanText(data.customPitch);
    if (data.emailDetailLevel !== undefined) update.emailDetailLevel = data.emailDetailLevel;
    if (data.emailTone !== undefined) update.emailTone = data.emailTone;
    if (data.customTone !== undefined) update.customTone = cleanText(data.customTone);
    if (data.leadLimitMode !== undefined) update.leadLimitMode = data.leadLimitMode;
    if (data.discoveryMode !== undefined) update.discoveryMode = data.discoveryMode;
    if (data.requireWebsite !== undefined) update.requireWebsite = data.requireWebsite;
    const channel = await channelFields(data, campaign);
    if (!channel.ok) return res.status(400).json({ error: channel.error });
    Object.assign(update, channel.update);
    if (data.scraperConfigId !== undefined || data.scraperConfigIds !== undefined) {
      const scraperConfigIds = scraperIdsFromPayload(data);
      const scraperValidation = await validateScraperSelection(scraperConfigIds);
      if (!scraperValidation.ok) return res.status(400).json({ error: scraperValidation.error });
      update.scraperConfigId = scraperConfigIds[0] ?? null;
      update.scraperConfigIds = scraperConfigIds.length > 0 ? scraperConfigIds : null;
    }
    await db.update(campaigns).set(update).where(eq(campaigns.id, campaignId));
  }

  try {
    const run = await rerunCampaign(campaignId);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
    res.status(201).json({ campaign: row, run: serializeRun(run) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

campaignsRouter.post("/:id/top-up", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });

  const activeStatuses = ["SCRAPING", "ENRICHING", "QUALIFYING", "GENERATING_EMAILS", "SENDING", "PAUSED"];
  if (activeStatuses.includes(campaign.status)) {
    return res.status(409).json({ error: "campaign is already active" });
  }

  if (!campaign.currentCampaignRunId) {
    return res.status(409).json({ error: "campaign has no run to fill" });
  }

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), eq(leads.campaignRunId, campaign.currentCampaignRunId)));
  const currentTotal = countRow?.count ?? 0;
  if (currentTotal >= campaign.targetLeadCount) {
    return res.status(409).json({ error: "campaign already has the requested number of leads" });
  }

  try {
    const started = await prepareScrapeTopUpIfNeeded(campaignId, campaign.currentCampaignRunId);
    if (!started) {
      return res.status(409).json({ error: "could not start another top-up scrape for this campaign" });
    }
    await enqueueCurrentStage(campaignId, campaign.currentCampaignRunId);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
    res.json({
      campaign: row,
      missingBeforeTopUp: campaign.targetLeadCount - currentTotal,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

campaignsRouter.get("/:id/runs", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });
  const rows = await db
    .select()
    .from(campaignRuns)
    .where(eq(campaignRuns.campaignId, campaignId))
    .orderBy(desc(campaignRuns.runNumber));
  res.json({ runs: rows.map(serializeRun) });
});

campaignsRouter.get("/:id/runs/:runId", async (req, res) => {
  const campaignId = req.params.id;
  const runId = req.params.runId;
  const [run] = await db
    .select()
    .from(campaignRuns)
    .where(and(eq(campaignRuns.id, runId), eq(campaignRuns.campaignId, campaignId)))
    .limit(1);
  if (!run) return res.status(404).json({ error: "run not found" });
  await syncCampaignRunStats(run.id);
  const [freshRun] = await db.select().from(campaignRuns).where(eq(campaignRuns.id, run.id)).limit(1);
  const [runScraperRuns, runEvents, runLeads] = await Promise.all([
    db
      .select()
      .from(campaignScraperRuns)
      .where(eq(campaignScraperRuns.campaignRunId, run.id))
      .orderBy(desc(campaignScraperRuns.createdAt)),
    db
      .select()
      .from(leadEvents)
      .where(eq(leadEvents.campaignRunId, run.id))
      .orderBy(desc(leadEvents.createdAt))
      .limit(100),
    db
      .select()
      .from(leads)
      .where(eq(leads.campaignRunId, run.id))
      .orderBy(desc(leads.createdAt))
      .limit(100),
  ]);
  res.json({
    run: serializeRun(freshRun ?? run),
    scraperRuns: runScraperRuns,
    events: runEvents,
    leads: runLeads,
  });
});

campaignsRouter.get("/:id/live-logs", async (req, res) => {
  const campaignId = req.params.id;
  const campaignRunId =
    typeof req.query.campaignRunId === "string"
      ? req.query.campaignRunId
      : typeof req.query.runId === "string"
        ? req.query.runId
        : "";
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });
  const leadWhere = and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined);
  const eventWhere = and(eq(leadEvents.campaignId, campaignId), campaignRunId ? eq(leadEvents.campaignRunId, campaignRunId) : undefined);
  const scraperRunWhere = and(eq(campaignScraperRuns.campaignId, campaignId), campaignRunId ? eq(campaignScraperRuns.campaignRunId, campaignRunId) : undefined);

  const [leadRows, eventRows] = await Promise.all([
    db.select().from(leads).where(leadWhere).orderBy(desc(leads.createdAt)),
    db.select().from(leadEvents).where(eventWhere).orderBy(desc(leadEvents.createdAt)),
  ]);
  const scraperRuns = await db
    .select()
    .from(campaignScraperRuns)
    .where(scraperRunWhere)
    .orderBy(desc(campaignScraperRuns.createdAt));

  const eventsByLead = new Map<string, typeof eventRows>();
  const campaignEvents = [];
  for (const event of eventRows) {
    if (!event.leadId) {
      campaignEvents.push(event);
      continue;
    }
    const existing = eventsByLead.get(event.leadId) ?? [];
    existing.push(event);
    eventsByLead.set(event.leadId, existing);
  }

  const leadLogs = leadRows.map((lead) => ({
    lead,
    events: (eventsByLead.get(lead.id) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
  }));

  res.json({
    counters: {
      scraped: leadRows.length,
      emailsFound: leadRows.filter((lead) => Boolean(lead.email)).length,
      emailsSent: leadRows.filter((lead) => lead.emailStatus === "SENT").length,
      failed: leadRows.filter(
        (lead) =>
          lead.scrapeStatus === "FAILED" ||
          lead.qualificationStatus === "FAILED" ||
          lead.emailStatus === "FAILED"
      ).length,
      skipped: leadRows.filter(
        (lead) =>
          lead.qualificationStatus === "DISQUALIFIED" ||
          lead.emailStatus === "UNSUBSCRIBED" ||
          lead.blocked
      ).length,
    },
    scraperRuns,
    campaignEvents: campaignEvents.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    leadLogs,
  });
});

/** GET /api/campaigns/:id/discovery-jobs — Lead Discovery jobs this campaign started (newest first). */
campaignsRouter.get("/:id/discovery-jobs", async (req, res) => {
  const [campaign] = await db.select({ id: campaigns.id, runId: campaigns.currentCampaignRunId }).from(campaigns).where(eq(campaigns.id, req.params.id));
  if (!campaign) return res.status(404).json({ error: "not found" });
  const jobs = await linkedJobs(campaign.id);
  // Live counters for running jobs (final stats are stored only when a job completes).
  const live = new Map<string, Record<string, number>>();
  for (const j of jobs.slice(0, 3)) if (!j.completedAt || !Object.keys(j.stats ?? {}).length) live.set(j.id, await jobStats(j.id));
  res.json({
    jobs: jobs.map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      sources: j.sources,
      stats: live.get(j.id) ?? j.stats,
      campaignRunId: j.campaignRunId,
      currentRun: j.campaignRunId === campaign.runId,
      createdAt: j.createdAt,
      completedAt: j.completedAt,
    })),
  });
});

campaignsRouter.delete("/:id", async (req, res) => {
  const campaignId = req.params.id;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "not found" });

  // Its Lead Discovery jobs stop too (the leads they found stay in the Lead Database).
  await setCampaignDiscovery(campaignId, "cancel");

  await removeCampaignJobs(campaignId);
  await db.delete(campaigns).where(eq(campaigns.id, campaignId));

  log.info({ campaignId }, "campaign deleted");
  res.status(204).send();
});

campaignsRouter.get("/:campaignId/leads", listCampaignLeads);

// POST /api/campaigns/:campaignId/leads — manually add a single lead.
// Runs the identical cleaning/dedupe path as scraped and CSV-imported leads
// (lib/cleaning.ts), so a hand-added lead enters the pipeline on equal terms.
campaignsRouter.post("/:campaignId/leads", async (req, res) => {
  const campaignId = req.params.campaignId;
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!campaign) return res.status(404).json({ error: "campaign not found" });

  const body = req.body ?? {};
  const cleaned = cleanLeadRecord({
    companyName: body.companyName,
    website: body.website,
    email: body.email,
    phone: body.phone,
    address: body.address,
    city: body.city,
    state: body.state,
    country: body.country,
    category: body.category,
    rating: typeof body.rating === "number" ? body.rating : null,
    reviewCount: typeof body.reviewCount === "number" ? body.reviewCount : null,
  });

  if (!cleaned.ok || !cleaned.record) {
    return res.status(400).json({ error: cleaned.reason ?? "invalid lead" });
  }

  if (cleaned.record.domain) {
    const existing = await db
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.campaignId, campaignId), eq(leads.domain, cleaned.record.domain)))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: "a lead with this website already exists in this campaign" });
    }
  }

  const [row] = await db
    .insert(leads)
    .values({
      campaignId,
      campaignRunId: campaign.currentCampaignRunId,
      ...cleaned.record,
      source: "manual",
      scrapeStatus: "SCRAPED",
    })
    .returning();

  await db
    .update(campaigns)
    .set({ scrapedCount: campaign.scrapedCount + 1, updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));

  await recordLeadEvent({
    campaignId,
    leadId: row.id,
    status: "Lead Saved",
      message: `Lead added manually: ${row.companyName}`,
  });
  await syncCampaignRunStats(campaign.currentCampaignRunId);

  log.info({ campaignId, leadId: row.id }, "lead added manually");
  res.status(201).json({ lead: row });
});

export const LIVE_CONFIRMATION = "SEND REAL EMAILS";

/**
 * Switches a campaign to LIVE sending. Requires the exact confirmation
 * phrase and is recorded (who/when + an activity event). Real sends still
 * happen only when the server's global TEST_MODE is false as well.
 */
campaignsRouter.post("/:id/live-mode", async (req, res) => {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
  if (!campaign) return res.status(404).json({ error: "not found" });
  if (req.body?.confirm !== LIVE_CONFIRMATION) {
    return res.status(400).json({ error: `type "${LIVE_CONFIRMATION}" to confirm LIVE sending` });
  }
  const actor = (req as any).session?.user ?? "api-token";
  const serverTestMode = await isTestMode();
  const [row] = await db
    .update(campaigns)
    .set({ testMode: false, liveEnabledAt: new Date(), liveEnabledBy: actor, updatedAt: new Date() })
    .where(eq(campaigns.id, campaign.id))
    .returning();
  await recordLeadEvent({
    campaignId: campaign.id,
    campaignRunId: campaign.currentCampaignRunId,
    status: "Campaign Updated",
    message: `LIVE sending enabled by ${actor}${serverTestMode ? " (server TEST_MODE is still on, so sends stay simulated)" : ""}`,
  });
  log.warn({ campaignId: campaign.id, by: actor, serverTestMode }, "campaign switched to LIVE sending");
  res.json({ campaign: row, effectiveTestMode: serverTestMode || row.testMode });
});

/** Back to TEST mode — always allowed, no confirmation needed. */
campaignsRouter.post("/:id/test-mode", async (req, res) => {
  const [row] = await db
    .update(campaigns)
    .set({ testMode: true, updatedAt: new Date() })
    .where(eq(campaigns.id, req.params.id))
    .returning();
  if (!row) return res.status(404).json({ error: "not found" });
  const actor = (req as any).session?.user ?? "api-token";
  await recordLeadEvent({ campaignId: row.id, campaignRunId: row.currentCampaignRunId, status: "Campaign Updated", message: `TEST mode enabled by ${actor}` });
  res.json({ campaign: row, effectiveTestMode: true });
});

campaignsRouter.post("/:id/start", async (req, res) => {
  try {
    await startCampaign(req.params.id);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
    res.json({ campaign: row });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

campaignsRouter.post("/:id/pause", async (req, res) => {
  try {
    await pauseCampaign(req.params.id);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
    res.json({ campaign: row });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

campaignsRouter.post("/:id/resume", async (req, res) => {
  try {
    await resumeCampaign(req.params.id);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
    res.json({ campaign: row });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

campaignsRouter.post("/:id/stop", async (req, res) => {
  try {
    await stopCampaign(req.params.id);
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, req.params.id));
    res.json({ campaign: row });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
