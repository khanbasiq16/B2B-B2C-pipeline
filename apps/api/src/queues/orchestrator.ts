import { and, eq, inArray, isNotNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db/client";
import { campaignScraperRuns, campaigns, leads, outreachMessages } from "../db/schema";
import { logger } from "../lib/logger";
import { recordLeadEvent } from "../services/leadEvents";
import { campaignDiscoveryActive, setCampaignDiscovery, startCampaignDiscovery } from "../modules/leadDatabase/campaignDiscovery";
import {
  createCampaignRun,
  ensureCampaignRun,
  getCurrentCampaignRunId,
  markRunStatus,
  syncCampaignRunStats,
} from "../services/campaignRuns";
import {
  scrapeQueue,
  pollScrapeQueue,
  ingestQueue,
} from "./queues";
import {
  enqueueEmailDelivery,
  enqueueEmailDiscovery,
  enqueueEmailGeneration,
  enqueueQualification,
  enqueueWhatsAppDraft,
} from "./leadPipeline";

const log = logger.child({ module: "orchestrator" });

/** Campaigns whose leads come from captures or the Lead Database: no scrape stage, Start goes to ENRICHING. */
function isManualDiscovery(mode: string) {
  return mode === "search_capture" || mode === "lead_database";
}

async function getCampaign(campaignId: string) {
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  return c;
}

async function countLeads(campaignId: string, campaignRunId: string | null, where: any) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined, where));
  return row?.count ?? 0;
}

type CampaignRow = typeof campaigns.$inferSelect;
const emailOn = (c: Pick<CampaignRow, "channel">) => c.channel !== "WHATSAPP";
const whatsappOn = (c: Pick<CampaignRow, "channel">) => c.channel === "WHATSAPP" || c.channel === "MULTI_CHANNEL";
const LEAD_ID = sql.raw('"leads"."id"');
const NO_WA_DRAFT = sql`not exists (select 1 from outreach_messages om where om.lead_id = ${LEAD_ID} and om.channel = 'WHATSAPP')`;

/** Qualified leads waiting for Stage 3 (Email Discovery) to complete. */
const pendingDiscoveryCond = and(
  eq(leads.scrapeStatus, "SCRAPED"),
  eq(leads.qualificationStatus, "QUALIFIED"),
  inArray(leads.emailDiscoveryStatus, ["PENDING", "IN_PROGRESS"])
)!;

/** Qualified + Email-Discovered leads still waiting for Stage 4 (AI Email Generation) and/or WhatsApp draft. */
function pendingGenerateCond(c: Pick<CampaignRow, "channel">): SQL {
  const parts: SQL[] = [];
  if (emailOn(c)) {
    parts.push(
      and(
        eq(leads.emailDiscoveryStatus, "COMPLETED"),
        inArray(leads.emailGenerationStatus, ["PENDING", "IN_PROGRESS"]),
        eq(leads.emailStatus, "NOT_READY"),
        isNotNull(leads.email)
      )!
    );
  }
  if (whatsappOn(c)) {
    parts.push(and(eq(leads.emailDiscoveryStatus, "COMPLETED"), isNotNull(leads.whatsapp), NO_WA_DRAFT)!);
  }
  return and(
    eq(leads.scrapeStatus, "SCRAPED"),
    eq(leads.qualificationStatus, "QUALIFIED"),
    parts.length ? or(...parts) : sql`false`
  )!;
}

/** Emails that may go to the send queue now (Stages 1–4 completed; approval required → only approved ones). */
function sendableEmailCond(c: Pick<CampaignRow, "requireApproval">): SQL {
  return and(
    eq(leads.scrapeStatus, "SCRAPED"),
    eq(leads.qualificationStatus, "QUALIFIED"),
    eq(leads.emailDiscoveryStatus, "COMPLETED"),
    eq(leads.emailGenerationStatus, "COMPLETED"),
    or(
      inArray(leads.emailStatus, ["QUEUED", "SENDING"]),
      and(eq(leads.emailStatus, "READY"), c.requireApproval ? eq(leads.emailReview, "APPROVED") : undefined)
    )!
  )!;
}

/** Emails that keep the campaign in SENDING: ready (not rejected), queued or sending. */
const unfinishedEmailCond = or(
  inArray(leads.emailStatus, ["QUEUED", "SENDING"]),
  and(eq(leads.emailStatus, "READY"), or(sql`${leads.emailReview} is null`, ne(leads.emailReview, "REJECTED")))
)!;

async function countPendingWhatsApp(campaignId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outreachMessages)
    .where(and(eq(outreachMessages.campaignId, campaignId), eq(outreachMessages.channel, "WHATSAPP"), inArray(outreachMessages.status, ["GENERATED", "APPROVED", "QUEUED", "SENDING"])));
  return row?.n ?? 0;
}

async function countCampaignRunLeads(campaignId: string, campaignRunId: string | null) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(leads)
    .where(and(eq(leads.campaignId, campaignId), campaignRunId ? eq(leads.campaignRunId, campaignRunId) : undefined));
  return row?.count ?? 0;
}

/**
 * Enqueues the work needed for a campaign's CURRENT stage, based purely on
 * what's in the database right now. This is the single function that both
 * "start a new campaign" and "resume after a crash" call — there is no
 * separate resume code path to keep in sync.
 */
export async function enqueueCurrentStage(campaignId: string, campaignRunId?: string | null) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return;
  const runId = campaignRunId ?? campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));

  if (isManualDiscovery(campaign.discoveryMode)) {
    await enqueueSearchCaptureStage(campaign, runId);
    if (campaign.status === "SCRAPING" || campaign.status === "ENRICHING") return;
  }

  switch (campaign.status) {
    case "SCRAPING": {
      if (!campaign.apifyRunId) {
        await scrapeQueue.add(
          "start",
          { campaignId, campaignRunId: runId },
          { jobId: `scrape-start-${campaignId}-${runId ?? "legacy"}-${campaign.scrapeTopUpAttempts ?? 0}` }
        );
      } else {
        await pollScrapeQueue.add(
          "poll",
          { campaignId, campaignRunId: runId },
          { jobId: `poll-${campaignId}-${runId ?? "legacy"}-${Date.now()}` }
        );
      }
      break;
    }
    case "ENRICHING": {
      await ingestQueue.add("ingest", { campaignId, campaignRunId: runId }, { jobId: `ingest-${campaignId}-${runId ?? "legacy"}-${Date.now()}` });
      break;
    }
    case "QUALIFYING": {
      // Stage 2: Qualify leads that completed Stage 1 (Scraping).
      // ANALYZING is included for crash-resume recovery.
      const pendingQualify = await db
        .select({ id: leads.id })
        .from(leads)
        .where(
          and(
            eq(leads.campaignId, campaignId),
            runId ? eq(leads.campaignRunId, runId) : undefined,
            eq(leads.scrapeStatus, "SCRAPED"),
            inArray(leads.qualificationStatus, ["PENDING", "ANALYZING"])
          )
        );
      for (const lead of pendingQualify) {
        await enqueueQualification(campaignId, runId, lead.id);
      }

      // Resume any qualified leads still pending Stage 3 (Email Discovery).
      const pendingDiscovery = await db
        .select({ id: leads.id })
        .from(leads)
        .where(
          and(
            eq(leads.campaignId, campaignId),
            runId ? eq(leads.campaignRunId, runId) : undefined,
            pendingDiscoveryCond
          )
        );
      for (const lead of pendingDiscovery) {
        await enqueueEmailDiscovery(campaignId, runId, lead.id);
      }

      log.info(
        { campaignId, pendingQualify: pendingQualify.length, pendingDiscovery: pendingDiscovery.length },
        "enqueued qualify / email-discovery jobs"
      );
      if (pendingQualify.length === 0 && pendingDiscovery.length === 0) await maybeAdvanceCampaign(campaignId);
      break;
    }
    case "GENERATING_EMAILS": {
      // Resume strictly from each lead's earliest incomplete stage (never skip ahead).
      const pending = await db
        .select({
          id: leads.id,
          email: leads.email,
          emailStatus: leads.emailStatus,
          emailDiscoveryStatus: leads.emailDiscoveryStatus,
          emailGenerationStatus: leads.emailGenerationStatus,
          whatsapp: leads.whatsapp,
          noDraft: sql<boolean>`${NO_WA_DRAFT}`,
        })
        .from(leads)
        .where(and(eq(leads.campaignId, campaignId), runId ? eq(leads.campaignRunId, runId) : undefined, pendingGenerateCond(campaign)));
      for (const lead of pending) {
        if (emailOn(campaign) && lead.email && lead.emailDiscoveryStatus === "COMPLETED" && lead.emailStatus === "NOT_READY") {
          await enqueueEmailGeneration(campaignId, runId, lead.id);
        }
        if (whatsappOn(campaign) && lead.whatsapp && lead.emailDiscoveryStatus === "COMPLETED" && lead.noDraft) {
          // Drafts only: WhatsApp messages are sent after review, never automatically.
          await enqueueWhatsAppDraft(campaignId, runId, lead.id);
        }
      }
      log.info({ campaignId, count: pending.length }, "enqueued email-generation jobs");
      if (pending.length === 0) await maybeAdvanceCampaign(campaignId);
      break;
    }
    case "SENDING": {
      const pending = await db
        .select({ id: leads.id })
        .from(leads)
        .where(
          and(
            eq(leads.campaignId, campaignId),
            runId ? eq(leads.campaignRunId, runId) : undefined,
            emailOn(campaign) ? sendableEmailCond(campaign) : sql`false`
          )
        );
      for (const lead of pending) {
        await db.update(leads).set({ emailStatus: "QUEUED" }).where(eq(leads.id, lead.id));
        await enqueueEmailDelivery(campaignId, runId, lead.id);
      }
      log.info({ campaignId, count: pending.length }, "enqueued send jobs");
      if (pending.length === 0) await maybeAdvanceCampaign(campaignId);
      break;
    }
    default:
      break;
  }
}

/**
 * Manual-discovery campaigns (search_capture / lead_database) do NOT crawl
 * websites during ENRICHING. Crawling / Email Discovery runs strictly in
 * Stage 3 AFTER each lead completes Stage 2 (Qualification).
 */
async function enqueueSearchCaptureStage(campaign: NonNullable<Awaited<ReturnType<typeof getCampaign>>>, runId: string | null) {
  if (campaign.status === "SCRAPING") {
    await db.update(campaigns).set({ status: "ENRICHING", updatedAt: new Date() }).where(eq(campaigns.id, campaign.id));
    await markRunStatus(runId, "ENRICHING");
    campaign.status = "ENRICHING";
  }
  if (campaign.status !== "ENRICHING") return;
  await maybeAdvanceCampaign(campaign.id);
}

/** Call after every stage completes to see whether the campaign's current
 * aggregate stage is fully drained and should advance. Individual leads move
 * strictly sequentially (1 -> 2 -> 3 -> 4 -> 5) via leadPipeline handoffs. */
export async function maybeAdvanceCampaign(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return;
  if (campaign.status === "PAUSED") return;
  const campaignRunId = campaign.currentCampaignRunId ?? (await getCurrentCampaignRunId(campaignId));

  if (campaign.status === "ENRICHING" && isManualDiscovery(campaign.discoveryMode)) {
    // A Lead Discovery job is still filling this run: wait for it (it calls back when it finishes).
    if (campaign.discoveryMode === "lead_database" && (await campaignDiscoveryActive(campaignId, campaignRunId))) return;
    await db.update(campaigns).set({ status: "QUALIFYING", updatedAt: new Date() }).where(eq(campaigns.id, campaignId));
    await markRunStatus(campaignRunId, "QUALIFYING");
    await syncCampaignRunStats(campaignRunId);
    await recordLeadEvent({
      campaignId,
      campaignRunId,
      status: "Searching",
      message: "Lead scraping finished; starting sequential Qualification → Email Discovery → AI Email → Delivery",
    });
    await enqueueCurrentStage(campaignId, campaignRunId);
    return;
  }

  if (campaign.status === "QUALIFYING") {
    const remainingQualify = await countLeads(
      campaignId,
      campaignRunId,
      and(eq(leads.scrapeStatus, "SCRAPED"), inArray(leads.qualificationStatus, ["PENDING", "ANALYZING"]))
    );
    const remainingDiscovery = await countLeads(campaignId, campaignRunId, pendingDiscoveryCond);
    if (remainingQualify === 0 && remainingDiscovery === 0) {
      const qualifiedCount = await countLeads(campaignId, campaignRunId, eq(leads.qualificationStatus, "QUALIFIED"));
      await db
        .update(campaigns)
        .set({ status: "GENERATING_EMAILS", qualifiedCount, updatedAt: new Date() })
        .where(eq(campaigns.id, campaignId));
      await markRunStatus(campaignRunId, "GENERATING_EMAILS");
      await syncCampaignRunStats(campaignRunId);
      log.info({ campaignId, qualifiedCount }, "campaign advanced to GENERATING_EMAILS");
      await recordLeadEvent({
        campaignId,
        campaignRunId,
        status: "Generating Email",
        message: `Qualification and Email Discovery completed (${qualifiedCount} qualified); finishing AI Email generation`,
      });
      await enqueueCurrentStage(campaignId, campaignRunId);
    }
    return;
  }

  if (campaign.status === "GENERATING_EMAILS") {
    const remaining = await countLeads(campaignId, campaignRunId, pendingGenerateCond(campaign));
    if (remaining === 0) {
      const emailReadyCount = await countLeads(campaignId, campaignRunId, eq(leads.emailStatus, "READY"));
      await db
        .update(campaigns)
        .set({ status: "SENDING", emailReadyCount, updatedAt: new Date() })
        .where(eq(campaigns.id, campaignId));
      await markRunStatus(campaignRunId, "SENDING");
      await syncCampaignRunStats(campaignRunId);
      log.info({ campaignId, emailReadyCount }, "campaign advanced to SENDING");
      await recordLeadEvent({
        campaignId,
        campaignRunId,
        status: "Sending Email",
        message: campaign.requireApproval || whatsappOn(campaign)
          ? `${emailReadyCount} email(s) generated; messages that need review wait for approval before sending`
          : `Sending ${emailReadyCount} generated emails`,
      });
      await enqueueCurrentStage(campaignId, campaignRunId);
    }
    return;
  }

  if (campaign.status === "SENDING") {
    const remaining =
      (emailOn(campaign) ? await countLeads(campaignId, campaignRunId, unfinishedEmailCond) : 0) +
      (whatsappOn(campaign) ? await countPendingWhatsApp(campaignId) : 0);
    if (remaining === 0) {
      const failedRuns = await db
        .select({ id: campaignScraperRuns.id })
        .from(campaignScraperRuns)
        .where(and(eq(campaignScraperRuns.campaignId, campaignId), campaignRunId ? eq(campaignScraperRuns.campaignRunId, campaignRunId) : undefined, eq(campaignScraperRuns.status, "FAILED")));
      const foundLeads = await countCampaignRunLeads(campaignId, campaignRunId);
      const leadShortfall = campaign.targetLeadCount > 0 && foundLeads < campaign.targetLeadCount;
      const status = failedRuns.length > 0 || leadShortfall ? "COMPLETED_WITH_WARNINGS" : "COMPLETED";
      await db
        .update(campaigns)
        .set({ status, updatedAt: new Date() })
        .where(eq(campaigns.id, campaignId));
      await syncCampaignRunStats(campaignRunId);
      await markRunStatus(campaignRunId, status);
      log.info({ campaignId, failedScraperRuns: failedRuns.length, foundLeads, targetLeadCount: campaign.targetLeadCount }, "campaign completed");
      await recordLeadEvent({
        campaignId,
        campaignRunId,
        status: failedRuns.length > 0 ? "Error" : leadShortfall ? "Skipped" : "Lead Saved",
        message:
          failedRuns.length > 0
            ? "Campaign completed with scraper warnings"
            : leadShortfall
              ? `Campaign completed with lead shortfall: found ${foundLeads} of ${campaign.targetLeadCount}`
              : "Campaign completed",
      });
    }
    return;
  }
}

export async function startCampaign(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) throw new Error("campaign not found");
  if (campaign.status !== "DRAFT" && campaign.status !== "PAUSED") {
    throw new Error(`campaign is already ${campaign.status}`);
  }
  const nextStatus =
    campaign.status === "DRAFT" ? (isManualDiscovery(campaign.discoveryMode) ? "ENRICHING" : "SCRAPING") : undefined;
  const run = await ensureCampaignRun(campaign);
  if (nextStatus) {
    await db.update(campaigns).set({ status: nextStatus, currentCampaignRunId: run.id, updatedAt: new Date() }).where(eq(campaigns.id, campaignId));
    await markRunStatus(run.id, nextStatus, { startedAt: run.startedAt ?? new Date() } as any);
    await recordLeadEvent({
      campaignId,
      campaignRunId: run.id,
      status: "Searching",
      message: `Campaign started: ${campaign.industry} in ${campaign.location}`,
    });
  } else {
    // resuming from PAUSED without knowing which stage: infer from data
    await inferAndSetStage(campaignId);
    await setCampaignDiscovery(campaignId, "resume");
  }
  // Lead Database campaign with no hand-picked leads: find them with Lead Discovery first.
  if (nextStatus === "ENRICHING" && campaign.discoveryMode === "lead_database") {
    const fresh = await getCampaign(campaignId);
    if (fresh) await startCampaignDiscovery(fresh, run.id);
  }
  await enqueueCurrentStage(campaignId, run.id);
}

export async function rerunCampaign(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) throw new Error("campaign not found");
  if (!["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED", "DRAFT"].includes(campaign.status)) {
    throw new Error(`cannot re-run while campaign is ${campaign.status}`);
  }
  const run = await createCampaignRun(campaign);
  // A search-capture re-run waits in DRAFT for new captures before Start.
  const searchCapture = isManualDiscovery(campaign.discoveryMode);
  await db
    .update(campaigns)
    .set({
      status: searchCapture ? "DRAFT" : "SCRAPING",
      currentCampaignRunId: run.id,
      scrapedCount: 0,
      qualifiedCount: 0,
      emailReadyCount: 0,
      emailsSent: 0,
      emailsFailed: 0,
      replies: 0,
      unsubscribed: 0,
      apifyRunId: null,
      apifyDatasetId: null,
      apifyStatus: null,
      scrapeIngestCursor: 0,
      scrapeTopUpAttempts: 0,
      lastScrapeUniqueCount: 0,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(campaigns.id, campaignId));
  await recordLeadEvent({
    campaignId,
    campaignRunId: run.id,
    status: "Searching",
    message: searchCapture
      ? `Campaign re-run #${run.runNumber} created: add leads (Google captures or the Lead Database), then press Start`
      : `Campaign re-run #${run.runNumber} started: ${campaign.industry} in ${campaign.location}`,
  });
  if (!searchCapture) await enqueueCurrentStage(campaignId, run.id);
  return run;
}

export async function pauseCampaign(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) throw new Error("campaign not found");
  if (["COMPLETED", "COMPLETED_WITH_WARNINGS", "FAILED"].includes(campaign.status)) {
    throw new Error(`cannot pause a campaign that is ${campaign.status}`);
  }
  await db
    .update(campaigns)
    .set({ status: "PAUSED", updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));
  await markRunStatus(campaign.currentCampaignRunId, "PAUSED");
  await setCampaignDiscovery(campaignId, "pause");
  await recordLeadEvent({ campaignId, campaignRunId: campaign.currentCampaignRunId, status: "Searching", message: "Campaign paused" });
}

/** Explicit resume: re-derives the correct in-flight stage and re-enqueues
 * exactly the remaining work — this is what makes crash-recovery and the
 * "Resume" dashboard button the same code path. */
export async function resumeCampaign(campaignId: string) {
  await inferAndSetStage(campaignId);
  await setCampaignDiscovery(campaignId, "resume");
  const runId = await getCurrentCampaignRunId(campaignId);
  const campaign = await getCampaign(campaignId);
  if (campaign) await markRunStatus(runId, campaign.status);
  await enqueueCurrentStage(campaignId, runId);
}

export async function stopCampaign(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  await db
    .update(campaigns)
    .set({ status: "FAILED", lastError: "Stopped by user", updatedAt: new Date() })
    .where(eq(campaigns.id, campaignId));
  await setCampaignDiscovery(campaignId, "cancel");
  await syncCampaignRunStats(campaign?.currentCampaignRunId);
  await markRunStatus(campaign?.currentCampaignRunId, "FAILED", { lastError: "Stopped by user" } as any);
  await recordLeadEvent({ campaignId, campaignRunId: campaign?.currentCampaignRunId, status: "Error", message: "Campaign stopped by user" });
}

/** Figures out which stage a PAUSED (or freshly-booted-worker) campaign
 * should be sitting in, purely from the state of its leads in the DB. */
async function inferAndSetStage(campaignId: string) {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return;

  let status = campaign.status;
  if ((status === "PAUSED" || status === "DRAFT") && isManualDiscovery(campaign.discoveryMode)) {
    const runId = campaign.currentCampaignRunId;
    const pendingQualify = await countLeads(campaignId, runId, and(eq(leads.scrapeStatus, "SCRAPED"), inArray(leads.qualificationStatus, ["PENDING", "ANALYZING"])));
    const pendingDiscovery = await countLeads(campaignId, runId, pendingDiscoveryCond);
    const pendingGenerate = await countLeads(campaignId, runId, pendingGenerateCond(campaign));
    const pendingSend =
      (emailOn(campaign) ? await countLeads(campaignId, runId, unfinishedEmailCond) : 0) + (whatsappOn(campaign) ? await countPendingWhatsApp(campaignId) : 0);
    if (pendingQualify > 0 || pendingDiscovery > 0) status = "QUALIFYING";
    else if (pendingGenerate > 0) status = "GENERATING_EMAILS";
    else if (pendingSend > 0) status = "SENDING";
    else status = "ENRICHING"; // nothing pending: ENRICHING advances on its own
  } else if (status === "PAUSED" || status === "DRAFT") {
    if (!campaign.apifyRunId) {
      status = "SCRAPING";
    } else if (campaign.apifyStatus !== "SUCCEEDED") {
      status = "SCRAPING";
    } else {
      const pendingQualify = await countLeads(
        campaignId,
        campaign.currentCampaignRunId,
        and(
          campaign.currentCampaignRunId ? eq(leads.campaignRunId, campaign.currentCampaignRunId) : undefined,
          eq(leads.scrapeStatus, "SCRAPED"),
          inArray(leads.qualificationStatus, ["PENDING", "ANALYZING"])
        )
      );
      const pendingDiscovery = await countLeads(campaignId, campaign.currentCampaignRunId, pendingDiscoveryCond);
      const pendingGenerate = await countLeads(campaignId, campaign.currentCampaignRunId, pendingGenerateCond(campaign));
      const pendingSend =
        (emailOn(campaign) ? await countLeads(campaignId, campaign.currentCampaignRunId, unfinishedEmailCond) : 0) +
        (whatsappOn(campaign) ? await countPendingWhatsApp(campaignId) : 0);
      if (pendingQualify > 0 || pendingDiscovery > 0) status = "QUALIFYING";
      else if (pendingGenerate > 0) status = "GENERATING_EMAILS";
      else if (pendingSend > 0) status = "SENDING";
      else status = "ENRICHING"; // dataset not fully ingested yet
    }
  }

  await db.update(campaigns).set({ status, updatedAt: new Date() }).where(eq(campaigns.id, campaignId));
  await markRunStatus(campaign.currentCampaignRunId, status);
}

/** Called once at worker boot to resume any campaign that isn't in a
 * terminal (COMPLETED/FAILED) or explicitly PAUSED state — covers the
 * "server crashed mid-run" case without any manual intervention. */
export async function resumeAllInFlightCampaigns() {
  const inFlight = await db
    .select()
    .from(campaigns)
    .where(
      inArray(campaigns.status, [
        "SCRAPING",
        "ENRICHING",
        "QUALIFYING",
        "GENERATING_EMAILS",
        "SENDING",
      ])
    );
  log.info({ count: inFlight.length }, "resuming in-flight campaigns after worker boot");
  for (const c of inFlight) {
    const run = await ensureCampaignRun(c);
    await enqueueCurrentStage(c.id, run.id);
  }
}
